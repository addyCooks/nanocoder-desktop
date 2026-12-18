import test from 'ava';
import {createProjectControls} from '@/main/controls/project-controls';
import {IpcFailure} from '@/main/ipc/handle-request';
import type {
	NanocoderConnection,
	SessionOffers,
} from '@/main/nanocoder/acp-client';
import {createSessionControls} from '@/main/nanocoder/session-controls';
import {createProjectOperations} from '@/main/threads/project-operations';
import type {ProjectControls, ProjectInfo, ThreadInfo} from '@/shared/ipc';

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(done => {
		resolve = done;
	});
	return {promise, resolve};
}

function fixture(
	perSessionModel = false,
	confirmProvider?: () => Promise<boolean>,
) {
	const project: ProjectInfo = {
		id: 'project',
		canonicalRoot: '/fixture',
		sessionCwd: '/fixture',
		displayName: 'fixture',
		trusted: true,
		defaultMode: 'normal',
		availability: 'available',
		createdAt: '',
		lastOpenedAt: '',
	};
	const thread: ThreadInfo = {
		id: 'thread',
		projectId: project.id,
		sessionCwd: '/fixture',
		nanocoderSessionId: 'session',
		title: 'fixture',
		archiveState: 'active',
		runState: 'ready',
		lastActivityAt: '',
		mode: 'normal',
		viewOnlyReason: null,
	};
	const projects = new Map([[project.id, project]]);
	const threads = new Map([[thread.id, thread]]);
	let offers: SessionOffers = {
		offeredModes: ['normal', 'plan', 'yolo'],
		configOptions: [
			{
				id: 'provider',
				name: 'provider',
				currentValue: 'a',
				options: [
					{name: 'a', value: 'a'},
					{name: 'b', value: 'b'},
				],
			},
			{
				id: 'model',
				name: 'model',
				currentValue: 'old',
				options: [
					{name: 'old', value: 'old'},
					{name: 'confirmed', value: 'confirmed'},
				],
			},
		],
	};
	const calls: unknown[][] = [];
	const listCalls: Array<string | undefined> = [];
	let startList = async (provider?: string) => ({
		providers: ['a', 'b'],
		provider: provider ?? 'a',
		model: 'old',
		models: ['old', 'newer'],
	});
	let mutate = async (): Promise<SessionOffers> => {
		const next = structuredClone(offers);
		if (next.configOptions?.[0]) next.configOptions[0].currentValue = 'b';
		if (next.configOptions?.[1])
			next.configOptions[1].currentValue = 'confirmed';
		offers = next;
		return structuredClone(next);
	};
	const ready = new Set<string>();
	const offersBySession = new Map<string, SessionOffers>();
	const rawOptions = (model = 'old') =>
		offers.configOptions?.map(option => ({
			...option,
			type: 'select',
			category: 'model',
			currentValue: option.id === 'model' ? model : option.currentValue,
		}));
	const notifications = createSessionControls({
		isReady: sessionId => ready.has(sessionId),
		isPrompting: () => false,
		setReady: () => {},
		setMode: async () => undefined,
		setConfigOption: async () => undefined,
		failure: (_code, message) => new Error(message),
	});
	const connection = {
		agent: {
			root: '/fixture',
			capabilities: {perSessionModel, startModels: true},
		},
		listModels: async (provider?: string) => {
			listCalls.push(provider);
			return startList(provider);
		},
		getSessionOffers: (sessionId: string) =>
			structuredClone(offersBySession.get(sessionId) ?? offers),
		observeConfigOptions: (
			observer: Parameters<typeof notifications.observeConfigOptions>[0],
		) =>
			notifications.observeConfigOptions({
				isCurrentSession: observer.isCurrentSession,
				onChange: sessionId => {
					const confirmed = notifications.getSessionOffers(sessionId);
					if (!confirmed) throw new Error('fixture notification was not ready');
					offers = confirmed;
					observer.onChange(sessionId);
				},
			}),
		setConfigOption: (sessionId: string, id: string, value: string) => {
			calls.push([sessionId, id, value]);
			return mutate();
		},
	} as unknown as NanocoderConnection;
	const connections = new Map<string, NanocoderConnection>([
		[project.id, connection],
	]);
	const operations = createProjectOperations({
		getProject: id => projects.get(id),
		getThread: (projectId, id) => {
			const row = threads.get(id);
			return row?.projectId === projectId ? row : undefined;
		},
		getConnection: id => connections.get(id),
	});
	const published: ProjectControls[] = [];
	const admissions: string[] = [];
	let canonicalise = async (path: string) => path;
	const controls = createProjectControls({
		confirmProvider,
		operations,
		runProjectOperation: (projectId, kind, work, scope) => {
			admissions.push(kind);
			return operations.runProjectOperation(projectId, kind, work, scope);
		},
		getProject: id => projects.get(id),
		getThread: (projectId, id) => {
			const row = threads.get(id);
			return row?.projectId === projectId ? row : undefined;
		},
		getConnection: id => connections.get(id),
		publishControls: snapshot => published.push(snapshot),
		canonicalise: path => canonicalise(path),
	});
	const observe = (row = thread) =>
		operations.runProjectOperation(project.id, 'prepare', async lease => {
			await operations.runOwnedStep(lease, async () => {
				ready.add(row.nanocoderSessionId ?? '');
				notifications.remember(
					row.nanocoderSessionId ?? '',
					offers.offeredModes.map(id => ({id})),
					rawOptions(),
				);
				controls.onSessionPrepared({
					lease,
					thread: row,
					connection,
					session: {id: row.nanocoderSessionId ?? '', mode: 'normal'},
					source: 'new',
				});
			});
		});
	const request = (value = 'b') => ({
		projectId: project.id,
		revision: controls.getProjectControls({projectId: project.id}).revision,
		configId: 'provider' as const,
		value,
	});
	return {
		project,
		thread,
		projects,
		threads,
		connections,
		connection,
		operations,
		controls,
		calls,
		listCalls,
		startList: (next: typeof startList) => {
			startList = next;
		},
		published,
		admissions,
		observe,
		request,
		notify: (sessionId = 'session', model = 'confirmed') =>
			notifications.updateConfigOptions(sessionId, rawOptions(model)),
		canonicalise: (next: typeof canonicalise) => {
			canonicalise = next;
		},
		mutate: (next: typeof mutate) => {
			mutate = next;
		},
		offers: (next: SessionOffers) => {
			offers = next;
		},
		sessionOffers: (sessionId: string, next: SessionOffers) => {
			offersBySession.set(sessionId, next);
		},
	};
}

test('notifications from a replaced preparation cannot update offers even while its session stays ready (ACP-14)', async t => {
	const f = fixture();
	await f.observe();
	const replacement = {...f.thread, nanocoderSessionId: 'replacement'};
	f.threads.set(f.thread.id, replacement);
	await f.observe(replacement);
	const before = f.controls.getProjectControls({projectId: f.project.id});
	const count = f.published.length;
	t.false(f.notify('session'));
	t.is(f.published.length, count);
	t.deepEqual(f.controls.getProjectControls({projectId: f.project.id}), before);
	t.true(f.notify('replacement'));
	t.not(f.published.at(-1)?.revision, before.revision);
	t.is(f.published.at(-1)?.configOptions[1]?.currentValue, 'confirmed');
});

test('a ready session owned by another thread can refresh the project-wide model without changing the active thread (ACP-14 CHAT-10)', async t => {
	const f = fixture();
	await f.observe();
	const other = {...f.thread, id: 'other', nanocoderSessionId: 'other-session'};
	f.threads.set(other.id, other);
	await f.observe(other);
	const before = f.controls.getProjectControls({projectId: f.project.id});
	t.true(f.notify('session'));
	t.not(f.published.at(-1)?.revision, before.revision);
	t.is(f.published.at(-1)?.configOptions[1]?.currentValue, 'confirmed');
	t.is(
		f.controls.getOwnedSession(f.project.id, other.id)?.session.id,
		'other-session',
	);
	t.is(
		f.controls.getOwnedSession(f.project.id, f.thread.id)?.session.id,
		'session',
	);
});

for (const change of [
	'deleted',
	'invalidated',
	'foreign connection',
	'disposed',
]) {
	test(`${change} notification owner cannot update the normalised cache or publish controls (ACP-14)`, async t => {
		const f = fixture();
		await f.observe();
		if (change === 'deleted') f.threads.delete(f.thread.id);
		if (change === 'invalidated') f.controls.invalidate(f.project.id);
		if (change === 'foreign connection')
			f.connections.set(f.project.id, {} as NanocoderConnection);
		if (change === 'disposed') f.controls.dispose();
		const count = f.published.length;
		t.false(f.notify());
		t.is(f.published.length, count);
		t.is(
			f.connection.getSessionOffers('session')?.configOptions?.[1]
				?.currentValue,
			'old',
		);
	});
}

test('get controls is side-effect free and has no model catalogue before a first session (CHAT-04)', t => {
	const f = fixture();
	const snapshot = f.controls.getProjectControls({projectId: 'project'});
	t.is(snapshot.projectId, 'project');
	t.regex(snapshot.revision, /^[0-9a-f-]{36}$/);
	t.deepEqual(snapshot.configOptions, []);
	t.false(snapshot.modelGate.enabled);
	t.true(
		snapshot.modelGate.reason?.includes('available after the first message'),
	);
	t.deepEqual(f.calls, []);
	t.deepEqual(f.published, []);
});

test('existing owned session offers are project-wide, cloned and independent of selected thread (CHAT-10)', async t => {
	const f = fixture();
	await f.observe();
	const snapshot = f.controls.getProjectControls({projectId: 'project'});
	t.true(snapshot.modelGate.enabled);
	t.is(snapshot.configOptions[0]?.currentValue, 'a');
	if (snapshot.configOptions[0])
		snapshot.configOptions[0].currentValue = 'forged';
	t.is(
		f.controls.getProjectControls({projectId: 'project'}).configOptions[0]
			?.currentValue,
		'a',
	);
	t.deepEqual(f.calls, []);
});

test('provider switch returns and publishes Nanocoder-confirmed different model with exactly one RPC (CHAT-10 ACP-14)', async t => {
	const f = fixture();
	await f.observe();
	const request = f.request();
	f.published.length = 0;
	const result = await f.controls.setProjectConfigOption(request);
	t.deepEqual(f.calls, [['session', 'provider', 'b']]);
	t.is(result.configOptions[0]?.currentValue, 'b');
	t.is(result.configOptions[1]?.currentValue, 'confirmed');
	t.not(result.revision, request.revision);
	t.deepEqual(f.published, [result]);
});

test('config changes enter through ThreadService tracked operation admission (CHAT-17)', async t => {
	const f = fixture();
	await f.observe();
	await f.controls.setProjectConfigOption(f.request());
	t.deepEqual(f.admissions, ['config']);
});

test('BUSY during any project turn means zero config RPCs and does not rotate an offers revision (CHAT-17)', async t => {
	const f = fixture();
	await f.observe();
	const request = f.request();
	const pending = deferred<void>();
	const turn = f.operations.runProjectOperation(
		'project',
		'prompt',
		async () => pending.promise,
	);
	const busy = f.controls.getProjectControls({projectId: 'project'});
	t.false(busy.modelGate.enabled);
	t.is(busy.revision, request.revision);
	await t.throwsAsync(f.controls.setProjectConfigOption(request), {
		instanceOf: IpcFailure,
		code: 'BUSY',
	});
	t.deepEqual(f.calls, []);
	pending.resolve();
	await turn;
	t.true(
		f.controls.getProjectControls({projectId: 'project'}).modelGate.enabled,
	);
});

test('stale revisions and foreign values refuse before any config RPC (ACP-14)', async t => {
	const f = fixture();
	await f.observe();
	await t.throwsAsync(
		f.controls.setProjectConfigOption({...f.request(), revision: 'stale'}),
		{code: 'DENIED'},
	);
	await t.throwsAsync(
		f.controls.setProjectConfigOption({...f.request(), value: 'foreign'}),
		{code: 'DENIED'},
	);
	t.deepEqual(f.calls, []);
});

test('offer invalidation during the native root check refuses before any config RPC (ACP-14)', async t => {
	const f = fixture();
	await f.observe();
	const pending = deferred<string>();
	f.canonicalise(() => pending.promise);
	const changing = f.controls.setProjectConfigOption(f.request());
	f.controls.invalidate('project');
	pending.resolve('/fixture');
	await t.throwsAsync(changing, {code: 'DENIED'});
	t.deepEqual(f.calls, []);
});

for (const change of [
	'root',
	'trust',
	'session',
	'thread removal',
	'connection',
] as const) {
	test(`changed ${change} during root validation cannot authorise a config RPC (ACP-14)`, async t => {
		const f = fixture();
		await f.observe();
		const pending = deferred<string>();
		f.canonicalise(() => pending.promise);
		const changing = f.controls.setProjectConfigOption(f.request());
		if (change === 'root')
			f.projects.set('project', {
				...f.project,
				canonicalRoot: '/other',
				sessionCwd: '/other',
			});
		if (change === 'trust')
			f.projects.set('project', {...f.project, trusted: false});
		if (change === 'session')
			f.threads.set('thread', {...f.thread, nanocoderSessionId: 'replacement'});
		if (change === 'thread removal') f.threads.delete('thread');
		if (change === 'connection')
			f.connections.set('project', {} as NanocoderConnection);
		pending.resolve('/fixture');
		await t.throwsAsync(changing);
		t.deepEqual(f.calls, []);
	});
}

test('partial upstream config failure publishes unavailable offers and blocks prompts until a replacement connection (ACP-14)', async t => {
	const f = fixture();
	await f.observe();
	f.mutate(async () => {
		throw new Error('private fixture details');
	});
	await t.throwsAsync(f.controls.setProjectConfigOption(f.request()), {
		code: 'AGENT_UNAVAILABLE',
		message: /restart Nanocoder/,
	});
	const after = f.controls.getProjectControls({projectId: 'project'});
	t.false(after.modelGate.enabled);
	t.deepEqual(after.configOptions, []);
	t.true(after.modelGate.reason?.includes('restart Nanocoder'));
	t.deepEqual(f.published.at(-1), after);
	await f.observe();
	t.false(
		f.controls.getProjectControls({projectId: 'project'}).modelGate.enabled,
	);
	await t.throwsAsync(
		f.operations.runProjectOperation('project', 'prompt', async lease => {
			f.controls.assertPromptAllowed({
				lease,
				connection: f.connection,
			});
		}),
		{code: 'AGENT_UNAVAILABLE'},
	);
	t.is(f.calls.length, 1);
});

test('late config success after invalidation stays reserved through settlement and never publishes a false success (CHAT-17 ACP-14)', async t => {
	const f = fixture();
	await f.observe();
	const pending = deferred<SessionOffers>();
	const invoked = deferred<void>();
	f.mutate(() => {
		invoked.resolve();
		return pending.promise;
	});
	const changing = f.controls.setProjectConfigOption(f.request());
	void changing.catch(() => undefined);
	await invoked.promise;
	f.operations.invalidate('project');
	f.controls.invalidate('project');
	f.connections.set('project', {} as NanocoderConnection);
	t.true(f.operations.isBusy('project'));
	const count = f.published.length;
	await t.throwsAsync(f.controls.setProjectConfigOption(f.request()), {
		code: 'BUSY',
	});
	pending.resolve({offeredModes: ['normal'], configOptions: []});
	await t.throwsAsync(changing, {code: 'AGENT_UNAVAILABLE'});
	t.false(f.operations.isBusy('project'));
	t.is(f.published.length, count);
	t.deepEqual(
		f.controls.getProjectControls({projectId: 'project'}).configOptions,
		[],
	);
	t.is(f.calls.length, 1);
});

test('a root check that fails refuses with a fixed message before any config RPC (ACP-14 SEC-07)', async t => {
	const f = fixture();
	await f.observe();
	f.canonicalise(async () => {
		throw new Error('ENOENT /secret/root');
	});
	await t.throwsAsync(f.controls.setProjectConfigOption(f.request()), {
		code: 'DENIED',
		message: 'The project root changed; locate and trust it again',
	});
	t.deepEqual(f.calls, []);
});

test('the model control says whether it changes one thread or the whole project, from what Nanocoder advertises (ACP-14 CHAT-10)', async t => {
	const shared = fixture();
	t.is(
		shared.controls.getProjectControls({projectId: shared.project.id})
			.modelScope,
		'project',
	);
	await shared.observe();
	t.is(
		shared.controls.getProjectControls({projectId: shared.project.id})
			.modelScope,
		'project',
	);
	const own = fixture(true);
	t.is(
		own.controls.getProjectControls({projectId: own.project.id}).modelScope,
		'project',
	);
	await own.observe();
	t.is(
		own.controls.getProjectControls({projectId: own.project.id}).modelScope,
		'thread',
	);
	t.is(own.published.at(-1)?.modelScope, 'thread');
});

function otherThread(f: ReturnType<typeof fixture>): ThreadInfo {
	const row = {...f.thread, id: 'other', nanocoderSessionId: 'other-session'};
	f.threads.set(row.id, row);
	return row;
}

function modelOf(controls: ProjectControls) {
	return controls.configOptions.find(option => option.id === 'model')
		?.currentValue;
}

function offersWithModel(f: ReturnType<typeof fixture>, model: string) {
	const next = structuredClone(
		f.connection.getSessionOffers('session') as SessionOffers,
	);
	const select = next.configOptions?.find(option => option.id === 'model');
	if (select) select.currentValue = model;
	return next;
}

test('with per-session model state the controls follow the selected thread, not the last prepared one (ACP-14 CHAT-10)', async t => {
	const f = fixture(true);
	const second = otherThread(f);
	f.sessionOffers('other-session', offersWithModel(f, 'second-model'));
	await f.observe();
	await f.observe(second);
	const read = () => f.controls.getProjectControls({projectId: f.project.id});
	t.is(read().threadId, 'other');
	t.is(modelOf(read()), 'second-model');
	const published = f.published.length;
	f.controls.selectThread(f.project.id, 'thread');
	t.is(read().threadId, 'thread');
	t.is(modelOf(read()), 'old');
	t.is(read().modelScope, 'thread');
	t.true(f.published.length > published);
	t.is(f.published.at(-1)?.threadId, 'thread');
	await f.controls.setProjectConfigOption(f.request());
	t.deepEqual(f.calls.at(-1)?.[0], 'session');
	f.controls.selectThread(f.project.id, 'other');
	t.is(modelOf(read()), 'second-model');
});

test('with per-session model state a selected thread with no session has no model options, and a request from the earlier thread is refused (ACP-14 CHAT-10)', async t => {
	const f = fixture(true);
	await f.observe();
	const stale = f.request('b');
	f.controls.selectThread(f.project.id, 'draft');
	const controls = f.controls.getProjectControls({projectId: f.project.id});
	t.is(controls.threadId, null);
	t.deepEqual(controls.configOptions, []);
	t.false(controls.modelGate.enabled);
	t.is(controls.modelScope, 'thread');
	const error = await t.throwsAsync(f.controls.setProjectConfigOption(stale));
	t.true(error instanceof IpcFailure);
	t.deepEqual(f.calls, []);
});

test('a session prepared for another thread does not move the controls off the selected one (ACP-14)', async t => {
	const f = fixture(true);
	const second = otherThread(f);
	f.sessionOffers('other-session', offersWithModel(f, 'second-model'));
	await f.observe();
	f.controls.selectThread(f.project.id, 'thread');
	await f.observe(second);
	const controls = f.controls.getProjectControls({projectId: f.project.id});
	t.is(controls.threadId, 'thread');
	t.is(modelOf(controls), 'old');
});

test('without per-session model state selecting a thread leaves the project-wide controls alone (ACP-14)', async t => {
	const f = fixture(false);
	await f.observe();
	const before = f.controls.getProjectControls({projectId: f.project.id});
	const count = f.published.length;
	f.controls.selectThread(f.project.id, 'draft');
	t.deepEqual(f.controls.getProjectControls({projectId: f.project.id}), before);
	t.is(f.published.length, count);
	t.true(before.modelGate.enabled);
});

test('DEC-51 lists models for a trusted ready project without a session or a lease', async t => {
	const f = fixture();
	const listed = await f.controls.listStartModels({
		projectId: f.project.id,
		provider: 'b',
	});
	t.deepEqual(listed, {
		projectId: f.project.id,
		providers: ['a', 'b'],
		provider: 'b',
		model: 'old',
		models: ['old', 'newer'],
	});
	t.deepEqual(f.listCalls, ['b']);
	t.deepEqual(f.admissions, []);
	t.deepEqual(f.calls, []);
});

test('DEC-51 refuses to list models for an untrusted, unavailable or connectionless project', async t => {
	const f = fixture();
	const refused = async () => {
		const error = await t.throwsAsync(
			f.controls.listStartModels({projectId: f.project.id}),
		);
		t.is((error as {code?: string}).code, 'UNAVAILABLE');
	};
	f.projects.set(f.project.id, {...f.project, trusted: false});
	await refused();
	f.projects.set(f.project.id, {...f.project, availability: 'missing'});
	await refused();
	f.projects.set(f.project.id, f.project);
	f.connections.delete(f.project.id);
	await refused();
	t.deepEqual(f.listCalls, []);
});

test('DEC-51 refuses to list models when the agent did not advertise them', async t => {
	const f = fixture();
	(f.connection.agent.capabilities as {startModels: boolean}).startModels =
		false;
	const error = await t.throwsAsync(
		f.controls.listStartModels({projectId: f.project.id}),
	);
	t.is((error as {code?: string}).code, 'UNSUPPORTED');
	t.deepEqual(f.listCalls, []);
});

test('DEC-51 reports a failed list as unavailable and drops an answer for a replaced connection', async t => {
	const f = fixture();
	f.startList(async () => {
		throw new Error('boom');
	});
	const failed = await t.throwsAsync(
		f.controls.listStartModels({projectId: f.project.id}),
	);
	t.is((failed as {code?: string}).code, 'AGENT_UNAVAILABLE');
	f.startList(async () => {
		f.connections.set(f.project.id, {
			...f.connection,
		} as unknown as NanocoderConnection);
		return {providers: ['a'], provider: 'a', model: 'm', models: ['m']};
	});
	const stale = await t.throwsAsync(
		f.controls.listStartModels({projectId: f.project.id}),
	);
	t.is((stale as {code?: string}).code, 'DENIED');
});

test('ACP-14 refuses a model revision issued for a different chat', async t => {
	const f = fixture(true);
	const second = otherThread(f);
	f.sessionOffers('other-session', offersWithModel(f, 'second-model'));
	await f.observe();
	await f.observe(second);
	const first = f.controls.getProjectControls({
		projectId: f.project.id,
		threadId: 'thread',
	});
	await t.throwsAsync(
		f.controls.setProjectConfigOption({
			...f.request('b'),
			threadId: 'other',
			revision: first.revision,
		}),
		{code: 'DENIED'},
	);
	t.deepEqual(f.calls, []);
});

test('CHAT-10 adding a provider requires confirmation before writing settings', async t => {
	const f = fixture();
	let writes = 0;
	f.connection.addProvider = async () => {
		writes++;
	};
	await t.throwsAsync(
		f.controls.addProvider({
			projectId: f.project.id,
			preset: 'Ollama',
			model: 'qwen:7b',
		}),
	);
	t.is(writes, 0);
});

test('CHAT-10 cancelling or losing project trust during confirmation prevents provider changes', async t => {
	for (const cancel of [true, false]) {
		const f = fixture(false, async () => {
			if (!cancel) f.projects.set(f.project.id, {...f.project, trusted: false});
			return !cancel;
		});
		let writes = 0;
		f.connection.addProvider = async () => {
			writes++;
		};
		const result = f.controls.addProvider({
			projectId: f.project.id,
			preset: 'Ollama',
			model: 'qwen',
		});
		if (cancel) t.false(await result);
		else await t.throwsAsync(result);
		t.is(writes, 0);
	}
});

test('CHAT-10 discovery and saving require consent on the same trusted connection', async t => {
	for (const action of ['discover', 'save'] as const) {
		for (const cancel of [true, false]) {
			const f = fixture(false, async () => {
				if (!cancel)
					f.projects.set(f.project.id, {...f.project, trusted: false});
				return !cancel;
			});
			let calls = 0;
			f.connection.providerSetup = async () => {
				calls++;
				return {models: []};
			};
			const result = f.controls.providerSetup({
				projectId: f.project.id,
				request: {
					action,
					template: 'custom',
					scope: 'session',
					answers: {providerName: 'Demo', baseUrl: 'https://example.org'},
				},
			});
			if (cancel) t.is(await result, null);
			else await t.throwsAsync(result);
			t.is(calls, 0);
		}
	}
});

test('CHAT-10 provider setup exposes templates without sending credentials back in errors', async t => {
	const f = fixture(false, async () => true);
	f.connection.providerSetup = async req => {
		if (req.action === 'templates') return {templates: []};
		throw new Error(req.answers.apiKey);
	};
	const projectId = f.project.id;
	t.deepEqual(
		await f.controls.providerSetup({projectId, request: {action: 'templates'}}),
		{templates: []},
	);
	const error = await t.throwsAsync(
		f.controls.providerSetup({
			projectId,
			request: {
				action: 'save',
				template: 'custom',
				scope: 'session',
				answers: {
					apiKey: 'do-not-echo',
					providerName: 'Demo',
					model: 'm',
					baseUrl: 'http://localhost:1234',
				},
			},
		}),
	);
	t.false(String(error).includes('do-not-echo'));
});
