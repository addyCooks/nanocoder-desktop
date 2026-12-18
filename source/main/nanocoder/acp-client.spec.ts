import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import test from 'ava';
import {
	type ConnectOptions,
	connectNanocoder,
	describeExit,
	isPreDispatchFailure,
	type NanocoderConnection,
	NanocoderFailure,
	nanocoderMessage,
	type SessionMcpServers,
} from '@/main/nanocoder/acp-client';
import {
	fakeEvents,
	fakeProject,
	fakeRuntime,
	removeFakeProjects,
} from '@/main/nanocoder/fixtures/fake-project';

function connect(root: string, options: Partial<ConnectOptions> = {}) {
	return connectNanocoder({
		runtime: fakeRuntime,
		root,
		clientInfo: {name: 'nanocoder-desktop', version: '0.0.0-test'},
		...options,
	});
}

async function rejection(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(error: unknown) => error,
	);
	if (!(error instanceof NanocoderFailure)) {
		throw new Error(`Expected a NanocoderFailure, got ${String(error)}`);
	}
	return error;
}

const failure = (root: string, options?: Partial<ConnectOptions>) =>
	rejection(connect(root, options));

test.after.always(removeFakeProjects);

function holdListStderr(root: string) {
	writeFileSync(path.join(root, '.fake-hold-list-stderr'), '');
	return () => writeFileSync(path.join(root, '.fake-release-list-stderr'), '');
}

async function waitForFakeMethod(
	connection: NanocoderConnection,
	method: string,
	count = 1,
) {
	const {stderr} = connection;
	const write = stderr.write;
	try {
		await new Promise<void>(resolve => {
			const check = () => {
				const seen = fakeEvents(stderr.lines()).filter(
					event => event.method === method,
				).length;
				if (seen >= count) resolve();
			};
			stderr.write = chunk => {
				write.call(stderr, chunk);
				check();
			};
			check();
		});
	} finally {
		stderr.write = write;
	}
}

test('ACP-18 listing filters by the canonical connection root without session creation or loading', async t => {
	const root = fakeProject();
	const release = holdListStderr(root);
	const connection = await connect(root);
	t.teardown(() => connection.close());
	t.deepEqual(await connection.listSessions?.(), {
		sessions: [
			{
				sessionId: 'discovered-session',
				cwd: root,
				title: 'existing saved session',
				updatedAt: '2026-10-29T12:00:00.000Z',
			},
		],
	});
	t.false(
		fakeEvents(connection.stderr.lines()).some(
			event => event.method === 'session/list',
		),
	);
	release();
	await waitForFakeMethod(connection, 'session/list');
	t.deepEqual(
		fakeEvents(connection.stderr.lines()).filter(event => event.method),
		[
			fakeEvents(connection.stderr.lines()).find(
				event => event.method === 'initialize',
			),
			{method: 'session/list', params: {cwd: root}},
		],
	);
});

test('ACP-18 unadvertised listing refuses without a list/load/new request', async t => {
	const connection = await connect(fakeProject('no-list'));
	t.teardown(() => connection.close());
	await waitForFakeMethod(connection, 'initialize');
	t.deepEqual(
		await rejection(connection.listSessions?.() ?? Promise.resolve()),
		new NanocoderFailure(
			'UNSUPPORTED',
			'This version of Nanocoder cannot list saved sessions',
		),
	);
	t.deepEqual(
		fakeEvents(connection.stderr.lines())
			.filter(event => event.method)
			.map(event => event.method),
		['initialize'],
	);
});

for (const state of ['list-fails', 'closed'] as const) {
	test(`ACP-18 ${state} listing fails safely without loading or creating a session`, async t => {
		const root = fakeProject(state);
		const release = holdListStderr(root);
		const connection = await connect(root);
		t.teardown(() => connection.close());
		await waitForFakeMethod(connection, 'initialize');
		if (state === 'closed') await connection.close();
		const error = await rejection(
			connection.listSessions?.() ?? Promise.resolve(),
		);
		t.is(error.code, 'AGENT_UNAVAILABLE');
		t.is(error.message, 'Nanocoder could not list saved sessions');
		t.false(
			fakeEvents(connection.stderr.lines()).some(
				event => event.method === 'session/list',
			),
		);
		release();
		if (state !== 'closed') await waitForFakeMethod(connection, 'session/list');
		t.deepEqual(
			fakeEvents(connection.stderr.lines())
				.filter(event => event.method)
				.map(event => event.method),
			state === 'closed' ? ['initialize'] : ['initialize', 'session/list'],
		);
	});
}

test('ACP-14 replay cleanup preserves closing config display without restoring control authority', async t => {
	let displayed = 0;
	const published: string[] = [];
	const connection = await connect(fakeProject('config-notify-close'), {
		runtime: {
			nodePath: process.execPath,
			cliPath: path.join(
				import.meta.dirname,
				'fixtures/fake-control-nanocoder.mjs',
			),
		},
		onUpdate: update => {
			if (update.sessionUpdate === 'config_option_update') displayed++;
		},
	});
	const session = await connection.newSession('normal');
	connection.observeConfigOptions?.({
		isCurrentSession: id => id === session.id,
		onChange: id => published.push(id),
	});
	await connection.close();
	t.is(displayed, 1);
	t.deepEqual(published, []);
	t.is(connection.getSessionOffers(session.id), undefined);
});

test('retains validated prompt-response tokens and vendor cost in main only (CHAT-19)', async t => {
	const connection = await connect(fakeProject('reported-usage'));
	t.teardown(() => connection.close());
	const session = await connection.newSession('normal');
	t.deepEqual(await connection.prompt(session.id, 'fixture'), {
		stopReason: 'end_turn',
		metadata: {
			usage: {inputTokens: 12, outputTokens: 8, totalTokens: 20, cost: 0.01},
		},
	});
});

test('records the protocol version, agent version and capabilities', async t => {
	const root = fakeProject();
	const connection = await connect(root);
	t.deepEqual(connection.agent, {
		root,
		protocolVersion: 1,
		name: 'nanocoder',
		version: '9.9.9',
		capabilities: {
			loadSession: true,
			sessions: {close: true, delete: true, list: true, resume: true},
			prompt: {image: false, audio: false, embeddedContext: false},
			mcp: {http: false, sse: false},
			perSessionModel: false,
			startModels: false,
			retention: null,
		},
	});
	await connection.close();
	t.deepEqual(await connection.exited, {code: 0, signal: null});
});

test('starts Nanocoder in the project root with read-only capabilities', async t => {
	const connection = await connect(fakeProject());
	await connection.close();
	const initialize = fakeEvents(connection.stderr.lines()).find(
		event => event.method === 'initialize',
	);
	t.deepEqual(initialize?.params, {
		protocolVersion: 1,
		clientCapabilities: {
			fs: {readTextFile: true, writeTextFile: false},
			terminal: false,
		},
		clientInfo: {name: 'nanocoder-desktop', version: '0.0.0-test'},
	});
});

test("shows Nanocoder's own message when it refuses the folder", async t => {
	const root = fakeProject('refuse');
	const error = await failure(root, {homeDir: path.dirname(root)});
	const folder = `~${path.sep}${path.basename(root)}`;
	t.is(error.code, 'AGENT_UNAVAILABLE');
	t.is(error.message, `Directory ${folder} is not trusted.`);
	t.deepEqual(error.trust, {
		reason: 'not-trusted',
		summary: `Directory ${folder} is not trusted.`,
	});
});

test('tells a changed folder apart from an untrusted one', async t => {
	const error = await failure(fakeProject('changed'));
	t.is(error.trust?.reason, 'changed');
});

test('redacts secrets in the message', async t => {
	const error = await failure(fakeProject('leak'));
	t.is(error.message, 'ACP initialization failed: Authorization: [redacted]');
	t.is(error.trust, undefined);
});

test('falls back to the exit code when Nanocoder leaves no message', async t => {
	const error = await failure(fakeProject('crash'));
	t.is(error.message, 'Nanocoder could not start (exit code 3)');
});

test('reports a runtime that cannot start', async t => {
	const error = await failure(fakeProject(), {
		runtime: {
			...fakeRuntime,
			nodePath: path.join(path.dirname(fakeRuntime.cliPath), 'no-such-node'),
		},
	});
	t.is(error.message, 'Nanocoder could not start');
});

test('ends the connection when stdout carries anything but ACP', async t => {
	const error = await failure(fakeProject('garbage'));
	t.is(
		error.message,
		'Nanocoder wrote something other than ACP to standard output',
	);
});

test('refuses another ACP protocol version', async t => {
	const error = await failure(fakeProject('future'));
	t.is(error.code, 'UNSUPPORTED');
	t.is(
		error.message,
		'Nanocoder uses ACP protocol version 2; this app supports version 1',
	);
});

test('gives up when Nanocoder does not answer', async t => {
	const error = await failure(fakeProject('silent'), {
		initializeTimeoutMs: 200,
	});
	t.is(error.message, 'Nanocoder did not answer within 0.2 seconds');
});

test('opens a session at the project root and sets its mode before handing it out', async t => {
	const root = fakeProject();
	const connection = await connect(root);
	const session = await connection.newSession('normal');
	await connection.close();
	t.deepEqual(session, {id: 'fake-session', mode: 'normal'});
	const requests = fakeEvents(connection.stderr.lines()).filter(
		event => event.method,
	);
	t.deepEqual(
		requests.map(event => event.method),
		['initialize', 'session/new', 'session/set_mode', 'session/close'],
	);
	t.like(requests[1].params, {cwd: root, mcpServers: []});
	t.deepEqual(requests[2].params, {
		sessionId: 'fake-session',
		modeId: 'normal',
	});
});

test('never sends a mode Nanocoder does not offer', async t => {
	const connection = await connect(fakeProject('no-normal'));
	const error = await rejection(connection.newSession('normal'));
	await connection.close();
	t.is(error.code, 'UNSUPPORTED');
	t.is(error.message, 'Nanocoder does not offer the normal mode');
	const methods = fakeEvents(connection.stderr.lines()).map(e => e.method);
	t.false(methods.includes('session/set_mode'));
	t.true(methods.includes('session/close'));
});

test('closes the session when its mode cannot be set', async t => {
	const connection = await connect(fakeProject('mode-fails'));
	const error = await rejection(connection.newSession('normal'));
	await connection.close();
	t.is(error.message, 'Nanocoder did not set the normal mode');
	const methods = fakeEvents(connection.stderr.lines()).map(e => e.method);
	t.true(methods.includes('session/close'));
});

test('reports a session Nanocoder could not start', async t => {
	const connection = await connect(fakeProject('no-session'));
	const error = await rejection(connection.newSession('normal'));
	await connection.close();
	t.is(error.message, 'Nanocoder could not start a session');
});

async function turn(
	mode: string | undefined,
	answer: string | undefined,
	prompt = 'Run it.',
) {
	const asked: string[] = [];
	const updates: string[] = [];
	const connection = await connect(fakeProject(mode), {
		onUpdate: update => updates.push(update.sessionUpdate),
		onPermission: answer
			? async request => {
					asked.push(request.toolCall.title ?? '');
					return {outcome: {outcome: 'selected', optionId: answer}};
				}
			: undefined,
	});
	const session = await connection.newSession('normal');
	const result = await connection.prompt(session.id, prompt).then(
		value => value,
		(error: unknown) => error,
	);
	await connection.close();
	return {
		asked,
		updates,
		result,
		events: fakeEvents(connection.stderr.lines()),
	};
}

test('sends the prompt and returns how the turn ended', async t => {
	const {asked, updates, result, events} = await turn(
		undefined,
		'allow',
		'Hi there',
	);
	t.deepEqual(result, {stopReason: 'end_turn'});
	t.deepEqual(asked, ['execute_bash: echo hi']);
	t.deepEqual(updates, [
		'current_mode_update',
		'agent_message_chunk',
		'tool_call',
		'tool_call_update',
		'agent_message_chunk',
	]);
	const prompt = events.find(event => event.method === 'session/prompt');
	t.deepEqual(prompt?.params, {
		sessionId: 'fake-session',
		prompt: [{type: 'text', text: 'Hi there'}],
	});
});

test('passes the answer on exactly as chosen', async t => {
	const allow = await turn(undefined, 'allow');
	const deny = await turn(undefined, 'deny');
	t.deepEqual(allow.events.find(e => e.answer)?.answer, {
		outcome: 'selected',
		optionId: 'allow',
	});
	t.deepEqual(deny.events.find(e => e.answer)?.answer, {
		outcome: 'selected',
		optionId: 'deny',
	});
});

test('answers as cancelled when nothing is there to ask', async t => {
	const {result, events} = await turn(undefined, undefined);
	t.deepEqual(result, {stopReason: 'cancelled'});
	t.deepEqual(events.find(e => e.answer)?.answer, {outcome: 'cancelled'});
});

test('reports a Nanocoder that stops during the turn', async t => {
	const {result} = await turn('die-in-turn', 'allow');
	t.true(result instanceof NanocoderFailure);
	t.is((result as Error).message, 'Nanocoder stopped during the turn');
});

test('marks a prompt refused when the ACP write queue closes before sending it', async t => {
	const connection = await connect(fakeProject());
	t.teardown(() => connection.close());
	const session = await connection.newSession('normal');
	// Fail the preceding frame's serialisation before the SDK can drain the queue.
	const metadata: Record<string, unknown> = {};
	metadata.circular = metadata;
	const badWrite = rejection(
		connection.prompt(session.id, 'invalid', [
			{type: 'text', text: 'invalid attachment', _meta: metadata},
		]),
	);
	const queued = rejection(connection.prompt(session.id, 'queued prompt'));
	const errors = await Promise.all([badWrite, queued]);
	t.true(errors.every(isPreDispatchFailure));
	await connection.close();
	t.false(
		fakeEvents(connection.stderr.lines()).some(
			event => event.method === 'session/prompt',
		),
	);
});

test('quitting mid-turn cancels the turn instead of waiting out the grace period', async t => {
	const connection = await connect(fakeProject('wait-for-cancel'), {
		shutdownGraceMs: 60_000,
	});
	const session = await connection.newSession('normal');
	const result = connection.prompt(session.id, 'Run it.');
	await waitForFakeMethod(connection, 'session/prompt');
	await connection.close();
	t.deepEqual(await result, {stopReason: 'cancelled'});
	const methods = fakeEvents(connection.stderr.lines()).map(
		event => event.method,
	);
	t.true(methods.includes('session/cancel'));
});

test('quitting after Nanocoder has exited sends it nothing and returns at once', async t => {
	const connection = await connect(fakeProject('die-in-turn'), {
		shutdownGraceMs: 60_000,
	});
	const session = await connection.newSession('normal');
	await t.throwsAsync(connection.prompt(session.id, 'Run it.'));
	await connection.exited;
	await connection.close();
	t.pass();
});

test('tells an error Nanocoder reports apart from Nanocoder stopping', async t => {
	const root = fakeProject('prompt-error');
	const connection = await connect(root, {homeDir: path.dirname(root)});
	const session = await connection.newSession('normal');
	const error = await rejection(connection.prompt(session.id, 'Hi'));
	const stillRunning = await Promise.race([
		connection.exited.then(() => false),
		new Promise<boolean>(resolve => setTimeout(resolve, 200, true)),
	]);
	await connection.close();
	t.true(stillRunning);
	t.is(
		error.message,
		`Nanocoder could not finish the turn: Provider failed for ~${path.sep}${path.basename(root)}`,
	);
});

test('CHAT-08 resume collects only the exact saved session, without forwarding foreign replay as live', async t => {
	const live: string[] = [];
	const connection = await connect(fakeProject('replay-foreign'), {
		onUpdate: update => live.push(update.sessionUpdate),
	});
	t.teardown(() => connection.close());
	const {history} = await connection.resumeSession('fake-session', 'normal');
	t.deepEqual(
		history.filter(event => event.type === 'user').map(event => event.text),
		['Earlier question'],
	);
	// Foreign replay is never live. The only live update is the confirmation of the mode just set (nanocoder#1912).
	t.deepEqual(live, ['current_mode_update']);
});

for (const limit of ['count', 'bytes', 'utf8']) {
	test(`CHAT-08 resume ${limit} overflow refuses the whole prefix and never marks the session ready`, async t => {
		const connection = await connect(fakeProject(`replay-${limit}-overflow`));
		t.teardown(() => connection.close());
		const error = await connection.resumeSession('fake-session', 'normal').then(
			() => undefined,
			(error: unknown) => error,
		);
		t.true(error instanceof NanocoderFailure);
		if (!(error instanceof NanocoderFailure)) return;
		t.is(error.code, 'AGENT_UNAVAILABLE');
		t.is(error.message, 'Nanocoder replay exceeded the safe history limit');
		t.is(connection.getSessionOffers('fake-session'), undefined);
		t.false(
			fakeEvents(connection.stderr.lines()).some(
				event => event.method === 'session/set_mode',
			),
		);
	});
}

for (const limit of ['count', 'bytes']) {
	test(`CHAT-08 resume accepts the exact ${limit} limit without truncating the complete prefix`, async t => {
		const connection = await connect(fakeProject(`replay-${limit}-limit`));
		t.teardown(() => connection.close());
		const resumed = await connection.resumeSession('fake-session', 'normal');
		if (limit === 'count') t.is(resumed.history.length, 100_000);
		else {
			t.is(resumed.history.length, 1);
			t.is(resumed.history[0].type, 'text');
		}
		t.is(resumed.session.mode, 'normal');
		t.truthy(connection.getSessionOffers('fake-session'));
	});
}

test('CHAT-08 one in-flight replay cannot be overwritten by a second collector and close retires both requests', async t => {
	const connection = await connect(fakeProject('slow-resume'));
	const first = connection
		.resumeSession('fake-session', 'normal')
		.catch(() => undefined);
	const duplicate = connection.resumeSession('foreign-session', 'normal');
	const error = rejection(duplicate);
	await connection.close();
	await first;
	t.is((await error).message, 'A session replay is already active');
	t.is(connection.getSessionOffers('fake-session'), undefined);
	const closed = await rejection(
		connection.resumeSession('fake-session', 'normal'),
	);
	t.is(closed.message, 'Nanocoder could not resume the session');
});

test('resumes a session, rebuilds it from the replay and sets its mode', async t => {
	const root = fakeProject();
	const live: string[] = [];
	const connection = await connect(root, {
		onUpdate: update => live.push(update.sessionUpdate),
	});
	const {session, history} = await connection.resumeSession(
		'fake-session',
		'normal',
	);
	await connection.close();

	t.deepEqual(session, {id: 'fake-session', mode: 'normal'});
	t.deepEqual(history, [
		{type: 'user', text: 'Earlier question'},
		{type: 'text', text: 'Earlier answer'},
		{
			type: 'tool',
			id: 'old_call',
			title: 'execute_bash: echo old',
			status: 'completed',
		},
	]);
	// Replayed updates are history, not new activity (ACP-07). The mode confirmation (nanocoder#1912) is the only live update.
	t.deepEqual(live, ['current_mode_update']);
	const requests = fakeEvents(connection.stderr.lines()).filter(e => e.method);
	t.deepEqual(
		requests.map(e => e.method),
		['initialize', 'session/resume', 'session/set_mode', 'session/close'],
	);
	t.like(requests[1].params, {sessionId: 'fake-session', cwd: root});
	t.deepEqual(requests[2].params, {
		sessionId: 'fake-session',
		modeId: 'normal',
	});
});

test('shows later updates as live again once the replay is over', async t => {
	const live: string[] = [];
	const connection = await connect(fakeProject(), {
		onUpdate: update => live.push(update.sessionUpdate),
		onPermission: async () => ({
			outcome: {outcome: 'selected', optionId: 'allow'},
		}),
	});
	await connection.resumeSession('fake-session', 'normal');
	await connection.prompt('fake-session', 'Next question');
	await connection.close();
	t.deepEqual(live, [
		'current_mode_update',
		'agent_message_chunk',
		'tool_call',
		'tool_call_update',
		'agent_message_chunk',
	]);
});

test('explains a session Nanocoder no longer has', async t => {
	const connection = await connect(fakeProject());
	const error = await rejection(connection.resumeSession('gone', 'normal'));
	await connection.close();
	t.is(error.code, 'NOT_FOUND');
	t.is(
		error.message,
		"Nanocoder no longer has this session. It was deleted, or removed by Nanocoder's retention settings.",
	);
	const methods = fakeEvents(connection.stderr.lines()).map(e => e.method);
	t.false(methods.includes('session/set_mode'));
});

test('does not call a failed resume a missing session', async t => {
	const connection = await connect(fakeProject('resume-fails'));
	const error = await rejection(
		connection.resumeSession('fake-session', 'normal'),
	);
	await connection.close();
	t.is(error.code, 'AGENT_UNAVAILABLE');
	t.is(error.message, 'Nanocoder could not resume the session');
});

test('does not try to resume when Nanocoder does not advertise it', async t => {
	const connection = await connect(fakeProject('no-resume'));
	const error = await rejection(
		connection.resumeSession('fake-session', 'normal'),
	);
	await connection.close();
	t.is(error.code, 'UNSUPPORTED');
	const methods = fakeEvents(connection.stderr.lines()).map(e => e.method);
	t.false(methods.includes('session/resume'));
});

test('never sends a mode a resumed session does not offer, and closes it', async t => {
	const connection = await connect(fakeProject('no-normal'));
	const error = await rejection(
		connection.resumeSession('fake-session', 'normal'),
	);
	await connection.close();
	t.is(error.message, 'Nanocoder does not offer the normal mode');
	const methods = fakeEvents(connection.stderr.lines()).map(e => e.method);
	t.false(methods.includes('session/set_mode'));
	t.true(methods.includes('session/close'));
});

test('closes a resumed session whose mode cannot be set', async t => {
	const connection = await connect(fakeProject('mode-fails'));
	const error = await rejection(
		connection.resumeSession('fake-session', 'normal'),
	);
	await connection.close();
	t.is(error.message, 'Nanocoder did not set the normal mode');
	t.true(
		fakeEvents(connection.stderr.lines()).some(
			e => e.method === 'session/close',
		),
	);
});

test('deletes a session only when Nanocoder advertises deleting', async t => {
	const connection = await connect(fakeProject());
	await connection.deleteSession('fake-session');
	await connection.close();
	t.true(
		fakeEvents(connection.stderr.lines()).some(
			e => e.method === 'session/delete',
		),
	);
});

test('does not try to delete when Nanocoder does not advertise it', async t => {
	const connection = await connect(fakeProject('no-delete'));
	const error = await rejection(connection.deleteSession('fake-session'));
	await connection.close();
	t.is(error.code, 'UNSUPPORTED');
	t.false(
		fakeEvents(connection.stderr.lines()).some(
			e => e.method === 'session/delete',
		),
	);
});

test('reports a delete Nanocoder refuses', async t => {
	const connection = await connect(fakeProject('delete-fails'));
	const error = await rejection(connection.deleteSession('fake-session'));
	await connection.close();
	t.is(error.message, 'Nanocoder could not delete the session');
});

test('does not call Nanocoder stopping during a resume a missing session', async t => {
	const connection = await connect(fakeProject('die-in-resume'));
	const error = await rejection(
		connection.resumeSession('fake-session', 'normal'),
	);
	await connection.close();
	t.is(error.code, 'AGENT_UNAVAILABLE');
	t.is(error.message, 'Nanocoder could not resume the session');
});

test('describes how Nanocoder stopped', t => {
	t.is(
		describeExit({code: null, signal: 'SIGKILL'}),
		'Nanocoder could not start (signal SIGKILL)',
	);
	t.is(
		describeExit({code: 2, signal: null}),
		'Nanocoder could not start (exit code 2)',
	);
	t.is(describeExit({code: null, signal: null}), 'Nanocoder could not start');
});

test("picks Nanocoder's own line out of other stderr output", t => {
	t.is(
		nanocoderMessage([
			'(node:1) Warning: something',
			'[nanocoder] first',
			'[nanocoder] second',
			'    at main (cli.js:1:1)',
		]),
		'second',
	);
	t.is(nanocoderMessage(['plain output']), undefined);
});

test('blocks a prompt while session/set_mode is still waiting', async t => {
	let modeWaiting!: () => void;
	const waiting = new Promise<void>(resolve => {
		modeWaiting = resolve;
	});
	const connection = await connect(fakeProject('slow-mode'), {
		onUpdate: () => modeWaiting(),
	});
	const opening = connection.newSession('normal').catch(() => undefined);
	await waiting;
	await t.throwsAsync(connection.prompt('fake-session', 'Must not run'), {
		message: /until its mode is set/,
	});
	await connection.close();
	await opening;
	t.false(
		fakeEvents(connection.stderr.lines()).some(
			e => e.method === 'session/prompt',
		),
	);
});

test('never restores yolo on resume', async t => {
	const connection = await connect(fakeProject());
	const {session} = await connection.resumeSession('fake-session', 'yolo');
	await connection.close();
	t.is(session.mode, 'normal');
	t.like(
		fakeEvents(connection.stderr.lines()).find(
			e => e.method === 'session/set_mode',
		)?.params,
		{modeId: 'normal'},
	);
});

test('probes extensions with no session ID or title and tries prefixed then bare names', async t => {
	for (const mode of ['extensions', 'prefixed-extensions']) {
		const connection = await connect(fakeProject(mode));
		t.deepEqual(await connection.probeExtensions(), {
			rename: true,
			timeline: true,
			pin: true,
			read: true,
		});
		await connection.close();
		const probes = fakeEvents(connection.stderr.lines()).filter(
			e => e.method !== 'initialize' && e.method,
		);
		t.true(probes.every(p => JSON.stringify(p.params) === '{}'));
		t.true(probes.some(p => p.method === '_renameSession'));
		t.is(
			probes.some(p => p.method === 'renameSession'),
			mode === 'extensions',
		);
		t.false(
			probes.some(
				p => p.method === 'timeline/revert' || p.method === 'retryTurn',
			),
		);
	}
});

test('CHAT-12 rename uses only the probed method and refuses bad titles and replies', async t => {
	const unprobed = await connect(fakeProject('extensions'));
	await t.throwsAsync(unprobed.renameSession('fake-session', 'Title'), {
		code: 'UNSUPPORTED',
		message: 'Session rename is unavailable',
	});
	await unprobed.close();
	const connection = await connect(fakeProject('extensions'));
	await connection.probeExtensions();
	t.is(
		await connection.renameSession('fake-session', '  Release notes  '),
		'Release notes (saved)',
	);
	await t.throwsAsync(connection.renameSession('fake-session', '   '), {
		code: 'UNSUPPORTED',
		message: 'Choose a non-empty, bounded title',
	});
	await t.throwsAsync(connection.renameSession('gone-session', 'Title'), {
		code: 'NOT_FOUND',
	});
	for (const title of ['malformed reply', 'empty reply', 'internal failure'])
		await t.throwsAsync(connection.renameSession('fake-session', title), {
			code: 'AGENT_UNAVAILABLE',
			message: 'Nanocoder could not rename the session',
		});
	await connection.close();
	t.like(
		fakeEvents(connection.stderr.lines()).find(
			e =>
				e.method === 'renameSession' &&
				(e.params as {sessionId?: string} | undefined)?.sessionId,
		)?.params,
		{sessionId: 'fake-session', title: 'Release notes'},
	);
});

test('GIT-09 snapshot reads use only the probed methods and refuse unknown answers', async t => {
	const unprobed = await connect(fakeProject('extensions'));
	await t.throwsAsync(unprobed.listTimeline('fake-session'), {
		code: 'UNSUPPORTED',
	});
	await t.throwsAsync(
		unprobed.readTimeline('fake-session', 'c1', 'notes.txt'),
		{code: 'UNSUPPORTED'},
	);
	await unprobed.close();
	for (const mode of ['extensions', 'prefixed-extensions']) {
		const connection = await connect(fakeProject(mode));
		await connection.probeExtensions();
		t.is((await connection.listTimeline('fake-session'))[0].id, 'c1');
		t.deepEqual(
			await connection.readTimeline('fake-session', 'c1', 'notes.txt'),
			{kind: 'text', content: 'user edit\nuser line\n'},
		);
		t.deepEqual(
			await connection.readTimeline('fake-session', 'c1', 'fresh.txt'),
			{kind: 'created'},
		);
		t.like(await connection.readTimeline('fake-session', 'c1', 'photo.png'), {
			kind: 'unavailable',
		});
		await t.throwsAsync(
			connection.readTimeline('fake-session', 'c1', 'other.txt'),
			{code: 'AGENT_UNAVAILABLE'},
		);
		await t.throwsAsync(
			connection.readTimeline('gone-session', 'c1', 'notes.txt'),
			{code: 'NOT_FOUND'},
		);
		await connection.close();
		const reads = fakeEvents(connection.stderr.lines()).filter(e =>
			String(e.method).endsWith('timeline/read'),
		);
		t.true(reads.every(read => read.method === '_nanocoder/timeline/read'));
	}
});

test('unknown extension methods fail closed', async t => {
	const connection = await connect(fakeProject());
	t.deepEqual(await connection.probeExtensions(), {
		rename: false,
		timeline: false,
		pin: false,
		read: false,
	});
	await connection.close();
});

test('ambiguous, unexpectedly successful and silent probes never enable features', async t => {
	for (const mode of [
		'ambiguous-probes',
		'successful-probes',
		'silent-probes',
	]) {
		const connection = await connect(fakeProject(mode), {probeTimeoutMs: 20});
		t.deepEqual(await connection.probeExtensions(), {
			rename: false,
			timeline: false,
			pin: false,
			read: false,
		});
		await connection.close();
	}
});

test('CHAT-12 title notifications reach the owner only when they parse as bounded titles', async t => {
	const titles: unknown[] = [];
	const connection = await connect(fakeProject('title-notice'), {
		onTitleChanged: change => titles.push(change),
	});
	await connection.newSession('normal');
	await connection.close();
	t.deepEqual(titles, [{sessionId: 'fake-session', title: 'Fixture title'}]);
});

test('ACP-11 SEC-20 the agent reads a linked project file through the checked handler and is refused outside the project', async t => {
	const root = fakeProject('files');
	writeFileSync(path.join(root, 'notes.txt'), 'project notes\n');
	const outside = fakeProject();
	writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
	const said: string[] = [];
	const connection = await connect(root, {
		onUpdate: update => {
			if (
				update.sessionUpdate === 'agent_message_chunk' &&
				update.content.type === 'text'
			)
				said.push(update.content.text);
		},
	});
	const session = await connection.newSession('normal');
	await connection.prompt(session.id, 'read these', [
		{
			type: 'resource_link',
			uri: pathToFileURL(path.join(root, 'notes.txt')).href,
			name: 'notes.txt',
		},
		{
			type: 'resource_link',
			uri: pathToFileURL(path.join(outside, 'secret.txt')).href,
			name: 'secret.txt',
		},
		{type: 'text', text: 'a quoted review comment'},
	]);
	await connection.close();
	const text = said.join('');
	t.regex(text, /read notes\.txt: project notes/);
	t.regex(
		text,
		/read refused for secret\.txt: That path leaves the project folder/,
	);
	t.false(text.includes('top secret'));
	t.regex(text, /comment received: a quoted review comment/);
	const advertised = fakeEvents(connection.stderr.lines()).find(
		event => event.method === 'initialize',
	);
	t.deepEqual(
		(advertised?.params as {clientCapabilities: unknown}).clientCapabilities,
		{fs: {readTextFile: true, writeTextFile: false}, terminal: false},
	);
});

function mcpProject(mode?: string): string {
	const root = fakeProject(mode);
	writeFileSync(path.join(root, '.fake-mcp-http'), '');
	return root;
}

function fakeServers(options: {ready?: boolean} = {}) {
	let issued = 0;
	const live = new Set<string>();
	const released: string[] = [];
	const bound: Array<[string, string]> = [];
	const servers: SessionMcpServers = {
		ready: () => options.ready ?? true,
		lease: () => {
			if (options.ready === false) return undefined;
			const secret = `secret-${++issued}`;
			live.add(secret);
			return {
				server: {
					type: 'http',
					name: 'nanocoder-desktop-browser',
					url: 'http://127.0.0.1:1/mcp',
					headers: [{name: 'Authorization', value: `Bearer ${secret}`}],
				},
				bind: sessionId => {
					bound.push([secret, sessionId]);
				},
				release: () => {
					if (live.delete(secret)) released.push(secret);
				},
			};
		},
	};
	return {servers, live, released, bound, issued: () => issued};
}

const sentServers = (connection: NanocoderConnection, method: string) =>
	fakeEvents(connection.stderr.lines())
		.filter(event => event.method === method)
		.map(event => (event.params as {mcpServers?: unknown}).mcpServers);

test('ACP-22 passes a fresh browser server on session/new, keeps its secret out of diagnostics and revokes it when the session closes', async t => {
	const fake = fakeServers();
	const connection = await connect(mcpProject(), {mcpServers: fake.servers});
	t.true(connection.browserServer);
	await connection.newSession('normal');
	t.deepEqual([...fake.live], ['secret-1']);
	t.deepEqual(fake.bound, [['secret-1', 'fake-session']]);
	await connection.close();
	// The fake echoes each request to stderr; the ring redacts the secret and the address.
	t.deepEqual(sentServers(connection, 'session/new'), [
		[
			{
				type: 'http',
				name: 'nanocoder-desktop-browser',
				url: 'http://[redacted]/mcp',
				headers: [{name: 'Authorization', value: 'Bearer [redacted]'}],
			},
		],
	]);
	t.false(connection.stderr.lines().join('\n').includes('secret-1'));
	t.deepEqual(fake.released, ['secret-1']);
});

test('ACP-22 passes a fresh browser server on session/resume and revokes the one it replaces', async t => {
	const fake = fakeServers();
	const connection = await connect(mcpProject(), {mcpServers: fake.servers});
	t.teardown(() => connection.close());
	await connection.resumeSession('fake-session', 'normal');
	await connection.resumeSession('fake-session', 'normal');
	t.deepEqual(
		sentServers(connection, 'session/resume').map(servers =>
			(servers as Array<{name: unknown}>).map(server => server.name),
		),
		[['nanocoder-desktop-browser'], ['nanocoder-desktop-browser']],
	);
	t.is(fake.issued(), 2);
	t.deepEqual(fake.released, ['secret-1']);
	t.deepEqual([...fake.live], ['secret-2']);
});

test('ACP-22 passes no server, and issues no secret, when Nanocoder does not report HTTP MCP servers', async t => {
	const fake = fakeServers();
	const connection = await connect(fakeProject(), {mcpServers: fake.servers});
	await connection.newSession('normal');
	await connection.close();
	t.false(connection.browserServer);
	t.deepEqual(sentServers(connection, 'session/new'), [[]]);
	t.is(fake.issued(), 0);
});

test('ACP-22 passes no server to a Nanocoder older than 1.32.0, even when it reports HTTP', async t => {
	const fake = fakeServers();
	const connection = await connect(mcpProject('version-1.31'), {
		mcpServers: fake.servers,
	});
	await connection.newSession('normal');
	await connection.close();
	t.false(connection.browserServer);
	t.deepEqual(sentServers(connection, 'session/new'), [[]]);
	t.is(fake.issued(), 0);
});

test('ACP-22 passes no server while the desktop server is not running (BRW-17)', async t => {
	const fake = fakeServers({ready: false});
	const connection = await connect(mcpProject(), {mcpServers: fake.servers});
	await connection.newSession('normal');
	await connection.close();
	t.false(connection.browserServer);
	t.deepEqual(sentServers(connection, 'session/new'), [[]]);
});

test('ACP-22 revokes the secret when the session cannot start or its mode cannot be set', async t => {
	for (const mode of ['no-session', 'mode-fails']) {
		const fake = fakeServers();
		const connection = await connect(mcpProject(mode), {
			mcpServers: fake.servers,
		});
		await rejection(connection.newSession('normal'));
		t.deepEqual(fake.released, ['secret-1'], mode);
		t.deepEqual([...fake.live], [], mode);
		await connection.close();
	}
});

test('ACP-22 revokes the secret when a resume fails', async t => {
	const fake = fakeServers();
	const connection = await connect(mcpProject(), {mcpServers: fake.servers});
	t.teardown(() => connection.close());
	await rejection(connection.resumeSession('gone-session', 'normal'));
	t.is(fake.issued(), 1);
	t.deepEqual([...fake.live], []);
});

test('ACP-22 revokes the secret when the session is deleted', async t => {
	const fake = fakeServers();
	const connection = await connect(mcpProject(), {mcpServers: fake.servers});
	t.teardown(() => connection.close());
	const session = await connection.newSession('normal');
	await connection.deleteSession(session.id);
	t.deepEqual([...fake.live], []);
});

test('ACP-22 revokes every secret when Nanocoder exits on its own', async t => {
	const fake = fakeServers();
	const connection = await connect(mcpProject('multiple-sessions'), {
		mcpServers: fake.servers,
	});
	await connection.newSession('normal');
	await connection.newSession('normal');
	t.is(fake.live.size, 2);
	const child = fakeEvents(connection.stderr.lines()).find(e => e.started);
	process.kill(child?.pid as number);
	await connection.exited;
	t.deepEqual([...fake.live], []);
	await connection.close();
});

const sentMeta = (connection: NanocoderConnection, method: string) =>
	fakeEvents(connection.stderr.lines())
		.filter(event => event.method === method)
		.map(event => (event.params as {_meta?: unknown})._meta);

test("BRW-18 turns Nanocoder's own browser off on new and resumed sessions, read again for each session (DEC-48)", async t => {
	let tools: string[] = ['browser'];
	const connection = await connect(fakeProject(), {
		disabledTools: () => tools,
	});
	t.teardown(() => connection.close());
	await connection.newSession('normal');
	await connection.resumeSession('fake-session', 'normal');
	tools = [];
	await connection.newSession('normal');
	await connection.resumeSession('fake-session', 'normal');
	t.deepEqual(sentMeta(connection, 'session/new'), [
		{'nanocoder/disabledTools': ['browser']},
		undefined,
	]);
	t.deepEqual(sentMeta(connection, 'session/resume'), [
		{'nanocoder/disabledTools': ['browser']},
		undefined,
	]);
});

test('BRW-18 a session whose browser Nanocoder does not confirm off is refused and closed, before its mode is set (DEC-48)', async t => {
	t.timeout(10_000);
	const connection = await connect(fakeProject('no-disabled-echo'), {
		disabledTools: () => ['browser'],
	});
	t.teardown(() => connection.close());
	for (const start of [
		() => connection.newSession('normal'),
		() => connection.resumeSession('fake-session', 'normal'),
	]) {
		const error = await rejection(start());
		t.is(error.code, 'UNSUPPORTED');
		t.is(
			error.message,
			"Nanocoder did not confirm that its own browser tool is off for this session. Update Nanocoder, or allow Nanocoder's browser in the browser tab.",
		);
	}
	await waitForFakeMethod(connection, 'session/close', 2);
	const methods = fakeEvents(connection.stderr.lines()).map(e => e.method);
	t.false(methods.includes('session/set_mode'));
	t.is(methods.filter(method => method === 'session/close').length, 2);
	await rejection(connection.prompt('fake-session', 'hello'));
});

test("BRW-18 with Nanocoder's browser allowed, a Nanocoder that echoes nothing still opens sessions", async t => {
	const connection = await connect(fakeProject('no-disabled-echo'), {
		disabledTools: () => [],
	});
	t.teardown(() => connection.close());
	t.deepEqual(await connection.newSession('normal'), {
		id: 'fake-session',
		mode: 'normal',
	});
});

test('BRW-16 the live mode of a session is what Nanocoder last confirmed, and unknown sessions have none', async t => {
	const connection = await connect(fakeProject());
	t.teardown(() => connection.close());
	const session = await connection.newSession('normal');
	t.is(connection.sessionMode?.(session.id), 'normal');
	await connection.setMode(session.id, 'plan');
	await waitForFakeMethod(connection, 'session/set_mode');
	await new Promise(resolve => setImmediate(resolve));
	t.is(connection.sessionMode?.(session.id), 'plan');
	t.is(connection.sessionMode?.('other'), undefined);
});

test('BRW-18 a Nanocoder before 1.32.0 is sent no switch and is not refused, and the connection says so (DEC-48)', async t => {
	const connection = await connect(fakeProject('version-1.31'), {
		disabledTools: () => ['browser'],
	});
	t.teardown(() => connection.close());
	t.false(connection.browserSwitch);
	await connection.newSession('normal');
	t.deepEqual(sentMeta(connection, 'session/new'), [undefined]);
	const current = await connect(fakeProject(), {
		disabledTools: () => ['browser'],
	});
	t.teardown(() => current.close());
	t.true(current.browserSwitch);
});

test('CHAT-23 pinning uses only the probed method, names the session and the state, and refuses a reply that disagrees', async t => {
	const unprobed = await connect(fakeProject('extensions'));
	await t.throwsAsync(unprobed.pinSession('fake-session', true), {
		code: 'UNSUPPORTED',
		message: 'Session pinning is unavailable',
	});
	await unprobed.close();
	const connection = await connect(fakeProject('extensions'));
	await connection.probeExtensions();
	await connection.pinSession('fake-session', true);
	await connection.pinSession('fake-session', false);
	await t.throwsAsync(connection.pinSession('gone-session', true), {
		code: 'NOT_FOUND',
	});
	await t.throwsAsync(connection.pinSession('wrong-reply', true), {
		code: 'AGENT_UNAVAILABLE',
		message: 'Nanocoder could not pin the session',
	});
	await connection.close();
	const sent = fakeEvents(connection.stderr.lines()).filter(
		e =>
			e.method === 'pinSession' &&
			(e.params as {sessionId?: string} | undefined)?.sessionId ===
				'fake-session',
	);
	t.deepEqual(
		sent.map(e => e.params),
		[
			{sessionId: 'fake-session', pinned: true},
			{sessionId: 'fake-session', pinned: false},
		],
	);
});

test('DEC-51 lists models before a session exists, without opening one', async t => {
	const root = fakeProject('start-models');
	const connection = await connect(root);
	t.teardown(() => connection.close());
	t.true(connection.agent.capabilities.startModels);
	t.deepEqual(await connection.listModels?.(), {
		providers: ['alpha', 'beta'],
		provider: 'alpha',
		model: 'a-1',
		models: ['a-1', 'a-2'],
	});
	t.deepEqual(await connection.listModels?.('beta'), {
		providers: ['alpha', 'beta'],
		provider: 'beta',
		model: 'b-1',
		models: ['b-1', 'b-2'],
	});
	const requests = fakeEvents(connection.stderr.lines()).filter(
		event => event.method,
	);
	t.deepEqual(
		requests.map(event => event.method),
		['initialize', '_nanocoder/models/list', '_nanocoder/models/list'],
	);
	t.deepEqual(requests[1].params, {cwd: root});
	t.deepEqual(requests[2].params, {cwd: root, provider: 'beta'});
});

test('DEC-51 refuses to list models when Nanocoder did not advertise the method', async t => {
	const connection = await connect(fakeProject());
	t.teardown(() => connection.close());
	const error = await rejection(connection.listModels?.() ?? Promise.resolve());
	t.is(error.code, 'UNSUPPORTED');
	t.false(
		fakeEvents(connection.stderr.lines()).some(
			event => event.method === '_nanocoder/models/list',
		),
	);
});

test('DEC-51 reports a failed model list as unavailable, not as an empty one', async t => {
	const connection = await connect(fakeProject('start-models'));
	t.teardown(() => connection.close());
	const error = await rejection(
		connection.listModels?.('broken') ?? Promise.resolve(),
	);
	t.is(error.code, 'AGENT_UNAVAILABLE');
});

test('DEC-51 sends the chosen provider and model with session/new and only those', async t => {
	const connection = await connect(fakeProject('start-models'));
	t.teardown(() => connection.close());
	await connection.newSession('normal', {provider: 'beta', model: 'b-2'});
	await connection.newSession('normal', {model: 'a-2'});
	await connection.newSession('normal', {});
	await connection.newSession('normal');
	const created = fakeEvents(connection.stderr.lines()).filter(
		event => event.method === 'session/new',
	);
	t.like(created[0].params, {
		_meta: {'nanocoder/startWith': {provider: 'beta', model: 'b-2'}},
	});
	t.like(created[1].params, {
		_meta: {'nanocoder/startWith': {model: 'a-2'}},
	});
	t.is((created[2].params as {_meta?: unknown})._meta, undefined);
	t.is((created[3].params as {_meta?: unknown})._meta, undefined);
});

test('CHAT-10 a locked route refuses a missing provider or model confirmation', async t => {
	const connection = await connect(fakeProject('start-models'));
	t.teardown(() => connection.close());
	const error = await rejection(
		connection.newSession('normal', {
			provider: 'beta',
			model: 'b-2',
			requireConfirmation: true,
		}),
	);
	t.is(error.code, 'UNSUPPORTED');
});

test('CHAT-10 a confirmed provider and model can start a routed thread', async t => {
	const connection = await connect(fakeProject('start-models'), {
		runtime: {
			nodePath: process.execPath,
			cliPath: path.join(
				import.meta.dirname,
				'fixtures/fake-control-nanocoder.mjs',
			),
		},
	});
	t.teardown(() => connection.close());
	const session = await connection.newSession('normal', {
		provider: 'b',
		model: 'b-two',
		requireConfirmation: true,
	});
	t.deepEqual(
		connection
			.getSessionOffers?.(session.id)
			?.configOptions?.slice(0, 2)
			.map(o => o.currentValue),
		['b', 'b-two'],
	);
});
