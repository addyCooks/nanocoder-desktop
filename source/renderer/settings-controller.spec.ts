import test from 'ava';
import {
	defaultWorkspaceSettings,
	OpenCycleGate,
	type SettingsBridge,
	SettingsController,
	shouldAutoStartTerminal,
	shouldOpenBrowserDefault,
	validateBrowserDefaultInput,
} from '@/renderer/settings-controller';
import type {DesktopSettings, IpcResult, SettingsPatch} from '@/shared/ipc';

type Result = IpcResult<DesktopSettings>;

const settingsWith = (patch: Partial<DesktopSettings>): DesktopSettings => ({
	...defaultWorkspaceSettings,
	...patch,
});

const ok = (patch: Partial<DesktopSettings>): Result => ({
	ok: true,
	value: settingsWith(patch),
});

const refused = (message: string): Result => ({
	ok: false,
	error: {code: 'VALIDATION', message, retryable: false},
});

function setup() {
	const reads: Array<(result: Result) => void> = [];
	const writes: Array<{patch: SettingsPatch; settle(result: Result): void}> =
		[];
	const bridge: SettingsBridge = {
		getSettings: () => new Promise<Result>(resolve => reads.push(resolve)),
		updateSettings: ({patch}) =>
			new Promise<Result>(settle => writes.push({patch, settle})),
	};
	const controller = new SettingsController(bridge);
	let notified = 0;
	controller.subscribe(() => {
		notified += 1;
	});
	return {controller, reads, writes, notified: () => notified};
}

test('starts with the store defaults, not yet loaded', t => {
	const {controller} = setup();
	t.deepEqual(controller.snapshot(), {
		settings: defaultWorkspaceSettings,
		loaded: false,
		saving: false,
		error: null,
	});
	t.is(defaultWorkspaceSettings.browserDefaultUrl, null);
	t.false(defaultWorkspaceSettings.terminalAutoStart);
	t.false(defaultWorkspaceSettings.publicBrowsingEnabled);
	t.false(defaultWorkspaceSettings.nanocoderBrowserEnabled);
});

test('the first load replaces the defaults and notifies', async t => {
	const {controller, reads, notified} = setup();
	const loading = controller.load();
	reads[0](ok({theme: 'light'}));
	await loading;
	t.is(controller.snapshot().settings.theme, 'light');
	t.true(controller.snapshot().loaded);
	t.is(controller.snapshot().error, null);
	t.is(notified(), 1);
});

test('a failed load keeps the defaults and reports the reason', async t => {
	const {controller, reads} = setup();
	const loading = controller.load();
	reads[0](refused('store unavailable'));
	await loading;
	t.false(controller.snapshot().loaded);
	t.is(controller.snapshot().error, 'store unavailable');
	t.is(controller.snapshot().settings, defaultWorkspaceSettings);
});

test('a load that began before an update cannot overwrite it', async t => {
	const {controller, reads, writes} = setup();
	const loading = controller.load();
	const saving = controller.update({theme: 'system'});
	writes[0].settle(ok({theme: 'system'}));
	await saving;
	reads[0](ok({theme: 'dark'}));
	await loading;
	t.is(controller.snapshot().settings.theme, 'system');
});

test('a load that began before a sync cannot overwrite it', async t => {
	const {controller, reads} = setup();
	const loading = controller.load();
	controller.sync(settingsWith({publicBrowsingEnabled: true}));
	reads[0](ok({publicBrowsingEnabled: false}));
	await loading;
	t.true(controller.snapshot().settings.publicBrowsingEnabled);
	t.true(controller.snapshot().loaded);
});

test('an update saves the patch, marks saving and stores the answer', async t => {
	const {controller, writes} = setup();
	const saving = controller.update({terminalAutoStart: true});
	t.true(controller.snapshot().saving);
	t.deepEqual(writes[0].patch, {terminalAutoStart: true});
	writes[0].settle(ok({terminalAutoStart: true}));
	const result = await saving;
	t.true(result.ok);
	t.deepEqual(controller.snapshot(), {
		settings: settingsWith({terminalAutoStart: true}),
		loaded: true,
		saving: false,
		error: null,
	});
});

test('a refused update keeps the settings and shows the reason', async t => {
	const {controller, writes} = setup();
	controller.sync(settingsWith({theme: 'light'}));
	const saving = controller.update({browserDefaultUrl: 'ftp://nope'});
	writes[0].settle(refused('not a web address'));
	const result = await saving;
	t.false(result.ok);
	t.is(controller.snapshot().settings.theme, 'light');
	t.is(controller.snapshot().settings.browserDefaultUrl, null);
	t.is(controller.snapshot().error, 'not a web address');
	t.false(controller.snapshot().saving);
});

test('a later success clears an earlier error', async t => {
	const {controller, writes} = setup();
	const first = controller.update({theme: 'light'});
	writes[0].settle(refused('busy'));
	await first;
	const second = controller.update({theme: 'light'});
	writes[1].settle(ok({theme: 'light'}));
	await second;
	t.is(controller.snapshot().error, null);
});

test('a thrown bridge call becomes a failed result', async t => {
	const controller = new SettingsController({
		getSettings: () => Promise.reject(new Error('gone')),
		updateSettings: () => Promise.reject(new Error('gone')),
	});
	const result = await controller.update({theme: 'light'});
	t.false(result.ok);
	t.is(controller.snapshot().error, 'settings could not be saved.');
	await controller.load();
	t.is(controller.snapshot().error, 'settings could not be read.');
});

test('overlapping updates stay saving until the last one and keep the newest answer', async t => {
	const {controller, writes} = setup();
	const first = controller.update({theme: 'light'});
	const second = controller.update({terminalAutoStart: true});
	writes[1].settle(ok({theme: 'light', terminalAutoStart: true}));
	await second;
	t.true(controller.snapshot().saving);
	writes[0].settle(ok({theme: 'light'}));
	await first;
	t.false(controller.snapshot().saving);
	t.true(controller.snapshot().settings.terminalAutoStart);
});

test('sync takes settings saved elsewhere and an update flows back out', async t => {
	const {controller, writes, notified} = setup();
	controller.sync(settingsWith({nanocoderBrowserEnabled: true}));
	t.true(controller.snapshot().settings.nanocoderBrowserEnabled);
	t.true(controller.snapshot().loaded);
	t.is(notified(), 1);
	const saving = controller.update({publicBrowsingEnabled: true});
	writes[0].settle(
		ok({nanocoderBrowserEnabled: true, publicBrowsingEnabled: true}),
	);
	const result = await saving;
	t.true(result.ok && result.value.publicBrowsingEnabled);
	t.true(controller.snapshot().settings.nanocoderBrowserEnabled);
});

test('an answer older than a sync does not replace it', async t => {
	const {controller, writes} = setup();
	const saving = controller.update({theme: 'light'});
	controller.sync(settingsWith({theme: 'system'}));
	writes[0].settle(ok({theme: 'light'}));
	await saving;
	t.is(controller.snapshot().settings.theme, 'system');
});

test('dispose stops notifications and ignores late answers', async t => {
	const {controller, reads, writes, notified} = setup();
	const loading = controller.load();
	const saving = controller.update({theme: 'light'});
	const before = notified();
	controller.dispose();
	reads[0](ok({theme: 'light'}));
	writes[0].settle(ok({theme: 'light'}));
	await Promise.all([loading, saving]);
	t.is(notified(), before);
	t.is(controller.snapshot().settings.theme, 'dark');
	t.false(controller.snapshot().saving);
});

test('unsubscribe removes one listener', t => {
	const {controller} = setup();
	let calls = 0;
	const stop = controller.subscribe(() => {
		calls += 1;
	});
	stop();
	controller.sync(defaultWorkspaceSettings);
	t.is(calls, 0);
});

test('an empty default address clears the setting', t => {
	t.deepEqual(validateBrowserDefaultInput(''), {
		ok: true,
		url: null,
		isPublic: false,
	});
	t.deepEqual(validateBrowserDefaultInput('   '), {
		ok: true,
		url: null,
		isPublic: false,
	});
});

test('a local default address is completed with http and is not public', t => {
	t.deepEqual(validateBrowserDefaultInput(' localhost:3000 '), {
		ok: true,
		url: 'http://localhost:3000',
		isPublic: false,
	});
	for (const local of ['127.0.0.1:8080/app', 'http://[::1]:5173'])
		t.like(validateBrowserDefaultInput(local), {ok: true, isPublic: false});
});

test('a public default address is completed with https and marked public', t => {
	t.deepEqual(validateBrowserDefaultInput('example.com'), {
		ok: true,
		url: 'https://example.com',
		isPublic: true,
	});
	t.like(validateBrowserDefaultInput('http://example.com/docs'), {
		ok: true,
		isPublic: true,
	});
});

test('hosts the main origin policy treats as public are marked public', t => {
	for (const host of ['app.localhost:3000', '127.example.com', '10.0.0.1'])
		t.like(validateBrowserDefaultInput(`http://${host}`), {
			ok: true,
			isPublic: true,
		});
});

test('a default address that is not a plain web address is refused', t => {
	for (const input of [
		'file:///etc/passwd',
		'javascript:alert(1)',
		'data:text/html,hi',
		'ftp://example.com',
		'about:blank',
		'http://user:pass@localhost:3000',
		'http://user@example.com',
		'http://local\thost:3000',
		'localhost:3000/\u0000',
		'http://exa\u007fmple.com',
		'http://',
		`https://example.com/${'a'.repeat(2048)}`,
	])
		t.deepEqual(
			validateBrowserDefaultInput(input),
			{
				ok: false,
				error:
					'enter a web address starting with http:// or https://, without credentials.',
			},
			input,
		);
});

test('a default address at the length limit is accepted', t => {
	const url = `https://example.com/${'a'.repeat(2048 - 20)}`;
	t.is(url.length, 2048);
	t.like(validateBrowserDefaultInput(url), {ok: true, url});
});

const browserReady = {
	browserTabOpen: true,
	projectId: 'p1',
	defaultUrl: 'http://localhost:5173',
	snapshot: {projectId: 'p1', status: 'closed', url: null, blocked: null},
	pending: false,
	loading: false,
};

test('the default address opens once in an empty browser tab', t => {
	t.true(shouldOpenBrowserDefault(browserReady));
});

test('the default address does not open when any guard fails', t => {
	const {snapshot} = browserReady;
	const cases: Array<[string, Partial<typeof browserReady>]> = [
		['tab closed', {browserTabOpen: false}],
		['no project', {projectId: null}],
		['no default', {defaultUrl: null}],
		['no snapshot yet', {snapshot: null as never}],
		['pending', {pending: true}],
		['loading', {loading: true}],
		['wrong project', {snapshot: {...snapshot, projectId: 'p2'}}],
		['page loading', {snapshot: {...snapshot, status: 'loading'}}],
		['page open', {snapshot: {...snapshot, status: 'ready'}}],
		['page failed', {snapshot: {...snapshot, status: 'failed'}}],
		[
			'address kept',
			{snapshot: {...snapshot, url: 'http://localhost:1' as never}},
		],
		[
			'blocked',
			{
				snapshot: {
					...snapshot,
					blocked: {
						url: 'https://x.test',
						reason: 'public-off',
						id: 1,
					} as never,
				},
			},
		],
	];
	for (const [name, patch] of cases)
		t.false(shouldOpenBrowserDefault({...browserReady, ...patch}), name);
});

const terminalReady = {
	terminalOpen: true,
	autoStart: true,
	projectId: 'p1',
	snapshot: {projectId: 'p1', status: 'stopped'},
	pending: false,
	loading: false,
};

test('the terminal does not start by default', t => {
	t.false(
		shouldAutoStartTerminal({
			...terminalReady,
			autoStart: defaultWorkspaceSettings.terminalAutoStart,
		}),
	);
});

test('with the setting on, an open drawer starts a stopped terminal', t => {
	t.true(shouldAutoStartTerminal(terminalReady));
});

test('the terminal does not start when any guard fails', t => {
	const cases: Array<[string, Parameters<typeof shouldAutoStartTerminal>[0]]> =
		[
			['drawer closed', {...terminalReady, terminalOpen: false}],
			['no project', {...terminalReady, projectId: null}],
			[
				'project not trusted',
				{...terminalReady, disabledReason: 'trust this project first'},
			],
			['no snapshot yet', {...terminalReady, snapshot: null}],
			['pending', {...terminalReady, pending: true}],
			['loading', {...terminalReady, loading: true}],
			[
				'wrong project',
				{...terminalReady, snapshot: {projectId: 'p2', status: 'stopped'}},
			],
			...['starting', 'running', 'stopping', 'failed', 'exited'].map(
				status =>
					[status, {...terminalReady, snapshot: {projectId: 'p1', status}}] as [
						string,
						Parameters<typeof shouldAutoStartTerminal>[0],
					],
			),
		];
	for (const [name, input] of cases)
		t.false(shouldAutoStartTerminal(input), name);
});

test('OpenCycleGate claims once per open cycle after settling and resets on close', t => {
	const gate = new OpenCycleGate();
	t.false(gate.claim(false, true));
	t.false(gate.claim(true, false));
	t.true(gate.claim(true, true));
	t.false(gate.claim(true, true));
	// Switching projects drops readiness and restores it without reopening.
	t.false(gate.claim(true, false));
	t.false(gate.claim(true, true));
	t.false(gate.claim(false, true));
	t.true(gate.claim(true, true));
});

test('OpenCycleGate.consume blocks the active cycle after a user action', t => {
	const gate = new OpenCycleGate();
	t.false(gate.claim(true, false));
	gate.consume();
	t.false(gate.claim(true, true));
	t.false(gate.claim(false, false));
	t.true(gate.claim(true, true));
});

test('OpenCycleGate.consumeNextOpen skips an explicit open until closed again', t => {
	const gate = new OpenCycleGate();
	gate.consumeNextOpen();
	t.false(gate.claim(true, true));
	t.false(gate.claim(false, true));
	t.true(gate.claim(true, true));
});
