import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {IpcFailure} from '@/main/ipc/handle-request';
import {promptTagMatches} from '@/main/store/prompt-authenticator';
import {
	THREAD_HISTORY_LIMIT,
	type ThreadHistory,
	type ThreadHistoryPatch,
	type ThreadHistoryScope,
	type TurnIdentity,
	threadHistoryPatchSchema,
	threadHistoryScopeSchema,
} from '@/main/store/thread-execution-identities';
import {boundedIdentity, validate} from '@/main/store/validation';
import type {ReplayObservation} from '@/main/threads/thread-history-observer';
import {
	MAX_THREAD_BATCH_EVENTS,
	MAX_THREAD_REPLAY_EVENTS,
	THREAD_SEQUENCE_WIDTH,
} from '@/main/threads/thread-sequence';
import type {TurnEvent} from '@/shared/ipc';

interface ReplayShape {
	user: Extract<TurnEvent, {type: 'user'}>;
	tools: Array<{index: number; tool: Extract<TurnEvent, {type: 'tool'}>}>;
}

function groupExecutions(history: ThreadHistory) {
	const byTurn = new Map<string, ThreadHistory['executions']>();
	for (const execution of history.executions) {
		const rows = byTurn.get(execution.turnId) ?? [];
		rows.push(execution);
		byTurn.set(execution.turnId, rows);
	}
	return byTurn;
}

function matchesTools(rows: ThreadHistory['executions'], shape: ReplayShape) {
	return (
		rows.length === shape.tools.length &&
		rows.every(
			(row, ordinal) =>
				row.ordinal === ordinal &&
				row.toolCallId === shape.tools[ordinal].tool.id,
		)
	);
}

function exactTurnLayout(
	history: ThreadHistory,
	shapes: ReplayShape[],
	byTurn: ReturnType<typeof groupExecutions>,
) {
	if (history.turns.length !== shapes.length) return false;
	if (
		history.executions.length !==
		shapes.reduce((total, shape) => total + shape.tools.length, 0)
	)
		return false;
	return history.turns.every(
		(turn, index) =>
			turn.ordinal === index &&
			matchesTools(byTurn.get(turn.id) ?? [], shapes[index]),
	);
}

function matchShortenedTurns(
	history: ThreadHistory,
	shapes: ReplayShape[],
	byTurn: ReturnType<typeof groupExecutions>,
) {
	const turns = new Map(history.turns.map(turn => [turn.id, turn]));
	const byTool = new Map<string, string | undefined>();
	for (const execution of history.executions) {
		byTool.set(
			execution.toolCallId,
			byTool.has(execution.toolCallId) ? undefined : execution.turnId,
		);
	}
	// A turn needs its own ordered tool IDs, each unique in the saved ledger.
	let lastOrdinal = -1;
	const matches = new Map<ReplayShape, TurnIdentity>();
	for (const shape of shapes) {
		const firstTool = shape.tools[0];
		if (!firstTool) continue;
		const turnId = byTool.get(firstTool.tool.id);
		const turn = turnId && turns.get(turnId);
		if (
			!turn ||
			!matchesTools(byTurn.get(turn.id) ?? [], shape) ||
			shape.tools.some(({tool}) => byTool.get(tool.id) !== turn.id)
		)
			continue;
		if (turn.ordinal <= lastOrdinal)
			return new Map<ReplayShape, TurnIdentity>();
		lastOrdinal = turn.ordinal;
		matches.set(shape, turn);
	}
	return matches;
}

function markRecallablePrompts(
	key: Uint8Array,
	scope: ThreadHistoryScope,
	history: ThreadHistory,
	shapes: ReplayShape[],
	sameLayout: boolean,
	byTurn: ReturnType<typeof groupExecutions>,
) {
	const {turns} = history;
	if (
		!shapes.length ||
		shapes.length > turns.length ||
		(!history.complete &&
			(turns.length >= THREAD_HISTORY_LIMIT ||
				history.executions.length >= THREAD_HISTORY_LIMIT)) ||
		(shapes.length === turns.length && !sameLayout) ||
		turns.some((turn, index) => turn.ordinal !== index)
	)
		return;
	const shortened = sameLayout
		? null
		: matchShortenedTurns(history, shapes, byTurn);
	for (const [index, shape] of shapes.entries()) {
		const turn = shortened ? shortened.get(shape) : turns[index];
		if (
			turn?.promptTag &&
			promptTagMatches(
				key,
				{...scope, turnId: turn.id},
				shape.user.text,
				turn.promptTag,
			)
		)
			delete shape.user.excludeFromHistory;
	}
}

export function mapThreadReplay(input: {
	scope: ThreadHistoryScope;
	history?: ThreadHistory;
	generation: number;
	firstSequence: number;
	epoch: string;
	events: TurnEvent[];
	promptKey?: Uint8Array;
}) {
	const scope = validate(threadHistoryScopeSchema, input.scope);
	const epoch = validate(z.uuid(), input.epoch);
	validate(
		z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
		input.firstSequence,
	);
	if (
		!Array.isArray(input.events) ||
		input.events.length > MAX_THREAD_REPLAY_EVENTS ||
		Buffer.byteLength(JSON.stringify(input.events), 'utf8') > 16 * 1024 * 1024
	)
		throw new IpcFailure('VALIDATION', 'The replay history is too large');
	const slot = (index: number) =>
		input.firstSequence +
		Math.floor(index / MAX_THREAD_BATCH_EVENTS) * THREAD_SEQUENCE_WIDTH +
		(index % MAX_THREAD_BATCH_EVENTS);
	const highWaterMark = input.events.length
		? slot(input.events.length - 1) + 1
		: input.firstSequence;
	validate(
		z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
		highWaterMark,
	);
	const events = structuredClone(input.events);
	const turns: ThreadHistoryPatch['turns'] = [];
	const executions: ThreadHistoryPatch['executions'] = [];
	const observations: ReplayObservation[] = [];
	const shapes: ReplayShape[] = [];
	const toolIds = new Set<string>();
	let complete = true;
	for (const [index, event] of events.entries()) {
		if (event.type === 'user') {
			// Fail closed: replayed prompts are excluded until proven typed-only.
			event.excludeFromHistory = true;
			if (!event.text.trim()) complete = false;
			shapes.push({user: event, tools: []});
		} else if (event.type === 'tool') {
			validate(boundedIdentity(512), event.id);
			delete event.approvalOnly;
			event.history = {outcome: 'unknown'};
			event.status = 'unknown';
			if (event.delegation) event.delegation.history = true;
			const shape = shapes.at(-1);
			if (!shape || toolIds.has(event.id)) complete = false;
			toolIds.add(event.id);
			shape?.tools.push({index, tool: event});
		} else if (
			event.type === 'permission' ||
			event.type === 'permission-closed'
		) {
			throw new IpcFailure('DENIED', 'The replay contains live-only updates');
		} else if (
			((event.type === 'text' || event.type === 'thought') &&
				event.text.length > 0 &&
				!shapes.length) ||
			[
				'subagent',
				'session-message',
				'compaction',
				'compaction-chunk',
			].includes(event.type)
		) {
			complete = false;
		}
	}
	let sameLayout = false;
	if (input.history) {
		const byTurn = groupExecutions(input.history);
		sameLayout = exactTurnLayout(input.history, shapes, byTurn);
		if (complete && input.promptKey)
			markRecallablePrompts(
				input.promptKey,
				scope,
				input.history,
				shapes,
				sameLayout,
				byTurn,
			);
	}
	if (input.history && (!input.history.complete || !sameLayout))
		complete = false;
	if (
		shapes.length > THREAD_HISTORY_LIMIT ||
		toolIds.size > THREAD_HISTORY_LIMIT
	)
		complete = false;
	if (complete) {
		const previousExecutions = new Map(
			input.history?.executions.map(execution => [
				JSON.stringify([execution.turnId, execution.ordinal]),
				execution,
			]),
		);
		for (const [ordinal, shape] of shapes.entries()) {
			const turn = input.history?.turns[ordinal] ?? {
				id: randomUUID(),
				ordinal,
				outcome: 'unknown' as const,
			};
			turns.push({...turn});
			for (const [toolOrdinal, {index, tool}] of shape.tools.entries()) {
				const execution = previousExecutions.get(
					JSON.stringify([turn.id, toolOrdinal]),
				) ?? {
					id: randomUUID(),
					turnId: turn.id,
					toolCallId: tool.id,
					ordinal: toolOrdinal,
					outcome: 'unknown' as const,
				};
				executions.push({...execution});
				tool.history = {outcome: execution.outcome};
				tool.status =
					execution.outcome === 'interrupted' ? 'cancelled' : execution.outcome;
				observations.push({
					context: {
						...scope,
						turnId: turn.id,
						executionId: execution.id,
						toolCallId: tool.id,
						generation: input.generation,
						sequence: slot(index),
						source: 'replay',
						terminalEvidence:
							execution.outcome === 'unknown'
								? 'replay-synthetic'
								: 'previously-known',
						replayEpoch: epoch,
						replayCommitted: true,
					},
					tool,
				});
			}
		}
	}
	const patch = {
		expectedRevision: input.history?.revision ?? null,
		generation: input.generation,
		sequence: highWaterMark,
		complete,
		turns,
		executions,
	};
	validate(threadHistoryPatchSchema, {
		...patch,
		source: 'replay',
		agentRuns: [],
	});
	return {patch, observations, events};
}
