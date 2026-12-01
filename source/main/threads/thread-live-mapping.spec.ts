import {randomUUID} from 'node:crypto';
import test, {type ExecutionContext} from 'ava';
import {agentRunRepository} from '@/main/store/agent-runs';
import {threadHistoryFixture} from '@/main/store/fixtures/thread-history';
import {transaction} from '@/main/store/migrations';
import {mapThreadReplay} from '@/main/threads/thread-history-mapping';
import {createThreadHistoryObserver} from '@/main/threads/thread-history-observer';
import {mapThreadLive} from '@/main/threads/thread-live-mapping';
import type {TurnEvent} from '@/shared/ipc';

const LEDGER_LIMIT = 10000;

function fullLedger(t: ExecutionContext, full: 'turns' | 'executions') {
	const f = threadHistoryFixture(t);
	f.repository.apply(f.scope, f.patch);
	const [turn] = f.patch.turns;
	transaction(f.database, () => {
		const insertTurn = f.database.prepare(
			`INSERT INTO thread_turn_identity (id,thread_id,session_id,ordinal,outcome)
			VALUES (?,?,?,?,'completed')`,
		);
		const insertExecution = f.database.prepare(
			`INSERT INTO thread_execution_identity (id,thread_id,session_id,turn_id,tool_call_id,ordinal,outcome)
			VALUES (?,?,?,?,?,?,'completed')`,
		);
		for (let index = 1; index < LEDGER_LIMIT; index++)
			if (full === 'turns')
				insertTurn.run(
					randomUUID(),
					f.scope.threadId,
					f.scope.sessionId,
					index,
				);
			else
				insertExecution.run(
					randomUUID(),
					f.scope.threadId,
					f.scope.sessionId,
					turn.id,
					`earlier-${index}`,
					index,
				);
	});
	const observer = createThreadHistoryObserver({
		scope: f.scope,
		history: f.repository,
		runs: agentRunRepository(f.database),
	});
	t.teardown(() => observer.dispose());
	return {...f, observer};
}

const liveTurn = (
	f: ReturnType<typeof fullLedger>,
	turnId: string,
	events: TurnEvent[],
	sequence: number,
	outcome?: 'completed',
) => {
	const history = f.repository.read(f.scope);
	return mapThreadLive({
		scope: f.scope,
		history,
		turnId,
		complete: history?.complete ?? true,
		firstSequence: sequence,
		highWaterMark: sequence + events.length,
		events,
		outcome,
	});
};

for (const full of ['executions', 'turns'] as const) {
	test(`CHAT-08 SUB-05 a thread whose ledger holds ${LEDGER_LIMIT} ${full} keeps taking turns and resumes`, t => {
		const f = fullLedger(t, full);
		const before = f.repository.read(f.scope);
		t.is(before?.complete, true);
		const turnId = randomUUID();
		const first = liveTurn(
			f,
			turnId,
			[
				{type: 'user', text: 'one more'},
				{type: 'tool', id: 'past-the-cap', status: 'in_progress'},
			],
			20,
		);
		t.notThrows(() =>
			f.observer.commitLive(first.patch, first.observations, first.terminal),
		);
		const last = liveTurn(
			f,
			turnId,
			[{type: 'tool', id: 'past-the-cap', status: 'completed'}],
			30,
			'completed',
		);
		t.notThrows(() =>
			f.observer.commitLive(last.patch, last.observations, last.terminal),
		);
		const after = f.repository.read(f.scope);
		t.is(after?.complete, false, 'a full ledger can no longer prove replay');
		t.is(after?.executions.length, before?.executions.length);
		t.is(
			after?.turns.length,
			full === 'turns' ? LEDGER_LIMIT : (before?.turns.length ?? 0) + 1,
		);
		t.false(after?.executions.some(row => row.toolCallId === 'past-the-cap'));
		const replay = mapThreadReplay({
			scope: f.scope,
			history: after,
			generation: (after?.generation ?? 0) + 1,
			firstSequence: 40,
			epoch: randomUUID(),
			events: [
				{type: 'user', text: 'replayed'},
				{type: 'tool', id: 'past-the-cap', status: 'completed'},
			],
		});
		t.false(replay.patch.complete);
		t.notThrows(() =>
			f.observer.commitReplay(replay.patch, replay.observations),
		);
	});
}

test('CHAT-08 SUB-05 a replay with more tool calls or turns than the ledger holds is shown without durable joins', t => {
	const scope = {
		projectId: randomUUID(),
		threadId: randomUUID(),
		sessionId: 'long-session',
	};
	const manyTools: TurnEvent[] = [
		{type: 'user', text: 'long'},
		...Array.from(
			{length: LEDGER_LIMIT + 1},
			(_, index): TurnEvent => ({
				type: 'tool',
				id: `tool-${index}`,
				status: 'completed',
			}),
		),
	];
	const manyTurns: TurnEvent[] = Array.from(
		{length: LEDGER_LIMIT + 1},
		(_, index): TurnEvent => ({type: 'user', text: `turn ${index}`}),
	);
	for (const events of [manyTools, manyTurns]) {
		const mapped = mapThreadReplay({
			scope,
			generation: 1,
			firstSequence: 0,
			epoch: randomUUID(),
			events,
		});
		t.false(mapped.patch.complete);
		t.deepEqual(mapped.patch.turns, []);
		t.deepEqual(mapped.patch.executions, []);
		t.is(mapped.events.length, events.length);
	}
});
