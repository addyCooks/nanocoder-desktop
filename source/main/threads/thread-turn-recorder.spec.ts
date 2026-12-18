import {randomUUID} from 'node:crypto';
import test from 'ava';
import {IpcFailure} from '@/main/ipc/handle-request';
import {agentRunRepository} from '@/main/store/agent-runs';
import {threadHistoryFixture} from '@/main/store/fixtures/thread-history';
import type {ProjectOperationLease} from '@/main/threads/project-operations';
import {createTurnRecorder} from '@/main/threads/thread-turn-recorder';
import type {ProjectEvent, ThreadInfo, TurnEvent} from '@/shared/ipc';

const lease = () => ({}) as unknown as ProjectOperationLease;

function recorderFixture(t: Parameters<typeof threadHistoryFixture>[0]) {
	const f = threadHistoryFixture(t);
	const events: ProjectEvent[] = [];
	// `failAt` makes the nth ownership check fail, as a lease that went stale would.
	const control = {calls: 0, failAt: 0};
	const recorder = createTurnRecorder({
		store: {
			threadHistory: f.repository,
			agentRuns: agentRunRepository(f.database),
		},
		operations: {
			assertCurrent: () => {
				if (++control.calls === control.failAt)
					throw new IpcFailure('DENIED', 'The operation changed');
			},
		},
		onEvent: event => events.push(event),
	});
	t.teardown(() => recorder.dispose());
	const thread = {
		id: f.scope.threadId,
		projectId: f.scope.projectId,
		nanocoderSessionId: f.scope.sessionId,
		title: 'fixture',
		archiveState: 'active',
		runState: 'ready',
		lastActivityAt: '2026-10-30',
		sessionCwd: f.root,
		mode: 'normal',
		viewOnlyReason: null,
	} satisfies ThreadInfo;
	return {...f, recorder, events, control, thread};
}

const user = (text: string): TurnEvent => ({type: 'user', text});
const opened = (id: string) =>
	({type: 'permission', request: {id}}) as unknown as TurnEvent;
const closed = (id: string) => ({type: 'permission-closed', id}) as TurnEvent;

test('CHAT-05 events extend a thread log and are announced with their sequence', t => {
	const f = recorderFixture(t);
	t.is(f.recorder.log(f.thread.id), undefined);
	f.recorder.append(f.thread, [user('one')], undefined, false);
	f.recorder.append(f.thread, [user('two')], undefined, false);
	const log = f.recorder.log(f.thread.id);
	t.is(log?.events.length, 2);
	t.is(log?.sequence, 2);
	t.deepEqual(
		f.events.map(event => event.type === 'turn' && event.sequence),
		[1, 2],
	);
});

test('CHAT-05 a turn result closes the log entry and the next user message clears it', t => {
	const f = recorderFixture(t);
	f.recorder.append(f.thread, [user('one')], undefined, false);
	f.recorder.append(
		f.thread,
		[],
		{ok: true, value: {stopReason: 'end_turn'}},
		false,
	);
	t.deepEqual(f.recorder.log(f.thread.id)?.result, {
		ok: true,
		value: {stopReason: 'end_turn'},
	});
	f.recorder.append(f.thread, [user('two')], undefined, false);
	t.is(f.recorder.log(f.thread.id)?.result, undefined);
});

test('CHAT-06 open permission requests are tracked per thread until they close', t => {
	const f = recorderFixture(t);
	t.deepEqual(f.recorder.trackPermissions('a', [opened('p1')]), {
		changed: true,
		waiting: true,
	});
	// A request that is already open changes nothing.
	t.deepEqual(f.recorder.trackPermissions('a', [opened('p1')]), {
		changed: false,
		waiting: true,
	});
	t.deepEqual(f.recorder.trackPermissions('b', [closed('p1')]), {
		changed: false,
		waiting: false,
	});
	t.deepEqual(f.recorder.trackPermissions('a', [opened('p2')]), {
		changed: true,
		waiting: true,
	});
	t.deepEqual(f.recorder.trackPermissions('a', [closed('p1')]), {
		changed: true,
		waiting: true,
	});
	t.deepEqual(f.recorder.trackPermissions('a', [closed('p2')]), {
		changed: true,
		waiting: false,
	});
	// Nothing is left, so a new request starts from an empty set.
	t.deepEqual(f.recorder.trackPermissions('a', [closed('p2')]), {
		changed: false,
		waiting: false,
	});
});

test('CHAT-05 a live turn is recorded for its lease and only that lease can end it', t => {
	const f = recorderFixture(t);
	const owner = lease();
	f.recorder.startTurn(f.thread, f.scope.sessionId, owner, true);
	const live = f.recorder.turn(f.thread.id);
	t.is(live?.lease, owner);
	t.true(live?.complete);
	t.false(live?.accepted);
	f.recorder.endTurn(f.thread.id, lease());
	t.is(f.recorder.turn(f.thread.id), live);
	f.recorder.endTurn(f.thread.id, owner);
	t.is(f.recorder.turn(f.thread.id), undefined);
});

test('CHAT-07 a cancelled result only counts for the lease that owns the turn', t => {
	const f = recorderFixture(t);
	f.recorder.startTurn(f.thread, f.scope.sessionId, lease(), true);
	t.throws(
		() =>
			f.recorder.append(
				f.thread,
				[],
				{ok: true, value: {stopReason: 'cancelled'}},
				true,
				lease(),
			),
		{code: 'DENIED'},
	);
});

test('CHAT-05 a live turn stores the history it records and keeps its observer', t => {
	const f = recorderFixture(t);
	const owner = lease();
	f.recorder.startTurn(f.thread, f.scope.sessionId, owner, true);
	f.recorder.append(f.thread, [user('hello')]);
	f.recorder.append(f.thread, [], {ok: true, value: {stopReason: 'end_turn'}});
	t.true(f.recorder.turn(f.thread.id)?.accepted);
	t.truthy(f.repository.read(f.scope));
	f.recorder.endTurn(f.thread.id, owner);
	// The log it built stays after the turn ends.
	t.is(f.recorder.log(f.thread.id)?.events.length, 1);
});

test('CHAT-14 forgetting a thread drops its log, live turn and open permissions only', t => {
	const f = recorderFixture(t);
	f.recorder.append(f.thread, [user('one')], undefined, false);
	f.recorder.startTurn(f.thread, f.scope.sessionId, lease(), true);
	f.recorder.trackPermissions(f.thread.id, [opened('p1')]);
	const other = {...f.thread, id: 'other'};
	f.recorder.append(other, [user('two')], undefined, false);
	f.recorder.trackPermissions('other', [opened('p2')]);
	f.recorder.forget(f.thread.id);
	t.is(f.recorder.log(f.thread.id), undefined);
	t.is(f.recorder.turn(f.thread.id), undefined);
	t.false(f.recorder.trackPermissions(f.thread.id, [closed('p1')]).changed);
	t.is(f.recorder.log('other')?.events.length, 1);
	t.true(f.recorder.trackPermissions('other', [closed('p2')]).changed);
});

test('CHAT-06 detaching drops open permission requests from every log and later drops live turns', t => {
	const f = recorderFixture(t);
	f.recorder.append(
		f.thread,
		[user('one'), opened('p1'), closed('p2')],
		undefined,
		false,
	);
	f.recorder.trackPermissions(f.thread.id, [opened('p1')]);
	f.recorder.startTurn(f.thread, f.scope.sessionId, lease(), true);
	f.recorder.detaching();
	t.deepEqual(
		f.recorder.log(f.thread.id)?.events.map(event => event.type),
		['user'],
	);
	t.false(f.recorder.trackPermissions(f.thread.id, [closed('p1')]).changed);
	// The turn keeps running until the detach has settled it.
	t.truthy(f.recorder.turn(f.thread.id));
	f.recorder.detached();
	t.is(f.recorder.turn(f.thread.id), undefined);
	t.is(f.recorder.log(f.thread.id)?.events.length, 1);
});

test('ACP-07 a replay starts from the stored sequence and replaces the log with the stored history', t => {
	const f = recorderFixture(t);
	const owner = lease();
	f.recorder.startLog(f.thread, f.scope.sessionId, owner);
	t.deepEqual(f.recorder.log(f.thread.id), {sequence: 0, events: []});
	let failed = 0;
	f.recorder.commitReplay(
		f.thread,
		[user('saved')],
		owner,
		randomUUID(),
		() => {
			failed++;
		},
	);
	t.is(failed, 0);
	t.is(f.recorder.log(f.thread.id)?.events.length, 1);
	t.truthy(f.repository.read(f.scope));
});

test('CHAT-08 an interruption survives reopening the saved chat without changing turn outcomes', t => {
	const f = recorderFixture(t);
	f.repository.apply(f.scope, f.patch);
	const replay = (thread: ThreadInfo) => {
		f.recorder.commitReplay(
			thread,
			[user('saved')],
			lease(),
			randomUUID(),
			() => t.fail(),
		);
		const log = f.recorder.log(thread.id);
		t.is(log?.result, undefined);
		return log?.events.filter(event => event.type === 'notice');
	};
	t.deepEqual(replay(f.thread), []);
	const saved = f.repository.read(f.scope);
	const notice = [
		{
			type: 'notice',
			severity: 'info',
			title: 'the previous turn was interrupted',
			description: 'send a new message to continue',
		},
	];
	t.deepEqual(replay({...f.thread, runState: 'interrupted'}), notice);
	t.deepEqual(replay(f.thread), notice);
	t.deepEqual(f.repository.read(f.scope)?.turns, saved?.turns);
	t.deepEqual(f.repository.read(f.scope)?.executions, saved?.executions);
	const owner = lease();
	f.recorder.startTurn(f.thread, f.scope.sessionId, owner, false);
	f.recorder.append(f.thread, [user('not sent')]);
	f.recorder.rollbackUnstartedTurn(f.thread.id, owner, 'not sent');
	f.recorder.endTurn(f.thread.id, owner);
	t.deepEqual(replay(f.thread), notice);
});

test('CHAT-08 a matching saved last turn can already have a known interruption', t => {
	const f = recorderFixture(t);
	f.repository.apply(f.scope, {
		...f.patch,
		turns: [{...f.patch.turns[0], outcome: 'interrupted'}],
		executions: [],
		agentRuns: [],
	});
	f.recorder.commitReplay(
		f.thread,
		[user('saved')],
		lease(),
		randomUUID(),
		() => t.fail(),
	);
	t.is(f.recorder.log(f.thread.id)?.events.at(-1)?.type, 'notice');
});

test('ACP-07 a replay that cannot finish reports it and leaves the log as it was', t => {
	const f = recorderFixture(t);
	const owner = lease();
	f.recorder.append(f.thread, [user('before')], undefined, false);
	let failed = 0;
	// The first check passes; the second runs once the history is mapped.
	f.control.failAt = 2;
	t.throws(
		() =>
			f.recorder.commitReplay(
				f.thread,
				[user('saved')],
				owner,
				randomUUID(),
				() => {
					failed++;
				},
			),
		{code: 'DENIED'},
	);
	t.is(failed, 1);
	t.is(f.recorder.log(f.thread.id)?.events.length, 1);
	t.throws(
		() =>
			f.recorder.commitReplay(
				{...f.thread, nanocoderSessionId: null},
				[],
				owner,
				randomUUID(),
				() => {
					failed++;
				},
			),
		{code: 'AGENT_UNAVAILABLE'},
	);
	// A thread with no session fails before the commit starts, so nothing is reported.
	t.is(failed, 1);
});
