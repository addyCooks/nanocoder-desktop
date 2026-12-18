import test from 'ava';
import {
	BrowserController,
	type BrowserState,
} from '@/renderer/browser-controller';
import {
	defaultWorkspaceSettings,
	SettingsController,
} from '@/renderer/settings-controller';
import type {
	BrowserApi,
	BrowserBounds,
	BrowserEvent,
	BrowserFindRequest,
	BrowserProfileList,
	BrowserSnapshot,
} from '@/shared/browser';
import type {DesktopSettings, IpcResult} from '@/shared/ipc';

function snapshot(
	projectId = 'one',
	sequence = 1,
	extra: Partial<BrowserSnapshot> = {},
): BrowserSnapshot {
	return {
		projectId,
		sequence,
		status: 'closed',
		findTarget: null,
		url: null,
		title: null,
		origin: null,
		security: null,
		canGoBack: false,
		canGoForward: false,
		blocked: null,
		downloads: [],
		reason: null,
		agent: {paused: false, busy: false, activity: [], sites: []},
		...extra,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(done => {
		resolve = done;
	});
	return {promise, resolve};
}

const ok = <T>(value: T): IpcResult<T> => ({ok: true, value});
const failure = (message: string): IpcResult<never> => ({
	ok: false,
	error: {code: 'DENIED', message, retryable: false},
});

function fixture(
	overrides: {
		get?: BrowserApi['get'];
		open?: BrowserApi['open'];
		navigate?: BrowserApi['navigate'];
		setProfile?: BrowserApi['setProfile'];
		publicSites?: boolean;
		nanocoderBrowser?: boolean;
	} = {},
) {
	const calls: string[] = [];
	const boundsSent: Array<BrowserBounds | null> = [];
	const findSent: BrowserFindRequest[] = [];
	const settings = {
		...defaultWorkspaceSettings,
		publicBrowsingEnabled: overrides.publicSites ?? false,
		nanocoderBrowserEnabled: overrides.nanocoderBrowser ?? false,
	};
	const list: BrowserProfileList = {profiles: [], current: 'project'};
	const sites = ['https://docs.example.com', 'https://api.example.com'];
	let agentSequence = 10;
	let listener!: (event: BrowserEvent) => void;
	let unsubscribed = 0;
	const bridge = {
		browser: {
			get: overrides.get ?? (async ({projectId}) => ok(snapshot(projectId, 2))),
			open:
				overrides.open ??
				(async ({projectId, url}) => {
					calls.push(`open ${url}`);
					return ok(snapshot(projectId, 3, {status: 'ready', url}));
				}),
			navigate:
				overrides.navigate ??
				(async ({projectId, action}) => {
					calls.push(action);
					return ok(snapshot(projectId, 4));
				}),
			setBounds: async ({bounds}) => {
				boundsSent.push(bounds);
				return ok(null);
			},
			find: async request => {
				findSent.push(request);
				return ok(null);
			},
			tab: async ({projectId, id}) => ok(snapshot(projectId, 1, {tabId: id})),
			close: async ({projectId}) => ok(snapshot(projectId, 5)),
			profiles: async () => ok({...list, profiles: [...list.profiles]}),
			setProfile:
				overrides.setProfile ??
				(async ({projectId, profile}) => {
					calls.push(`profile ${profile}`);
					list.current = profile;
					return ok(snapshot(projectId, 6));
				}),
			createProfile: async ({name}) => {
				calls.push(`create ${name}`);
				list.profiles.push({id: `id-${name}`, name});
				return ok({...list, profiles: [...list.profiles]});
			},
			deleteProfile: async ({id}) => {
				calls.push(`delete ${id}`);
				list.profiles = list.profiles.filter(entry => entry.id !== id);
				list.current = 'project';
				return ok({...list, profiles: [...list.profiles]});
			},
			clearData: async ({projectId, profile}) => {
				calls.push(`clear ${profile}`);
				return ok(snapshot(projectId, 7));
			},
			openExternal: async () => {
				calls.push('external');
				return ok({opened: true});
			},
			setAgentPaused: async ({projectId, paused}) => {
				calls.push(`paused ${paused}`);
				return ok(
					snapshot(projectId, ++agentSequence, {
						agent: {paused, busy: false, activity: [], sites: []},
					}),
				);
			},
			interruptAgent: async ({projectId}) => {
				calls.push('interrupt');
				return ok(snapshot(projectId, ++agentSequence));
			},
			forgetSite: async ({projectId, origin}) => {
				calls.push(`forget ${origin}`);
				sites.splice(sites.indexOf(origin), 1);
				return ok(
					snapshot(projectId, ++agentSequence, {
						agent: {
							paused: false,
							busy: false,
							activity: [],
							sites: [...sites],
						},
					}),
				);
			},
			onEvent: next => {
				listener = next;
				return () => {
					unsubscribed++;
				};
			},
			onRegionFocus: () => () => {},
		} satisfies BrowserApi,
		getSettings: async () => ok(settings),
		updateSettings: async ({patch}: {patch: Partial<DesktopSettings>}) => {
			calls.push(`settings ${JSON.stringify(patch)}`);
			Object.assign(settings, patch);
			return ok(settings);
		},
	};
	const states: BrowserState[] = [];
	const controller = new BrowserController(bridge, state => states.push(state));
	return {
		bridge,
		controller,
		calls,
		boundsSent,
		findSent,
		states,
		emit: (event: BrowserEvent) => listener(event),
		unsubscribed: () => unsubscribed,
	};
}

test('#75 BRW-02 browser Find accepts only the current page and latest request', async t => {
	const f = fixture();
	const {controller} = f;
	await controller.select('one');
	f.emit({type: 'snapshot', snapshot: snapshot('one', 3, {findTarget: 7})});
	f.emit({type: 'find-open', projectId: 'two', target: 7});
	f.emit({type: 'find-open', projectId: 'one', target: 6});
	t.is(controller.getState().find, null);
	f.emit({type: 'find-open', projectId: 'one', target: 7});
	t.is(controller.getState().find?.query, '');
	controller.setFindQuery('first');
	controller.setFindQuery('latest');
	const [first, latest] = f.findSent;
	t.like(latest, {
		action: 'start',
		projectId: 'one',
		target: 7,
		query: 'latest',
	});
	if (first.action !== 'start' || latest.action !== 'start') return t.fail();
	const result = {
		type: 'find-result',
		projectId: 'one',
		target: 7,
		requestId: latest.requestId,
		matches: 3,
		activeMatch: 2,
	} as const;
	f.emit({...result, requestId: first.requestId});
	f.emit({...result, projectId: 'two'});
	f.emit({...result, target: 6});
	t.is(controller.getState().find?.matches, 0);
	f.emit(result);
	t.like(controller.getState().find, {matches: 3, activeMatch: 2});
	f.emit({type: 'snapshot', snapshot: snapshot('one', 4, {findTarget: 8})});
	f.emit(result);
	controller.stepFind('next');
	controller.closeFind();
	t.is(controller.getState().find, null);
	t.is(f.findSent.length, 2);
});

test('BRW-04 selecting a project loads its snapshot and the public browsing setting', async t => {
	const f = fixture({publicSites: true});
	await f.controller.select('one');
	const state = f.controller.getState();
	t.is(state.projectId, 'one');
	t.is(state.snapshot?.sequence, 2);
	t.true(state.publicSites);
	t.false(state.loading);
});

test('BRW-04 a late answer for a project that was switched away is dropped', async t => {
	const late = deferred<IpcResult<BrowserSnapshot>>();
	const f = fixture({
		get: ({projectId}) =>
			projectId === 'one'
				? late.promise
				: Promise.resolve(ok(snapshot(projectId, 9))),
	});
	const first = f.controller.select('one');
	await f.controller.select('two');
	late.resolve(ok(snapshot('one', 99)));
	await first;
	t.is(f.controller.getState().projectId, 'two');
	t.is(f.controller.getState().snapshot?.projectId, 'two');
});

test('BRW-04 events apply only for the selected project and only when newer', async t => {
	const f = fixture();
	await f.controller.select('one');
	f.emit({type: 'snapshot', snapshot: snapshot('one', 7, {status: 'ready'})});
	t.is(f.controller.getState().snapshot?.sequence, 7);
	f.emit({type: 'snapshot', snapshot: snapshot('one', 5, {status: 'failed'})});
	t.is(f.controller.getState().snapshot?.sequence, 7);
	f.emit({type: 'snapshot', snapshot: snapshot('two', 50)});
	t.is(f.controller.getState().snapshot?.projectId, 'one');
});

test('BRW-02 an address is normalised, an empty one is ignored and a refusal is shown', async t => {
	const f = fixture();
	await f.controller.select('one');
	t.false(await f.controller.open('   '));
	t.true(await f.controller.open('localhost:5173'));
	t.deepEqual(f.calls, ['open http://localhost:5173']);
	const refused = fixture({
		open: async () =>
			failure('Public sites are off. Turn them on to open this page.'),
	});
	await refused.controller.select('one');
	t.false(await refused.controller.open('example.com'));
	t.is(
		refused.controller.getState().error,
		'Public sites are off. Turn them on to open this page.',
	);
});

test('BRW-02 a request that a newer one replaced neither shows its refusal nor ends the wait', async t => {
	const first = deferred<IpcResult<BrowserSnapshot>>();
	const second = deferred<IpcResult<BrowserSnapshot>>();
	let sent = 0;
	const f = fixture({open: () => (sent++ === 0 ? first : second).promise});
	await f.controller.select('one');
	const slow = f.controller.open('localhost:1');
	const next = f.controller.open('localhost:2');
	first.resolve(failure('The browser belongs to the active project only'));
	t.false(await slow);
	t.like(f.controller.getState(), {error: null, pending: true});
	second.resolve(
		ok(snapshot('one', 3, {status: 'ready', url: 'http://localhost:2'})),
	);
	t.true(await next);
	t.like(f.controller.getState(), {error: null, pending: false});
});

test('BRW-02 back, forward, reload and stop go to the bridge for the project', async t => {
	const f = fixture();
	await f.controller.select('one');
	for (const action of ['back', 'forward', 'reload', 'stop'] as const)
		await f.controller.navigate(action);
	t.deepEqual(f.calls, ['back', 'forward', 'reload', 'stop']);
	const none = fixture();
	t.false(await none.controller.navigate('reload'));
	t.deepEqual(none.calls, []);
});

test('BRW-03 allowing public sites saves the setting and then opens the blocked address', async t => {
	const f = fixture();
	await f.controller.select('one');
	t.false(f.controller.getState().publicSites);
	t.true(await f.controller.allowAndOpen('https://example.com/a'));
	t.deepEqual(f.calls, [
		'settings {"publicBrowsingEnabled":true}',
		'open https://example.com/a',
	]);
	t.true(f.controller.getState().publicSites);
});

test('BRW-03 turning public sites off is saved without opening anything', async t => {
	const f = fixture({publicSites: true});
	await f.controller.select('one');
	t.true(await f.controller.setPublicSites(false));
	t.deepEqual(f.calls, ['settings {"publicBrowsingEnabled":false}']);
	t.false(f.controller.getState().publicSites);
});

test('BRW-02 bounds are sent once per change, wait for a project, and a switch resends', async t => {
	const f = fixture();
	const early = {x: 1, y: 2, width: 3, height: 4};
	f.controller.setBounds(early);
	t.deepEqual(f.boundsSent, []);
	await f.controller.select('one');
	t.deepEqual(f.boundsSent, [early]);
	const bounds = {x: 1, y: 2, width: 300, height: 200};
	f.controller.setBounds(bounds);
	f.controller.setBounds({...bounds});
	f.controller.setBounds(null);
	await Promise.resolve();
	t.deepEqual(f.boundsSent, [early, bounds, null]);
	await f.controller.select('two');
	f.controller.setBounds(null);
	await Promise.resolve();
	t.deepEqual(f.boundsSent, [early, bounds, null, null]);
});

test('BRW-01 disposing stops listening and ignores later answers', async t => {
	const late = deferred<IpcResult<BrowserSnapshot>>();
	const f = fixture({get: () => late.promise});
	const pending = f.controller.select('one');
	f.controller.dispose();
	late.resolve(ok(snapshot('one', 9)));
	await pending;
	t.is(f.unsubscribed(), 1);
	t.is(f.controller.getState().snapshot, null);
	t.false(await f.controller.open('localhost:3000'));
});

test('BRW-04 a subscriber hears each change until it unsubscribes or the controller is disposed', async t => {
	const f = fixture();
	let heard = 0;
	const stop = f.controller.subscribe(() => heard++);
	await f.controller.select('one');
	const afterSelect = heard;
	t.true(afterSelect > 0);
	f.emit({type: 'snapshot', snapshot: snapshot('one', 7, {status: 'ready'})});
	t.is(heard, afterSelect + 1);
	f.emit({type: 'snapshot', snapshot: snapshot('one', 5, {status: 'failed'})});
	t.is(heard, afterSelect + 1);
	stop();
	f.emit({type: 'snapshot', snapshot: snapshot('one', 8, {status: 'ready'})});
	t.is(heard, afterSelect + 1);
	let late = 0;
	f.controller.subscribe(() => late++);
	f.controller.dispose();
	f.emit({type: 'snapshot', snapshot: snapshot('one', 9, {status: 'ready'})});
	t.is(late, 0);
});

test('BRW-01 the last viewport is sent again for the next project, so its page is placed without a resize', async t => {
	const f = fixture();
	await f.controller.select('one');
	const bounds = {x: 4, y: 5, width: 320, height: 240};
	f.controller.setBounds(bounds);
	await f.controller.select('two');
	t.deepEqual(f.boundsSent, [bounds, bounds]);
	f.controller.setBounds({...bounds});
	t.is(f.boundsSent.length, 2);
	await f.controller.select(null);
	t.is(f.boundsSent.length, 2);
});

test('BRW-05 the profile list loads with the project and follows each change the user makes', async t => {
	const f = fixture();
	await f.controller.select('one');
	t.deepEqual(f.controller.getState().profiles, {
		profiles: [],
		current: 'project',
	});
	t.true(await f.controller.createProfile('Docs'));
	t.deepEqual(f.controller.getState().profiles?.profiles, [
		{id: 'id-Docs', name: 'Docs'},
	]);
	t.true(await f.controller.setProfile('id-Docs'));
	t.is(f.controller.getState().profiles?.current, 'id-Docs');
	t.true(await f.controller.deleteProfile('id-Docs'));
	t.deepEqual(f.controller.getState().profiles, {
		profiles: [],
		current: 'project',
	});
	t.deepEqual(f.calls, ['create Docs', 'profile id-Docs', 'delete id-Docs']);
});

test('BRW-08 clearing a profile and opening externally go to the bridge for the project, and need a project', async t => {
	const f = fixture();
	t.false(await f.controller.clearData('default'));
	t.false(await f.controller.openExternal());
	await f.controller.select('one');
	t.true(await f.controller.clearData('default'));
	t.true(await f.controller.openExternal());
	t.deepEqual(f.calls, ['clear default', 'external']);
});

test('BRW-05 a refused profile change shows the reason and keeps the previous choice', async t => {
	const f = fixture({
		setProfile: async () => failure('That browser profile does not exist'),
	});
	await f.controller.select('one');
	t.false(
		await f.controller.setProfile('0c7b2a54-1d6e-4f8a-9b3c-5e2d1a0f9c88'),
	);
	t.is(f.controller.getState().error, 'That browser profile does not exist');
	t.is(f.controller.getState().profiles?.current, 'project');
});

test('BRW-18 the Nanocoder browser setting is read with the project and saved on its own', async t => {
	const f = fixture({nanocoderBrowser: true});
	await f.controller.select('one');
	t.true(f.controller.getState().nanocoderBrowser);
	t.true(await f.controller.setNanocoderBrowser(false));
	t.deepEqual(f.calls, ['settings {"nanocoderBrowserEnabled":false}']);
	t.false(f.controller.getState().nanocoderBrowser);
	t.false(f.controller.getState().publicSites);
});

test('BRW-18 the Nanocoder browser starts off until settings say otherwise', async t => {
	const f = fixture();
	t.false(f.controller.getState().nanocoderBrowser);
	await f.controller.select('one');
	t.false(f.controller.getState().nanocoderBrowser);
});

test('BRW-14 taking control and letting the agent continue go through main and show its answer', async t => {
	const f = fixture();
	await f.controller.select('one');
	t.true(await f.controller.setAgentPaused(true));
	t.true(f.controller.getState().snapshot?.agent.paused);
	t.true(await f.controller.setAgentPaused(false));
	t.false(f.controller.getState().snapshot?.agent.paused);
	t.true(await f.controller.interruptAgent());
	t.deepEqual(f.calls, ['paused true', 'paused false', 'interrupt']);
});

test('DEC-50 forgetting an always-allowed site goes through main and shows its answer', async t => {
	const f = fixture();
	await f.controller.select('one');
	t.true(await f.controller.forgetSite('https://docs.example.com'));
	t.deepEqual(f.controller.getState().snapshot?.agent.sites, [
		'https://api.example.com',
	]);
	t.deepEqual(f.calls, ['forget https://docs.example.com']);
});

test('BRW-14 agent controls do nothing without a project', async t => {
	const f = fixture();
	t.false(await f.controller.setAgentPaused(true));
	t.false(await f.controller.interruptAgent());
	t.false(await f.controller.forgetSite('https://docs.example.com'));
	t.deepEqual(f.calls, []);
});

test('browser controller routes writes through external settings and ignores delayed project-load reads', async t => {
	const f = fixture();
	let resolveProfiles: (() => void) | null = null;
	let stored: DesktopSettings = {
		...defaultWorkspaceSettings,
		terminalAutoStart: true,
	};
	const settingsController = new SettingsController({
		getSettings: async () => ({ok: true, value: stored}),
		updateSettings: async ({patch}) => {
			stored = {...stored, ...patch};
			return {ok: true, value: stored};
		},
	});
	await settingsController.load();
	f.bridge.getSettings = async () => {
		throw new Error(
			'managed browser controller must not read settings directly',
		);
	};
	f.bridge.browser.profiles = () =>
		new Promise(resolve => {
			resolveProfiles = () =>
				resolve({ok: true, value: {current: 'project', profiles: []}});
		});
	const synced = new BrowserController(
		f.bridge,
		() => {},
		patch => settingsController.update(patch),
	);
	const stopSync = settingsController.subscribe(() =>
		synced.syncSettings(settingsController.snapshot().settings),
	);
	const selecting = synced.select('one');
	// Save newer settings while browser.profiles is still pending.
	await settingsController.update({theme: 'light', terminalAutoStart: false});
	resolveProfiles?.();
	await selecting;
	t.is(settingsController.snapshot().settings.theme, 'light');
	t.false(settingsController.snapshot().settings.terminalAutoStart);

	// Browser toggles write through the shared settings controller.
	t.true(await synced.setPublicSites(true));
	t.true(settingsController.snapshot().settings.publicBrowsingEnabled);
	t.true(synced.getState().publicSites);
	stopSync();
	synced.dispose();
	synced.syncSettings({
		publicBrowsingEnabled: false,
		nanocoderBrowserEnabled: false,
	});
	t.true(synced.getState().publicSites);
});

test('a delayed browser settings reply does not overwrite newer shared settings', async t => {
	const f = fixture();
	const pendingWrites: Array<() => void> = [];
	let stored = {...defaultWorkspaceSettings};
	const settingsController = new SettingsController({
		getSettings: async () => ({ok: true, value: stored}),
		updateSettings: ({patch}) => {
			const snapshot = {...stored, ...patch};
			stored = snapshot;
			return new Promise(resolve => {
				pendingWrites.push(() => resolve({ok: true, value: snapshot}));
			});
		},
	});
	await settingsController.load();
	const synced = new BrowserController(
		f.bridge,
		() => {},
		patch => settingsController.update(patch),
	);
	const stopSync = settingsController.subscribe(() =>
		synced.syncSettings(settingsController.snapshot().settings),
	);
	// Start enabling publicSites (reply 0 carries nanocoderBrowserEnabled: false).
	const first = synced.setPublicSites(true);
	// While reply 0 is still delayed, enable nanocoderBrowser (reply 1 carries both true).
	const second = settingsController.update({nanocoderBrowserEnabled: true});
	pendingWrites[1]?.();
	await second;
	t.true(synced.getState().nanocoderBrowser);
	t.true(synced.getState().publicSites);
	// Now the stale first reply arrives with nanocoderBrowserEnabled: false.
	pendingWrites[0]?.();
	await first;
	t.true(synced.getState().nanocoderBrowser);
	t.true(synced.getState().publicSites);
	stopSync();
	synced.dispose();
});

test('BRW-04 background snapshots update only their own tab and stop at close', async t => {
	const f = fixture();
	const {controller} = f;
	await controller.select('one');
	controller.selectTab('browser:2');
	const send = (tabId: string, sequence: number) =>
		f.emit({type: 'snapshot', snapshot: snapshot('one', sequence, {tabId})});
	send('browser:2', 3);
	send('browser', 12);
	send('browser', 7);
	t.is(controller.getState().snapshot?.sequence, 3);
	t.is(controller.getState().pages?.get('browser')?.sequence, 12);
	controller.closeTab('browser');
	send('browser', 14);
	t.false(controller.getState().pages?.has('browser'));
	t.is(controller.getState().snapshot?.tabId, 'browser:2');
});
