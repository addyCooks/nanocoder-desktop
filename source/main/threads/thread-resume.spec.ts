import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import test from 'ava';
import {IpcFailure} from '@/main/ipc/handle-request';
import {
	type NanocoderConnection,
	NanocoderFailure,
} from '@/main/nanocoder/acp-client';
import {agentRunRepository} from '@/main/store/agent-runs';
import {threadHistoryFixture} from '@/main/store/fixtures/thread-history';
import type {ProjectOperationLease} from '@/main/threads/project-operations';
import {createResumeCoordinator} from '@/main/threads/thread-resume';
import {createTurnRecorder} from '@/main/threads/thread-turn-recorder';
import type {
	ProjectEvent,
	ProjectInfo,
	ThreadInfo,
	TurnEvent,
} from '@/shared/ipc';

const lease = () =>
	({signal: new AbortController().signal}) as unknown as ProjectOperationLease;
const history: TurnEvent[] = [{type: 'user', text: 'saved prompt'}];

function resumeFixture(t: Parameters<typeof threadHistoryFixture>[0]) {
	const f = threadHistoryFixture(t);
	// The restore check compares canonical paths, and a temp folder is not one where it sits
	// behind a link (macOS) or a short name (Windows).
	const root = realpathSync.native(f.root);
	const events: ProjectEvent[] = [];
	const operations = {
		assertCurrent: () => {},
		runOwnedStep: <T>(_lease: ProjectOperationLease, work: () => Promise<T>) =>
			work(),
	};
	const recorder = createTurnRecorder({
		store: {
			threadHistory: f.repository,
			agentRuns: agentRunRepository(f.database),
		},
		operations,
		onEvent: event => events.push(event),
	});
	t.teardown(() => recorder.dispose());
	const project = {
		id: f.scope.projectId,
		canonicalRoot: root,
		sessionCwd: root,
		displayName: 'fixture',
		trusted: true,
		defaultMode: 'normal',
		availability: 'available',
		createdAt: '',
		lastOpenedAt: '',
	} satisfies ProjectInfo;
	let stored: ThreadInfo = {
		id: f.scope.threadId,
		projectId: f.scope.projectId,
		nanocoderSessionId: f.scope.sessionId,
		title: 'fixture',
		archiveState: 'active',
		runState: 'view-only',
		lastActivityAt: '2026-10-30',
		sessionCwd: root,
		mode: 'normal',
		viewOnlyReason: null,
	};
	const calls: string[] = [];
	const connection = {
		agent: {root},
		resumeSession: async (id: string) => {
			calls.push(`resume ${id}`);
			if (control.resumeError) throw control.resumeError;
			return {session: {id, mode: 'auto-accept'}, history};
		},
	} as unknown as NanocoderConnection;
	const control = {
		resumeError: undefined as Error | undefined,
		detached: false,
	};
	const save = (thread: ThreadInfo) => {
		stored = structuredClone(thread);
		return stored;
	};
	const coordinator = createResumeCoordinator({
		store: {
			retention: {get: () => undefined, set: () => {}},
			threadHistory: f.repository,
		} as never,
		operations,
		supervisor: {getConnection: () => connection},
		recorder,
		getProject: () => project,
		getThread: () => structuredClone(stored),
		updateThread: (_expected, changes) => save({...stored, ...changes(stored)}),
		saveThread: save,
		validateProject: async () => project,
		handoff: async (_lease, thread, _connection, session, source) => {
			calls.push(`handoff ${session.id}`);
			coordinator.prepare(thread.id, session, source);
		},
		attachProject: id => {
			calls.push(`attach ${id}`);
		},
		isAttached: () => !control.detached,
		isDisposed: () => false,
		activeLease: () => undefined,
		runProjectOperation: (async (
			_id: string,
			_kind: string,
			work: (lease: ProjectOperationLease) => unknown,
		) => work(lease())) as never,
	});
	return {
		...f,
		root,
		coordinator,
		recorder,
		events,
		project,
		connection,
		control,
		calls,
		stored: () => stored,
		save,
	};
}

const markers = (f: ReturnType<typeof resumeFixture>) =>
	f.events.flatMap(event =>
		event.type === 'turn' && event.replay ? [event.replay.phase] : [],
	);

test('ACP-06 ACP-07 resuming a saved thread replays its history, hands the session over and marks it ready', async t => {
	const f = resumeFixture(t);
	await f.coordinator.resume(
		f.stored(),
		f.connection,
		f.project,
		new AbortController().signal,
		lease(),
		'normal',
	);
	t.deepEqual(markers(f), ['begin', 'complete']);
	t.is(f.stored().runState, 'ready');
	t.is(f.stored().mode, 'auto-accept');
	t.is(f.recorder.log(f.stored().id)?.events.length, 1);
	t.true(f.coordinator.isPrepared(f.stored(), f.connection));
	t.is(f.coordinator.preparedSession(f.stored().id)?.source, 'resume');
	t.false(f.coordinator.replaying(f.stored()));
	t.deepEqual(f.calls, [
		`resume ${f.scope.sessionId}`,
		`handoff ${f.scope.sessionId}`,
		`attach ${f.project.id}`,
	]);
});

test('ACP-19 a resume that fails marks the replay failed and drops what was prepared', async t => {
	const f = resumeFixture(t);
	f.coordinator.prepare(f.stored().id, {id: 'old', mode: 'normal'}, 'new');
	f.control.resumeError = new NanocoderFailure('NOT_FOUND', 'gone');
	await t.throwsAsync(
		f.coordinator.resume(
			f.stored(),
			f.connection,
			f.project,
			new AbortController().signal,
			lease(),
			'normal',
		),
		{message: 'gone'},
	);
	t.deepEqual(markers(f), ['begin', 'failed']);
	t.is(f.coordinator.replay(f.project.id)?.phase, 'failed');
	t.false(f.coordinator.isPrepared(f.stored(), f.connection));
	t.is(f.coordinator.preparedSession(f.stored().id), undefined);
});

test('ACP-06 a resumed session with another id is refused', async t => {
	const f = resumeFixture(t);
	f.connection.resumeSession = async () => ({
		session: {id: 'someone-else', mode: 'normal'},
		history,
	});
	await t.throwsAsync(
		f.coordinator.resume(
			f.stored(),
			f.connection,
			f.project,
			new AbortController().signal,
			lease(),
			'normal',
		),
		{code: 'DENIED'},
	);
	t.is(f.coordinator.replay(f.project.id)?.phase, 'failed');
	t.is(f.stored().runState, 'view-only');
});

test('ACP-06 a thread that changed session while resuming is refused', async t => {
	const f = resumeFixture(t);
	f.connection.resumeSession = async id => {
		f.save({...f.stored(), nanocoderSessionId: 'changed'});
		return {session: {id, mode: 'normal'}, history};
	};
	await t.throwsAsync(
		f.coordinator.resume(
			f.stored(),
			f.connection,
			f.project,
			new AbortController().signal,
			lease(),
			'normal',
		),
		{code: 'DENIED', message: 'The thread session changed'},
	);
	t.is(f.coordinator.replay(f.project.id)?.phase, 'failed');
});

test('ACP-06 an aborted resume stops before it hands the session over', async t => {
	const f = resumeFixture(t);
	const abort = new AbortController();
	f.connection.resumeSession = async id => {
		abort.abort(new IpcFailure('AGENT_UNAVAILABLE', 'stopped'));
		return {session: {id, mode: 'normal'}, history};
	};
	await t.throwsAsync(
		f.coordinator.resume(
			f.stored(),
			f.connection,
			f.project,
			abort.signal,
			lease(),
			'normal',
		),
		{message: 'stopped'},
	);
	t.false(f.calls.some(call => call.startsWith('handoff')));
	t.is(f.coordinator.replay(f.project.id)?.phase, 'failed');
});

test('ACP-07 a replay belongs to its thread and session until another thread is remembered', async t => {
	const f = resumeFixture(t);
	await f.coordinator.resume(
		f.stored(),
		f.connection,
		f.project,
		new AbortController().signal,
		lease(),
		'normal',
	);
	const replay = f.coordinator.replay(f.project.id);
	t.is(f.coordinator.replayOf(f.stored()), replay);
	t.is(
		f.coordinator.replayOf({...f.stored(), nanocoderSessionId: 'other'}),
		undefined,
	);
	t.is(f.coordinator.replayOf({...f.stored(), id: 'other'}), undefined);
	t.false(f.coordinator.replaying({...f.stored(), id: 'other'}));
	f.coordinator.remember({...f.stored(), id: 'other'}, f.connection);
	t.is(f.coordinator.replay(f.project.id), undefined);
});

test('CHAT-09 ACP-19 a missing session leaves the thread view-only with the retention reason', t => {
	const f = resumeFixture(t);
	const request = {projectId: f.project.id, threadId: f.stored().id};
	f.save({...f.stored(), runState: 'ready'});
	f.coordinator.markResumeFailure(
		request,
		new NanocoderFailure('NOT_FOUND', 'missing'),
	);
	t.is(f.stored().runState, 'view-only');
	t.regex(f.stored().viewOnlyReason ?? '', /no longer has this chat's history/);
	// A view-only thread keeps the reason it already has.
	const reason = f.stored().viewOnlyReason;
	f.coordinator.markResumeFailure(request, new Error('later'));
	t.is(f.stored().runState, 'view-only');
	t.is(f.stored().viewOnlyReason, reason);
});

test('CHAT-09 another resume failure marks the thread failed with its message', t => {
	const f = resumeFixture(t);
	const request = {projectId: f.project.id, threadId: f.stored().id};
	f.save({...f.stored(), runState: 'ready'});
	f.coordinator.markResumeFailure(request, new IpcFailure('BUSY', 'wait'));
	t.is(f.stored().runState, 'failed');
	t.is(f.stored().viewOnlyReason, 'wait');
	f.save({...f.stored(), runState: 'ready'});
	f.coordinator.markResumeFailure(request, new Error('boom'));
	t.is(f.stored().viewOnlyReason, 'Nanocoder could not resume this thread');
});

test('CHAT-08 a failed resume keeps an interruption for the next replay', t => {
	const f = resumeFixture(t);
	f.repository.apply(f.scope, f.patch);
	const request = {projectId: f.project.id, threadId: f.stored().id};
	f.save({...f.stored(), runState: 'interrupted'});
	f.coordinator.markResumeFailure(request, new Error('boom'));
	t.is(f.stored().runState, 'failed');
	f.recorder.commitReplay(f.stored(), history, lease(), randomUUID(), () =>
		t.fail(),
	);
	t.like(f.recorder.log(f.stored().id)?.events.at(-1), {
		type: 'notice',
		title: 'the previous turn was interrupted',
	});
});

test('ACP-06 prepared sessions are kept per thread and cleared when the thread is forgotten', async t => {
	const f = resumeFixture(t);
	const thread = f.stored();
	f.coordinator.remember(thread, f.connection);
	f.coordinator.prepare(thread.id, {id: 'session', mode: 'normal'}, 'new');
	f.coordinator.markPrompted(thread.id, f.connection);
	t.true(f.coordinator.wasPrompted(thread.id, f.connection));
	t.is(f.coordinator.acknowledgedSession(thread, f.connection)?.id, 'session');
	// Preparing a session again starts the first prompt over.
	f.coordinator.prepare(thread.id, {id: 'session', mode: 'normal'}, 'new');
	t.false(f.coordinator.wasPrompted(thread.id, f.connection));
	f.coordinator.forget({projectId: thread.projectId, threadId: thread.id});
	t.false(f.coordinator.isPrepared(thread, f.connection));
	t.is(f.coordinator.preparedSession(thread.id), undefined);
	t.false(f.coordinator.isResuming(thread));
});

test('CHAT-04 an unused session that was deleted leaves nothing prepared', t => {
	const f = resumeFixture(t);
	const thread = f.stored();
	f.coordinator.remember(thread, f.connection);
	f.coordinator.prepare(thread.id, {id: 'session', mode: 'normal'}, 'new');
	f.coordinator.discardSession(thread);
	t.false(f.coordinator.isPrepared(thread, f.connection));
	t.is(f.coordinator.preparedSession(thread.id), undefined);
});

test('CHAT-08 restoring does nothing for a project with no remembered thread or no attached workspace', async t => {
	const f = resumeFixture(t);
	await f.coordinator.restore(
		f.project,
		f.connection,
		new AbortController().signal,
	);
	t.deepEqual(f.calls, []);
	f.coordinator.remember(f.stored(), f.connection);
	f.calls.length = 0;
	f.control.detached = true;
	await f.coordinator.restore(
		f.project,
		f.connection,
		new AbortController().signal,
	);
	t.deepEqual(f.calls, []);
});

test('CHAT-08 restoring resumes the remembered thread once the process is back', async t => {
	const f = resumeFixture(t);
	f.save({...f.stored(), runState: 'ready'});
	f.coordinator.remember(f.stored(), f.connection);
	f.calls.length = 0;
	f.events.length = 0;
	t.is(f.coordinator.recovery(f.project.id), undefined);
	await f.coordinator.restore(
		f.project,
		f.connection,
		new AbortController().signal,
	);
	t.deepEqual(markers(f), ['begin', 'complete']);
	t.is(f.stored().runState, 'ready');
	t.true(f.calls.includes(`resume ${f.scope.sessionId}`));
	t.false(f.coordinator.isRestoring(f.project.id));
	t.is(f.coordinator.recovery(f.project.id), undefined);
	t.deepEqual(f.coordinator.restoringProjects(), []);
});

test('CHAT-09 a restore that cannot resume marks the thread and does not retry it', async t => {
	const f = resumeFixture(t);
	f.save({...f.stored(), runState: 'ready'});
	f.coordinator.remember(f.stored(), f.connection);
	f.control.resumeError = new NanocoderFailure('NOT_FOUND', 'gone');
	await f.coordinator.restore(
		f.project,
		f.connection,
		new AbortController().signal,
	);
	t.is(f.stored().runState, 'view-only');
	t.is(f.coordinator.replay(f.project.id)?.phase, 'failed');
	f.calls.length = 0;
	// Nothing is remembered any more, so the next restore has nothing to resume.
	await f.coordinator.restore(
		f.project,
		f.connection,
		new AbortController().signal,
	);
	t.deepEqual(f.calls, []);
});

test('CHAT-08 a restore that finds the project folder moved is refused and not marked as a failed resume', async t => {
	const f = resumeFixture(t);
	f.save({...f.stored(), runState: 'ready'});
	f.coordinator.remember(f.stored(), f.connection);
	f.save({...f.stored(), sessionCwd: `${f.root}-moved`});
	await t.throwsAsync(
		f.coordinator.restore(
			f.project,
			f.connection,
			new AbortController().signal,
		),
		{code: 'DENIED'},
	);
	t.is(f.stored().runState, 'ready');
	t.is(f.coordinator.replay(f.project.id), undefined);
});

test('CHAT-22 detaching stops the running resume and clears the replays but keeps what was prepared', async t => {
	const f = resumeFixture(t);
	await f.coordinator.resume(
		f.stored(),
		f.connection,
		f.project,
		new AbortController().signal,
		lease(),
		'normal',
	);
	f.coordinator.detaching();
	t.truthy(f.coordinator.replay(f.project.id));
	f.coordinator.detached();
	t.is(f.coordinator.replay(f.project.id), undefined);
	t.true(f.coordinator.isPrepared(f.stored(), f.connection));
	f.coordinator.dispose();
	t.is(f.coordinator.replay(f.project.id), undefined);
});
