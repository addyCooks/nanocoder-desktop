import {randomUUID} from 'node:crypto';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import test from 'ava';
import {IpcFailure} from '@/main/ipc/handle-request';
import {
	type ConnectOptions,
	connectNanocoder,
} from '@/main/nanocoder/acp-client';
import {FakeClock} from '@/main/nanocoder/fixtures/fake-clock';
import {
	fakeEvents,
	fakeProject,
	fakeRuntime,
	removeFakeProjects,
} from '@/main/nanocoder/fixtures/fake-project';
import {connectProject} from '@/main/nanocoder/open-project';
import {type Resolution, resolveNanocoder} from '@/main/nanocoder/runtime';
import {ProjectSupervisor} from '@/main/nanocoder/supervisor';
import type {ProjectControls, ProjectEvent, ProjectInfo} from '@/shared/ipc';

const runtime = {
	...fakeRuntime,
	version: '9.9.9',
	nodeVersion: process.version,
	source: 'override' as const,
};
const project = (mode?: string): ProjectInfo => {
	const root = fakeProject(mode);
	return {
		id: randomUUID(),
		canonicalRoot: root,
		sessionCwd: root,
		displayName: 'fake',
		trusted: true,
		defaultMode: 'normal',
		availability: 'available',
		createdAt: '',
		lastOpenedAt: '',
	};
};
const make = (
	options: Partial<ConstructorParameters<typeof ProjectSupervisor>[0]> = {},
) =>
	new ProjectSupervisor({
		resolveRuntime: async () => ({ok: true, runtime}),
		clientInfo: {name: 'test', version: '0.0.0'},
		confirmTrust: async () => false,
		...options,
	});

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(done => {
		resolve = done;
	});
	return {promise, resolve};
}

function nextEvent(
	supervisor: ProjectSupervisor,
	matches: (event: ProjectEvent) => boolean,
) {
	return new Promise<ProjectEvent>(resolve => {
		const unsubscribe = supervisor.subscribe(event => {
			if (!matches(event)) return;
			unsubscribe();
			resolve(event);
		});
	});
}

test.after.always(removeFakeProjects);

test('recents invalidations contain only identity and share per-project metadata sequences', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	const other = project();
	const events: ProjectEvent[] = [];
	supervisor.subscribe(event => events.push(event));
	supervisor.announceProject(chosen);
	supervisor.publishProjectsChanged(chosen.id);
	supervisor.publishProjectsChanged(other.id);
	t.deepEqual(events.slice(1), [
		{type: 'projects-changed', projectId: chosen.id, sequence: 2},
		{type: 'projects-changed', projectId: other.id, sequence: 1},
	]);
	t.is(supervisor.getState(chosen.id).status, 'stopped');
	t.is(supervisor.getState(other.id).status, 'stopped');
});

test('controls publications share project metadata sequencing and clone their payload (CHAT-10)', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	const other = project();
	const controls: ProjectControls = {
		projectId: chosen.id,
		revision: randomUUID(),
		configOptions: [],
		modelScope: 'project',
		threadId: null,
		modelGate: {enabled: false, reason: 'available after the first message'},
	};
	const events: ProjectEvent[] = [];
	supervisor.subscribe(event => events.push(event));
	supervisor.announceProject(chosen);
	supervisor.publishControls(controls);
	supervisor.publishThreadRemoved(chosen.id, 'fixture-thread');
	supervisor.publishControls({...controls, projectId: other.id});
	t.deepEqual(
		events.map(event => [event.type, event.sequence]),
		[
			['project', 1],
			['project-controls', 2],
			['thread-removed', 3],
			['project-controls', 1],
		],
	);
	const published = events[1];
	t.is(published?.type, 'project-controls');
	if (published?.type !== 'project-controls') return;
	t.deepEqual(published.controls, controls);
	controls.revision = randomUUID();
	t.not(published.controls.revision, controls.revision);
});

test('the native trust confirmer receives only the main-owned canonical project root (DEC-30)', async t => {
	const chosen = {...project('untrusted'), trusted: false};
	const roots: string[] = [];
	const supervisor = make({
		confirmTrust: async (_refusal, root) => {
			roots.push(root);
			return false;
		},
	});
	t.teardown(() => supervisor.close());
	t.is((await supervisor.probeProject(chosen)).status, 'untrusted');
	t.deepEqual(roots, [chosen.canonicalRoot]);
});

test('state replay preserves process identity and gates with a new sequence', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	let lastSequence = 0;
	supervisor.subscribe(event => {
		lastSequence = event.sequence;
	});
	await supervisor.ensureProcess(chosen);
	const connection = supervisor.getConnection(chosen.id);
	const before = supervisor.getState(chosen.id);
	const beforeSequence = lastSequence;
	const replay = nextEvent(supervisor, event => event.type === 'supervisor');
	supervisor.replayState(chosen.id);
	const event = await replay;
	t.is(event.type, 'supervisor');
	t.is(event.projectId, chosen.id);
	t.true(event.sequence > beforeSequence);
	t.deepEqual(supervisor.getState(chosen.id).gates, before.gates);
	t.truthy(before.gates?.versionPolicy.reason);
	t.is(supervisor.getConnection(chosen.id), connection);
	supervisor.replayState('unknown');
});

test('a reentrant starting subscriber shares ownership and all children exit on close', async t => {
	const chosen = project();
	let lookups = 0;
	const connections: Awaited<ReturnType<typeof connectNanocoder>>[] = [];
	const supervisor = make({
		resolveRuntime: async () => {
			lookups++;
			return {ok: true, runtime};
		},
		connect: async options => {
			const connection = await connectProject(options);
			if (!('status' in connection)) connections.push(connection);
			return connection;
		},
	});
	t.teardown(() => supervisor.close());
	let nested: Promise<unknown> | undefined;
	supervisor.subscribe(event => {
		if (
			event.type === 'supervisor' &&
			event.state.status === 'starting' &&
			!nested
		)
			nested = supervisor.ensureProcess(chosen);
	});
	const start = supervisor.ensureProcess(chosen);
	t.is(nested, start);
	await start;
	t.is(lookups, 1);
	t.is(connections.length, 1);
	await supervisor.close();
	t.deepEqual(await connections[0].exited, {code: 0, signal: null});
});

test('shutdown from the starting publication owns and aborts the registered start', async t => {
	const chosen = project();
	let lookups = 0;
	const supervisor = make({
		resolveRuntime: async () => {
			lookups++;
			return {ok: true, runtime};
		},
	});
	let closing: Promise<void> | undefined;
	supervisor.subscribe(event => {
		if (event.type === 'supervisor' && event.state.status === 'starting')
			closing = supervisor.close();
	});
	await supervisor.ensureProcess(chosen);
	await closing;
	t.is(lookups, 0);
	t.is(supervisor.getState(chosen.id).status, 'stopped');
	t.throws(() => supervisor.ensureProcess(project()), {instanceOf: IpcFailure});
});

test('cancellation rejects late permissions until the turn settles and allows a new turn', async t => {
	const outcomes: string[] = [];
	const supervisor = make({
		connect: options =>
			connectProject({
				...options,
				onPermission: async request => {
					const response = await options.onPermission?.(request);
					if (!response) throw new Error('Missing permission handler');
					outcomes.push(response.outcome.outcome);
					return response;
				},
			}),
	});
	t.teardown(() => supervisor.close());
	const chosen = project('two-tools');
	await supervisor.ensureProcess(chosen);
	const connection = supervisor.getConnection(chosen.id);
	const {id} = await connection.newSession('normal');
	let approvals = 0;
	let cancelled: Promise<void> | undefined;
	const unsubscribe = supervisor.subscribe(event => {
		if (event.type === 'turn' && event.events[0].type === 'permission') {
			approvals++;
			if (approvals === 1) cancelled = supervisor.cancel(chosen.id, id);
		}
	});
	t.deepEqual(await supervisor.prompt(chosen.id, id, 'cancel both'), {
		stopReason: 'cancelled',
	});
	await cancelled;
	unsubscribe();
	t.is(approvals, 1);
	t.is(supervisor.getState(chosen.id).activeThreadId, null);
	t.deepEqual(outcomes, ['cancelled', 'cancelled']);
	const next = nextEvent(
		supervisor,
		event => event.type === 'turn' && event.events[0].type === 'permission',
	);
	const following = supervisor.prompt(chosen.id, id, 'next turn');
	await next;
	await supervisor.cancel(chosen.id, id);
	t.deepEqual(await following, {stopReason: 'cancelled'});
});

test('a cancel Nanocoder ignores stops the process after the grace period and leaves the project usable', async t => {
	const clock = new FakeClock();
	const supervisor = make({clock, cancelGraceMs: 10_000});
	t.teardown(() => supervisor.close());
	const chosen = project('ignore-cancel');
	await supervisor.ensureProcess(chosen);
	const {id} = await supervisor.getConnection(chosen.id).newSession('normal');
	const running = nextEvent(
		supervisor,
		event => event.type === 'supervisor' && event.state.activeThreadId === id,
	);
	const turn = supervisor.prompt(chosen.id, id, 'never ends');
	await running;
	const cancelled = supervisor.cancel(chosen.id, id);
	await new Promise(resolve => setImmediate(resolve));
	t.is(supervisor.getState(chosen.id).status, 'ready');
	clock.advance(10_000);
	t.deepEqual(await turn, {stopReason: 'cancelled'});
	await cancelled;
	const state = supervisor.getState(chosen.id);
	t.is(state.status, 'stopped');
	t.is(state.activeThreadId, null);
	t.regex(state.reason ?? '', /did not stop the turn/);
	t.is((await supervisor.ensureProcess(chosen)).status, 'ready');
	t.is(supervisor.getState(chosen.id).reason, null);
});

test('a cancel Nanocoder honours settles without stopping the process', async t => {
	const clock = new FakeClock();
	const supervisor = make({clock, cancelGraceMs: 10_000});
	t.teardown(() => supervisor.close());
	const chosen = project('wait-for-cancel');
	await supervisor.ensureProcess(chosen);
	const {id} = await supervisor.getConnection(chosen.id).newSession('normal');
	const running = nextEvent(
		supervisor,
		event => event.type === 'supervisor' && event.state.activeThreadId === id,
	);
	const turn = supervisor.prompt(chosen.id, id, 'stops on cancel');
	await running;
	await supervisor.cancel(chosen.id, id);
	t.deepEqual(await turn, {stopReason: 'cancelled'});
	t.is(clock.pending, 0);
	clock.advance(10_000);
	t.is(supervisor.getState(chosen.id).status, 'ready');
	t.is(supervisor.getState(chosen.id).reason, null);
});

test('permissions outside the active session are cancelled instead of becoming hidden approvals', async t => {
	let request: ConnectOptions['onPermission'];
	let approvals = 0;
	const supervisor = make({
		connect: options => {
			request = options.onPermission;
			return connectProject(options);
		},
	});
	t.teardown(() => supervisor.close());
	const chosen = project();
	supervisor.subscribe(event => {
		if (event.type === 'turn' && event.events[0].type === 'permission')
			approvals++;
	});
	await supervisor.ensureProcess(chosen);
	const ask = request;
	if (!ask) throw new Error('Missing permission handler');
	const permission = {
		sessionId: 'other-session',
		toolCall: {toolCallId: 'other'},
		options: [{optionId: 'allow', name: 'Allow', kind: 'allow_once' as const}],
	};
	t.deepEqual(await ask(permission), {outcome: {outcome: 'cancelled'}});
	const {id} = await supervisor.getConnection(chosen.id).newSession('normal');
	const waiting = nextEvent(
		supervisor,
		event => event.type === 'turn' && event.events[0].type === 'permission',
	);
	const turn = supervisor.prompt(chosen.id, id, 'live');
	await waiting;
	t.deepEqual(await ask(permission), {outcome: {outcome: 'cancelled'}});
	t.is(approvals, 1);
	await supervisor.cancel(chosen.id, id);
	await turn;
});

test('a turn that ends normally withdraws its leftover approvals (ACP-10)', async t => {
	let request: ConnectOptions['onPermission'];
	const supervisor = make({
		connect: options => {
			request = options.onPermission;
			return connectProject(options);
		},
	});
	t.teardown(() => supervisor.close());
	const chosen = project();
	const closed: string[] = [];
	supervisor.subscribe(event => {
		if (event.type !== 'turn') return;
		for (const item of event.events)
			if (item.type === 'permission-closed') closed.push(item.id);
	});
	await supervisor.ensureProcess(chosen);
	const ask = request;
	if (!ask) throw new Error('Missing permission handler');
	const {id} = await supervisor.getConnection(chosen.id).newSession('normal');
	const waiting = nextEvent(
		supervisor,
		event => event.type === 'turn' && event.events[0].type === 'permission',
	);
	const turn = supervisor.prompt(chosen.id, id, 'live');
	const shown = (await waiting) as Extract<ProjectEvent, {type: 'turn'}>;
	const first = shown.events[0];
	if (first.type !== 'permission') throw new Error('Missing permission');
	const leftover = ask({
		sessionId: id,
		toolCall: {toolCallId: 'leftover'},
		options: [{optionId: 'allow', name: 'Allow', kind: 'allow_once' as const}],
	});
	t.true(supervisor.answerPermission(chosen.id, id, first.request.id, 'allow'));
	t.is((await turn).stopReason, 'end_turn');
	t.deepEqual(await leftover, {outcome: {outcome: 'cancelled'}});
	t.is(closed.length, 2);
});

test('an ask_user question is display-marked and still answers only with an offered option', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project('ask-user');
	await supervisor.ensureProcess(chosen);
	const {id} = await supervisor.getConnection(chosen.id).newSession('normal');
	const waiting = nextEvent(
		supervisor,
		event => event.type === 'turn' && event.events[0].type === 'permission',
	);
	const turn = supervisor.prompt(chosen.id, id, 'ask');
	const event = await waiting;
	if (event.type !== 'turn' || event.events[0].type !== 'permission')
		throw new Error('Expected permission');
	const {request} = event.events[0];
	t.is(request.question, true);
	t.false(supervisor.answerPermission(chosen.id, id, request.id, 'unoffered'));
	t.true(supervisor.answerPermission(chosen.id, id, request.id, 'answer-1'));
	t.deepEqual(await turn, {stopReason: 'end_turn'});
});

test('an ordinary tool approval is never marked as a question', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	await supervisor.ensureProcess(chosen);
	const {id} = await supervisor.getConnection(chosen.id).newSession('normal');
	const waiting = nextEvent(
		supervisor,
		event => event.type === 'turn' && event.events[0].type === 'permission',
	);
	const turn = supervisor.prompt(chosen.id, id, 'run');
	const event = await waiting;
	if (event.type !== 'turn' || event.events[0].type !== 'permission')
		throw new Error('Expected permission');
	const {request} = event.events[0];
	t.is(request.question, undefined);
	t.true(supervisor.answerPermission(chosen.id, id, request.id, 'deny'));
	await turn;
});

test('cancellation from the active-state publication prevents the prompt entirely', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	await supervisor.ensureProcess(chosen);
	const connection = supervisor.getConnection(chosen.id);
	const {id} = await connection.newSession('normal');
	let cancelled: Promise<void> | undefined;
	supervisor.subscribe(event => {
		if (
			event.type === 'supervisor' &&
			event.state.activeThreadId === id &&
			!cancelled
		)
			cancelled = supervisor.cancel(chosen.id, id);
	});
	t.deepEqual(await supervisor.prompt(chosen.id, id, 'not sent'), {
		stopReason: 'cancelled',
	});
	await cancelled;
	t.false(
		fakeEvents(connection.stderr.lines()).some(
			event => event.method === 'session/prompt',
		),
	);
	t.is(supervisor.getState(chosen.id).activeThreadId, null);
});

test('coalesces simultaneous starts for one project at its canonical root', async t => {
	const roots: string[] = [];
	const supervisor = make({
		resolveRuntime: async root => {
			roots.push(root);
			return {ok: true, runtime};
		},
	});
	t.teardown(() => supervisor.close());
	const chosen = project();
	const [first, second] = await Promise.all([
		supervisor.ensureProcess(chosen),
		supervisor.ensureProcess(chosen),
	]);
	t.is(first.status, 'ready');
	t.deepEqual(first, second);
	t.deepEqual(roots, [chosen.canonicalRoot]);
	const connection = supervisor.getConnection(chosen.id);
	t.is(
		fakeEvents(connection.stderr.lines()).find(event => event.started)?.cwd,
		chosen.canonicalRoot,
	);
	t.is((await supervisor.ensureProcess(chosen)).status, 'ready');
	t.is(supervisor.getConnection(chosen.id), connection);
	t.throws(
		() => supervisor.ensureProcess({...chosen, canonicalRoot: fakeProject()}),
		{instanceOf: IpcFailure},
	);
	t.throws(() => supervisor.ensureProcess({...chosen, id: randomUUID()}), {
		instanceOf: IpcFailure,
	});
});

test('runs two processes concurrently and isolates turn events, approvals and cancellation', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const projects = [project(), project()];
	const events: ProjectEvent[] = [];
	supervisor.subscribe(event => events.push(event));
	await Promise.all(projects.map(p => supervisor.ensureProcess(p)));
	const [a, b] = projects;
	const ca = supervisor.getConnection(a.id);
	const cb = supervisor.getConnection(b.id);
	t.not(ca, cb);
	await Promise.all([ca.newSession('normal'), cb.newSession('normal')]);
	const waiting = projects.map(p =>
		nextEvent(
			supervisor,
			event =>
				event.type === 'turn' &&
				event.projectId === p.id &&
				event.events[0].type === 'permission',
		),
	);
	const turns = projects.map(p =>
		supervisor.prompt(p.id, 'fake-session', 'fake request'),
	);
	const approvals = await Promise.all(waiting);
	await t.throwsAsync(supervisor.prompt(a.id, 'fake-session', 'overlap'), {
		instanceOf: IpcFailure,
	});
	for (const event of approvals) {
		if (event.type !== 'turn' || event.events[0].type !== 'permission')
			throw new Error('Expected permission');
		const request = event.events[0].request;
		t.false(
			supervisor.answerPermission(
				event.projectId === a.id ? b.id : a.id,
				event.threadId,
				request.id,
				'allow',
			),
		);
		t.false(
			supervisor.answerPermission(
				event.projectId,
				'other-session',
				request.id,
				'allow',
			),
		);
		t.false(
			supervisor.answerPermission(
				event.projectId,
				event.threadId,
				request.id,
				'unoffered',
			),
		);
		if (event.projectId === a.id)
			t.true(
				supervisor.answerPermission(a.id, event.threadId, request.id, 'allow'),
			);
	}
	await supervisor.cancel(b.id, 'fake-session');
	t.deepEqual(await Promise.all(turns), [
		{stopReason: 'end_turn'},
		{stopReason: 'cancelled'},
	]);
	for (const p of projects) {
		const turns = events.filter(e => e.type === 'turn' && e.projectId === p.id);
		t.deepEqual(
			turns.map(e => e.sequence),
			turns.map((_, i) => i + 1),
		);
		const changes = events.filter(
			e => e.type !== 'turn' && e.projectId === p.id,
		);
		t.deepEqual(
			changes.map(e => e.sequence),
			changes.map((_, i) => i + 1),
		);
	}
	await supervisor.stop(a.id);
	t.is(supervisor.getState(b.id).status, 'ready');
	t.is(supervisor.getState(a.id).status, 'stopped');
});

test('refuses untrusted metadata and roots that are missing, relative or changed', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	t.throws(() => supervisor.ensureProcess({...chosen, trusted: false}), {
		instanceOf: IpcFailure,
	});
	t.throws(
		() => supervisor.ensureProcess({...chosen, availability: 'missing'}),
		{instanceOf: IpcFailure},
	);
	t.throws(
		() => supervisor.ensureProcess({...chosen, canonicalRoot: 'relative'}),
		{instanceOf: IpcFailure},
	);
	const state = await supervisor.ensureProcess({
		...chosen,
		sessionCwd: fakeProject(),
	});
	t.is(state.status, 'failed');
	t.regex(state.reason ?? '', /canonical project root changed/);
	t.throws(() => supervisor.getConnection(chosen.id), {instanceOf: IpcFailure});
});

const symlinkTest = process.platform === 'win32' ? test.skip : test;
symlinkTest(
	'pre-trust launch rechecks CLI and Node links into the project',
	async t => {
		for (const which of ['cli', 'node']) {
			const chosen = {...project(), trusted: false};
			const target = path.join(chosen.canonicalRoot, '..tools', which);
			mkdirSync(path.dirname(target), {recursive: true});
			writeFileSync(target, '');
			const link = path.join(fakeProject(), 'runtime-link');
			symlinkSync(target, link);
			let confirmations = 0;
			const supervisor = make({
				resolveRuntime: async () => ({
					ok: true,
					runtime: {
						...runtime,
						...(which === 'cli' ? {cliPath: link} : {nodePath: link}),
					},
				}),
				confirmTrust: async () => {
					confirmations++;
					return true;
				},
			});
			t.teardown(() => supervisor.close());
			const state = await supervisor.probeProject(chosen);
			t.is(state.status, 'failed', which);
			t.regex(state.reason ?? '', /runtime changed or is inside/);
			t.is(confirmations, 0);
			t.throws(() => supervisor.getConnection(chosen.id), {
				instanceOf: IpcFailure,
			});
		}
	},
);

symlinkTest(
	'refuses a saved canonical root that now resolves through a link',
	async t => {
		const supervisor = make();
		t.teardown(() => supervisor.close());
		const chosen = project();
		const link = `${fakeProject()}/linked`;
		symlinkSync(chosen.canonicalRoot, link, 'dir');
		const state = await supervisor.ensureProcess({
			...chosen,
			canonicalRoot: link,
			sessionCwd: link,
		});
		t.is(state.status, 'failed');
		t.regex(state.reason ?? '', /canonical project root changed/);
	},
);

test('refuses old package versions before any process or trust launch', async t => {
	let starts = 0;
	const supervisor = make({
		resolveRuntime: async () => ({
			ok: true,
			runtime: {...runtime, version: '1.30.0'},
		}),
		connect: async () => {
			starts++;
			throw new Error('Must not launch');
		},
	});
	t.teardown(() => supervisor.close());
	const chosen = project();
	const state = await supervisor.ensureProcess(chosen);
	t.is(state.status, 'unsupported');
	t.regex(state.reason ?? '', /below the minimum 1.31.0/);
	t.is(starts, 0);
	t.true(
		Object.values(supervisor.getCapabilityGates(chosen.id).features).every(
			g => !g.enabled && !!g.reason,
		),
	);
});

test('checks initialize version even when package metadata claims a newer version', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project('old-version');
	const state = await supervisor.ensureProcess(chosen);
	t.is(state.status, 'unsupported');
	t.regex(state.reason ?? '', /Nanocoder 1.30.0 is below/);
	t.is(state.agent?.version, '1.30.0');
	t.throws(() => supervisor.getConnection(chosen.id), {instanceOf: IpcFailure});
});

test('a published-like 1.31.0 fails preflight before opening a project or asking for trust (ACP-20)', async t => {
	let confirmations = 0;
	const supervisor = make({
		resolveRuntime: async () => ({
			ok: true,
			runtime: {...runtime, version: '1.31.0'},
		}),
		confirmTrust: async () => {
			confirmations++;
			return true;
		},
	});
	t.teardown(() => supervisor.close());
	const chosen = project();
	const state = await supervisor.ensureProcess(chosen);
	t.is(state.status, 'unsupported');
	t.regex(state.reason ?? '', /could not verify.*directory trust check/i);
	t.is(confirmations, 0);
	t.is(state.agent, null);
	t.throws(() => supervisor.getConnection(chosen.id), {instanceOf: IpcFailure});
});

test('a runtime refusal that starting again cannot fix marks the state as not retryable, and the next start clears it', async t => {
	let refuse = true;
	const supervisor = make({
		resolveRuntime: async () =>
			refuse
				? {
						ok: false,
						code: 'DENIED',
						message: 'inside this project',
						retry: false,
					}
				: {ok: false, code: 'NOT_FOUND', message: 'not on PATH'},
	});
	t.teardown(() => supervisor.close());
	const chosen = project();
	const refused = await supervisor.ensureProcess(chosen);
	t.is(refused.status, 'failed');
	t.is(refused.reason, 'inside this project');
	t.is(refused.retry, false);
	refuse = false;
	const missing = await supervisor.restart(chosen);
	t.is(missing.status, 'failed');
	t.is(missing.retry, undefined);
});

test('records runtime resolution failures without exposing unexpected error details', async t => {
	for (const resolveRuntime of [
		async (): Promise<Resolution> => ({
			ok: false,
			code: 'DENIED',
			message: 'Nanocoder Desktop will not run the Nanocoder at /x',
		}),
		async (): Promise<Resolution> => {
			throw new Error('secret');
		},
	]) {
		const supervisor = make({resolveRuntime});
		const chosen = project();
		const state = await supervisor.ensureProcess(chosen);
		t.is(state.status, 'failed');
		t.false(state.reason?.includes('secret'));
		await supervisor.close();
	}
});

test('an untrusted project probe refuses exact ..tools override paths before any launch', async t => {
	for (const which of ['cli', 'node']) {
		const chosen = {...project(), trusted: false};
		const tools = path.join(chosen.canonicalRoot, '..tools');
		const [cli, externalCli] = [
			path.join(tools, 'nanocoder'),
			fakeProject(),
		].map(base => {
			const file = path.join(base, 'dist', 'cli.js');
			mkdirSync(path.dirname(file), {recursive: true});
			writeFileSync(
				path.join(base, 'package.json'),
				JSON.stringify({
					name: '@nanocollective/nanocoder',
					version: '9.9.9',
					type: 'module',
					bin: {nanocoder: 'dist/cli.js'},
				}),
			);
			copyFileSync(fakeRuntime.cliPath, file);
			return file;
		});
		const node = path.join(tools, 'node');
		writeFileSync(node, '');
		chmodSync(node, 0o755);
		let launches = 0;
		let confirmations = 0;
		let probed = false;
		const supervisor = make({
			resolveRuntime: (root, signal) =>
				resolveNanocoder({
					env: {
						NANOCODER_DESKTOP_CLI: which === 'cli' ? cli : externalCli,
						NANOCODER_DESKTOP_NODE: which === 'node' ? node : process.execPath,
					},
					platform: process.platform,
					untrustedRoots: [root],
					signal,
					readNodeVersion: async () => {
						probed = true;
						return 'v24.0.0';
					},
				}),
			connect: async options => {
				launches++;
				return connectProject(options);
			},
			confirmTrust: async () => {
				confirmations++;
				return true;
			},
		});
		t.teardown(() => supervisor.close());
		const state = await supervisor.probeProject(chosen);
		t.is(state.status, 'failed', which);
		t.regex(state.reason ?? '', /is inside this project/);
		t.is(state.retry, false);
		t.is(launches, 0);
		t.is(confirmations, 0);
		t.false(probed);
		t.throws(() => supervisor.getConnection(chosen.id), {
			instanceOf: IpcFailure,
		});
	}
});

test('the pre-launch guard independently rejects ..tools runtimes from an injected resolver', async t => {
	for (const which of ['cli', 'node']) {
		const chosen = {...project(), trusted: false};
		const file = path.join(
			chosen.canonicalRoot,
			'..tools',
			which === 'cli' ? 'nanocoder/dist/cli.js' : 'node',
		);
		mkdirSync(path.dirname(file), {recursive: true});
		writeFileSync(file, '');
		let launches = 0;
		let confirmations = 0;
		const supervisor = make({
			resolveRuntime: async () => ({
				ok: true,
				runtime: {
					...runtime,
					...(which === 'cli' ? {cliPath: file} : {nodePath: file}),
				},
			}),
			connect: async options => {
				await options.beforeLaunch?.();
				launches++;
				return connectProject(options);
			},
			confirmTrust: async () => {
				confirmations++;
				return true;
			},
		});
		t.teardown(() => supervisor.close());
		const state = await supervisor.probeProject(chosen);
		t.is(state.status, 'failed', which);
		t.regex(state.reason ?? '', /runtime changed or is inside/);
		t.is(launches, 0);
		t.is(confirmations, 0);
	}
});

test('trust refusal never restarts automatically and cancellation never grants trust', async t => {
	let starts = 0;
	let confirmations = 0;
	const supervisor = make({
		connect: options => {
			starts++;
			return connectProject(options);
		},
		confirmTrust: async () => {
			confirmations++;
			return false;
		},
		env: {...process.env, NANOCODER_TRUST_DIRECTORY: '1'},
	});
	t.teardown(() => supervisor.close());
	const chosen = project('untrusted');
	t.is(
		(await supervisor.probeProject({...chosen, trusted: false})).status,
		'untrusted',
	);
	await new Promise(resolve => setImmediate(resolve));
	t.is(starts, 1);
	t.is(confirmations, 1);
	t.is(supervisor.getState(chosen.id).restart.limit, 0);
});

test('quit aborts a pending runtime lookup and never launches its late result', async t => {
	const resolution = deferred<Resolution>();
	const entered = deferred<void>();
	let starts = 0;
	let lookupSignal: AbortSignal | undefined;
	const supervisor = make({
		resolveRuntime: (_root, signal) => {
			lookupSignal = signal;
			entered.resolve();
			return resolution.promise;
		},
		connect: async () => {
			starts++;
			throw new Error('Must not launch');
		},
	});
	const chosen = project();
	const start = supervisor.ensureProcess(chosen);
	await entered.promise;
	await supervisor.close();
	t.true(lookupSignal?.aborted);
	resolution.resolve({ok: true, runtime});
	await start;
	t.is(starts, 0);
	t.is(supervisor.getState(chosen.id).status, 'stopped');
	t.throws(() => supervisor.ensureProcess(project()), {instanceOf: IpcFailure});
});

test('quit aborts initialize and waits for the child to exit', async t => {
	const entered = deferred<void>();
	let connectionEnded = false;
	const supervisor = make({
		connect: async options => {
			entered.resolve();
			try {
				return await connectProject({
					...options,
					initializeTimeoutMs: 60_000,
					shutdownGraceMs: 30,
				});
			} finally {
				connectionEnded = true;
			}
		},
	});
	const chosen = project('silent');
	const start = supervisor.ensureProcess(chosen);
	await entered.promise;
	await supervisor.close();
	await start;
	t.true(connectionEnded);
	t.is(supervisor.getState(chosen.id).status, 'stopped');
});

test('quit while a trust dialog is pending prevents a late trust grant', async t => {
	const confirmation = deferred<boolean>();
	const entered = deferred<void>();
	const supervisor = make({
		confirmTrust: () => {
			entered.resolve();
			return confirmation.promise;
		},
	});
	const chosen = project('untrusted');
	const start = supervisor.probeProject(chosen);
	await entered.promise;
	await supervisor.close();
	confirmation.resolve(true);
	await start;
	t.is(supervisor.getState(chosen.id).status, 'stopped');
});

test('stop coalesces, refuses a concurrent start and permits an explicit later start', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	await supervisor.ensureProcess(chosen);
	const stopped = supervisor.stop(chosen.id);
	t.is(supervisor.stop(chosen.id), stopped);
	t.throws(() => supervisor.ensureProcess(chosen), {instanceOf: IpcFailure});
	await stopped;
	t.is((await supervisor.ensureProcess(chosen)).status, 'ready');
});

test('shutdown cancels waiting approvals and closes every project before returning', async t => {
	const supervisor = make();
	const chosen = project();
	await supervisor.ensureProcess(chosen);
	const connection = supervisor.getConnection(chosen.id);
	await connection.newSession('normal');
	const waiting = nextEvent(
		supervisor,
		e => e.type === 'turn' && e.events[0].type === 'permission',
	);
	const turn = supervisor.prompt(chosen.id, 'fake-session', 'fake');
	await waiting;
	await supervisor.close();
	await turn.catch(() => {});
	t.deepEqual(await connection.exited, {code: 0, signal: null});
	t.is(supervisor.getState(chosen.id).status, 'stopped');
	t.is(supervisor.close(), supervisor.close());
});

test('exit is reported and subscription/state copies stay isolated', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project('die-in-turn');
	let updates = 0;
	const unsubscribe = supervisor.subscribe(() => {
		updates++;
	});
	await supervisor.ensureProcess(chosen);
	const copy = supervisor.getState(chosen.id);
	copy.status = 'stopped';
	t.is(supervisor.getState(chosen.id).status, 'ready');
	const connection = supervisor.getConnection(chosen.id);
	await connection.newSession('normal');
	const failed = nextEvent(
		supervisor,
		e => e.type === 'supervisor' && e.state.status === 'failed',
	);
	await t.throwsAsync(supervisor.prompt(chosen.id, 'fake-session', 'fake'));
	await failed;
	t.is(supervisor.getState(chosen.id).exit?.code, 3);
	unsubscribe();
	const before = updates;
	await supervisor.stop(chosen.id);
	t.is(updates, before);
	t.is(supervisor.getState('unknown').status, 'stopped');
	t.is((await supervisor.stop('unknown')).status, 'stopped');
	t.is((await supervisor.restart(chosen)).status, 'ready');
	t.is(supervisor.getDiagnostics(chosen.id).projectId, chosen.id);
	t.throws(() => supervisor.getDiagnostics('unknown'), {
		instanceOf: IpcFailure,
	});
	t.throws(() => supervisor.getCapabilityGates('unknown'), {
		instanceOf: IpcFailure,
	});
});

test('bounded shutdown kills a process which ignores EOF and termination', async t => {
	const connection = await connectNanocoder({
		runtime,
		root: fakeProject('ignore-shutdown'),
		clientInfo: {name: 'test', version: '0.0.0'},
		shutdownGraceMs: 30,
	});
	await connection.close();
	const exit = await connection.exited;
	t.true(exit.signal === 'SIGKILL' || process.platform === 'win32');
});

symlinkTest(
	'rechecks the canonical root after a pending runtime lookup',
	async t => {
		const chosen = project();
		let launches = 0;
		const supervisor = make({
			resolveRuntime: async () => {
				renameSync(chosen.canonicalRoot, `${fakeProject()}/previous`);
				symlinkSync(fakeProject(), chosen.canonicalRoot, 'dir');
				return {ok: true, runtime};
			},
			connect: async options => {
				await options.beforeLaunch?.();
				launches++;
				return connectProject(options);
			},
		});
		t.teardown(() => supervisor.close());
		t.is((await supervisor.ensureProcess(chosen)).status, 'failed');
		t.is(launches, 0);
	},
);

symlinkTest(
	'a folder swap during the trust dialog cannot grant trust to its replacement',
	async t => {
		const chosen = project('untrusted');
		const replacement = fakeProject('untrusted');
		const supervisor = make({
			confirmTrust: async () => {
				renameSync(chosen.canonicalRoot, `${fakeProject()}/previous`);
				symlinkSync(replacement, chosen.canonicalRoot, 'dir');
				return true;
			},
		});
		t.teardown(() => supervisor.close());
		const state = await supervisor.probeProject(chosen);
		t.is(state.status, 'failed');
		t.false(existsSync(`${replacement}/.fake-trusted`));
		t.regex(state.reason ?? '', /canonical project root changed/);
	},
);

test('a cleanup failure waits for all other project cleanup before rejecting', async t => {
	const supervisor = make();
	const a = project();
	const b = project();
	await Promise.all([supervisor.ensureProcess(a), supervisor.ensureProcess(b)]);
	const ca = supervisor.getConnection(a.id);
	const cb = supervisor.getConnection(b.id);
	const closeA = ca.close;
	const closeB = cb.close;
	const release = deferred<void>();
	const entered = deferred<void>();
	ca.close = async () => {
		await closeA();
		throw new Error('fake cleanup failure');
	};
	cb.close = async () => {
		entered.resolve();
		await release.promise;
		await closeB();
	};
	let settled = false;
	const closing = supervisor.close().finally(() => {
		settled = true;
	});
	const rejection = t.throwsAsync(closing, {instanceOf: AggregateError});
	await entered.promise;
	await new Promise(resolve => setImmediate(resolve));
	t.false(settled);
	release.resolve();
	await rejection;
	t.deepEqual(await cb.exited, {code: 0, signal: null});
});

test('ACP-22 each project process gets the browser server scoped to that project, and the gate reports it', async t => {
	const chosen = project();
	writeFileSync(path.join(chosen.canonicalRoot, '.fake-mcp-http'), '');
	const asked: string[] = [];
	const supervisor = make({
		mcpServers: projectId => {
			asked.push(projectId);
			return {ready: () => true, lease: () => undefined};
		},
	});
	t.teardown(() => supervisor.close());
	const state = await supervisor.ensureProcess(chosen);
	t.deepEqual(asked, [chosen.id]);
	t.deepEqual(state.gates?.features.browserControl, {
		enabled: true,
		reason: null,
	});
	t.true(supervisor.getConnection(chosen.id).browserServer);
});

test('ACP-22 without a running browser server the gate stays off with its reason', async t => {
	const chosen = project();
	writeFileSync(path.join(chosen.canonicalRoot, '.fake-mcp-http'), '');
	const supervisor = make({mcpServers: () => undefined});
	t.teardown(() => supervisor.close());
	const state = await supervisor.ensureProcess(chosen);
	t.deepEqual(state.gates?.features.browserControl, {
		enabled: false,
		reason: 'The desktop browser server is not running for this project.',
	});
});

test('BRW-18 every project process reads the Nanocoder browser setting through the supervisor', async t => {
	const chosen = project();
	let seen: ConnectOptions['disabledTools'];
	const disabledTools = () => ['browser'];
	const supervisor = make({
		disabledTools,
		connect: async options => {
			seen = options.disabledTools;
			return connectProject(options);
		},
	});
	t.teardown(() => supervisor.close());
	await supervisor.ensureProcess(chosen);
	t.is(seen, disabledTools);
});

const SITE_QUESTION = {
	title: 'Let the agent use https://example.com in the in-app browser?',
	options: [
		{id: 'thread', name: 'allow for this chat', kind: 'allow_once' as const},
		{id: 'block', name: 'block', kind: 'reject_once' as const},
	],
};

test('BRW-13 a desktop question appears in the active turn of its own chat and returns only the offered answer', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	await supervisor.ensureProcess(chosen);
	const {id} = await supervisor.getConnection(chosen.id).newSession('normal');
	t.is(await supervisor.askDesktop(chosen.id, id, SITE_QUESTION), null);
	const nanocoderAsks = nextEvent(
		supervisor,
		event => event.type === 'turn' && event.events[0].type === 'permission',
	);
	const turn = supervisor.prompt(chosen.id, id, 'run');
	await nanocoderAsks;
	const desktopAsks = nextEvent(
		supervisor,
		event =>
			event.type === 'turn' &&
			event.events[0].type === 'permission' &&
			event.events[0].request.title === SITE_QUESTION.title,
	);
	const answer = supervisor.askDesktop(chosen.id, id, SITE_QUESTION);
	const event = await desktopAsks;
	if (event.type !== 'turn' || event.events[0].type !== 'permission')
		throw new Error('Expected permission');
	const {request} = event.events[0];
	t.deepEqual(
		request.options.map(option => option.id),
		['thread', 'block'],
	);
	t.is(
		await supervisor.askDesktop(chosen.id, 'other-session', SITE_QUESTION),
		null,
	);
	t.false(supervisor.answerPermission(chosen.id, id, request.id, 'always'));
	t.true(supervisor.answerPermission(chosen.id, id, request.id, 'thread'));
	t.is(await answer, 'thread');
	await supervisor.cancel(chosen.id, id);
	await turn;
});

test('BRW-14 a desktop question withdrawn by the user, or by cancelling the turn, answers nothing', async t => {
	const supervisor = make();
	t.teardown(() => supervisor.close());
	const chosen = project();
	await supervisor.ensureProcess(chosen);
	const {id} = await supervisor.getConnection(chosen.id).newSession('normal');
	const nanocoderAsks = nextEvent(
		supervisor,
		event => event.type === 'turn' && event.events[0].type === 'permission',
	);
	const turn = supervisor.prompt(chosen.id, id, 'run');
	await nanocoderAsks;
	const controller = new AbortController();
	const withdrawn = supervisor.askDesktop(
		chosen.id,
		id,
		SITE_QUESTION,
		controller.signal,
	);
	controller.abort();
	t.is(await withdrawn, null);
	const pending = supervisor.askDesktop(chosen.id, id, SITE_QUESTION);
	await supervisor.cancel(chosen.id, id);
	t.is(await pending, null);
	await turn;
	t.is(supervisor.sessionMode(chosen.id, id), 'normal');
	t.is(supervisor.sessionMode(chosen.id, 'other'), undefined);
});

test('REL-02 a bundled runtime shows as bundled with no untested warning, and an override of the same build still warns', async t => {
	const bundled = make({
		resolveRuntime: async () => ({
			ok: true,
			runtime: {...runtime, source: 'bundled' as const},
		}),
	});
	t.teardown(() => bundled.close());
	const first = project();
	const bundledState = await bundled.ensureProcess(first);
	t.is(bundledState.gates?.versionPolicy.status, 'bundled');
	t.is(bundledState.gates?.versionPolicy.reason, null);
	const overridden = make();
	t.teardown(() => overridden.close());
	const second = project();
	const overrideState = await overridden.ensureProcess(second);
	t.is(overrideState.gates?.versionPolicy.status, 'untested');
});
