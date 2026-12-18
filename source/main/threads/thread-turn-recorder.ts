import {randomUUID} from 'node:crypto';
import {IpcFailure} from '@/main/ipc/handle-request';
import type {DesktopStore} from '@/main/store/contracts';
import {promptTag} from '@/main/store/prompt-authenticator';
import type {
	ThreadHistory,
	ThreadHistoryScope,
} from '@/main/store/thread-execution-identities';
import type {
	createProjectOperations,
	ProjectOperationLease,
} from '@/main/threads/project-operations';
import {mapThreadReplay} from '@/main/threads/thread-history-mapping';
import {createThreadHistoryObserver} from '@/main/threads/thread-history-observer';
import {mapThreadLive} from '@/main/threads/thread-live-mapping';
import {createThreadSequence} from '@/main/threads/thread-sequence';
import {appendToSnapshot} from '@/main/threads/thread-snapshot-log';
import type {
	IpcResult,
	ProjectEvent,
	ThreadInfo,
	ThreadReplay,
	ThreadSnapshot,
	TurnEvent,
	TurnResult,
} from '@/shared/ipc';
import {threadReplaySchema} from '@/shared/thread-replay';

type Observer = ReturnType<typeof createThreadHistoryObserver>;
export type TurnLog = Pick<ThreadSnapshot, 'sequence' | 'events' | 'result'>;

export interface LiveTurn {
	lease: ProjectOperationLease;
	scope: ThreadHistoryScope;
	turnId: string;
	history?: ThreadHistory;
	complete: boolean;
	accepted: boolean;
	observer: Observer;
	promptTag?: string;
	failure?: IpcFailure;
	outcome?: 'failed' | 'cancelled';
}

interface RecorderOptions {
	store: Pick<DesktopStore, 'threadHistory' | 'agentRuns'>;
	operations: Pick<ReturnType<typeof createProjectOperations>, 'assertCurrent'>;
	promptRecallKey?: Uint8Array;
	onEvent?(event: ProjectEvent): void;
}

// The turn log each thread shows, the turn being recorded into it, and the history
// observer and open permission requests that belong to that turn. Everything a
// thread leaves behind here is dropped by `forget`, `detached` or `dispose`.
export function createTurnRecorder({
	store,
	operations,
	promptRecallKey,
	onEvent,
}: RecorderOptions) {
	const logs = new Map<string, TurnLog>();
	const liveTurns = new Map<string, LiveTurn>();
	const historyObservers = new Map<
		string,
		{sessionId: string; observer: Observer}
	>();
	const permissionIds = new Map<string, Set<string>>();
	const observerFor = (scope: ThreadHistoryScope): Observer => {
		const owner = historyObservers.get(scope.threadId);
		return owner?.sessionId === scope.sessionId
			? owner.observer
			: createThreadHistoryObserver({
					scope,
					history: store.threadHistory,
					runs: store.agentRuns,
				});
	};
	const disposeObservers = () => {
		for (const {observer} of historyObservers.values()) observer.dispose();
		historyObservers.clear();
	};

	const append = (
		thread: ThreadInfo,
		events: TurnEvent[],
		result?: IpcResult<TurnResult>,
		persist = true,
		cancelledOwner?: ProjectOperationLease,
		replay?: ThreadReplay,
	) => {
		const live = liveTurns.get(thread.id);
		const cancelling =
			live &&
			cancelledOwner === live.lease &&
			result?.ok === true &&
			result.value.stopReason === 'cancelled' &&
			events.length === 0;
		if (cancelledOwner && !cancelling)
			throw new IpcFailure('DENIED', 'The cancelled turn changed');
		if (live && !cancelling) operations.assertCurrent(live.lease);
		const state: TurnLog = logs.get(thread.id) ?? {sequence: 0, events: []};
		const allocator = createThreadSequence({
			sequence: state.sequence,
			highWaterMark: live?.history?.sequence,
		});
		const batches = allocator.reserve(events.length);
		let offset = 0;
		for (const [index, batch] of batches.entries()) {
			const chunk = events.slice(offset, offset + batch.count);
			offset += batch.count;
			const terminal = index === batches.length - 1 ? result : undefined;
			if (live && !live.outcome)
				for (const event of chunk)
					if (
						event.type === 'metadata' &&
						(event.metadata.outcome === 'failed' ||
							event.metadata.outcome === 'cancelled')
					) {
						live.outcome = event.metadata.outcome;
						break;
					}
			if (
				persist &&
				live &&
				(live.accepted || chunk.some(event => event.type === 'user')) &&
				(terminal || chunk.some(event => ['user', 'tool'].includes(event.type)))
			) {
				const mapped = mapThreadLive({
					scope: live.scope,
					history: live.history,
					turnId: live.turnId,
					complete: live.complete,
					firstSequence: batch.firstSlot,
					highWaterMark: batch.highWaterMark,
					events: chunk,
					promptTag: live.promptTag,
					outcome: terminal
						? terminal.ok
							? (live.outcome ??
								(terminal.value.stopReason === 'cancelled'
									? 'cancelled'
									: 'completed'))
							: 'failed'
						: undefined,
				});
				if (!cancelling) operations.assertCurrent(live.lease);
				const revision = live.observer.commitLive(
					mapped.patch,
					mapped.observations,
					mapped.terminal,
				);
				live.history = {...mapped.history, revision};
				live.accepted = true;
				const previous = historyObservers.get(thread.id);
				if (previous?.observer !== live.observer) previous?.observer.dispose();
				historyObservers.set(thread.id, {
					sessionId: live.scope.sessionId,
					observer: live.observer,
				});
			}
			if (chunk.some(event => event.type === 'user')) delete state.result;
			if (terminal) state.result = structuredClone(terminal);
			appendToSnapshot(state.events, structuredClone(chunk));
			state.sequence = batch.sequence;
			logs.set(thread.id, state);
			onEvent?.({
				type: 'turn',
				projectId: thread.projectId,
				threadId: thread.id,
				sequence: state.sequence,
				events: structuredClone(chunk),
				...(terminal && {result: structuredClone(terminal)}),
				...(replay && {replay: threadReplaySchema.parse(replay)}),
			});
		}
	};

	return {
		append,
		log: (threadId: string) => logs.get(threadId),
		turn: (threadId: string) => liveTurns.get(threadId),
		// A replay starts from the stored history's sequence when the thread has no log yet.
		startLog(
			thread: ThreadInfo,
			sessionId: string,
			lease: ProjectOperationLease,
		) {
			if (logs.has(thread.id)) return;
			const history = store.threadHistory.read({
				projectId: thread.projectId,
				threadId: thread.id,
				sessionId,
			});
			const allocator = createThreadSequence({
				highWaterMark: history?.sequence,
			});
			operations.assertCurrent(lease);
			logs.set(thread.id, {sequence: allocator.current(), events: []});
		},
		startTurn(
			thread: ThreadInfo,
			sessionId: string,
			lease: ProjectOperationLease,
			newSession: boolean,
			recallText?: string,
		) {
			const scope = {
				projectId: thread.projectId,
				threadId: thread.id,
				sessionId,
			};
			const previous = store.threadHistory.read(scope);
			const turnId = randomUUID();
			liveTurns.set(thread.id, {
				lease,
				scope,
				turnId,
				history: previous,
				complete: previous?.complete ?? newSession,
				accepted: false,
				observer: observerFor(scope),
				promptTag:
					promptRecallKey && recallText !== undefined
						? promptTag(promptRecallKey, {...scope, turnId}, recallText)
						: undefined,
			});
		},
		rollbackUnstartedTurn(
			threadId: string,
			lease: ProjectOperationLease,
			text: string,
		) {
			const live = liveTurns.get(threadId);
			if (live?.lease !== lease) return;
			const log = logs.get(threadId);
			const trailing = log?.events.at(-1);
			if (trailing?.type === 'user' && trailing.text === text)
				log?.events.pop();
			if (!live.accepted || !live.history) return;
			try {
				const revision = store.threadHistory.rollbackUnstartedTurn?.(
					live.scope,
					live.turnId,
					live.history.revision,
				);
				if (revision !== undefined) {
					live.history = {
						...live.history,
						revision,
						turns: live.history.turns.filter(turn => turn.id !== live.turnId),
					};
					live.accepted = false;
				}
			} catch {
				// Keep the primary pre-dispatch failure visible.
			}
		},
		// A turn that never reached its own observer's history releases that observer here.
		endTurn(threadId: string, lease: ProjectOperationLease) {
			const live = liveTurns.get(threadId);
			if (live?.lease !== lease) return;
			if (historyObservers.get(threadId)?.observer !== live.observer)
				live.observer.dispose();
			liveTurns.delete(threadId);
		},
		// Records the permission requests a batch opens and closes; `waiting` says whether
		// any is still open, and `changed` whether the batch altered the set.
		trackPermissions(threadId: string, events: TurnEvent[]) {
			const ids = permissionIds.get(threadId) ?? new Set<string>();
			let changed = false;
			for (const item of events) {
				if (item.type === 'permission' && !ids.has(item.request.id)) {
					ids.add(item.request.id);
					changed = true;
				} else if (item.type === 'permission-closed' && ids.delete(item.id)) {
					changed = true;
				}
			}
			if (changed) {
				if (ids.size) permissionIds.set(threadId, ids);
				else permissionIds.delete(threadId);
			}
			return {changed, waiting: ids.size > 0};
		},
		clearPermissions: (threadId: string) => permissionIds.delete(threadId),
		// Replaces the log with the stored history. `failed` runs when the commit cannot finish.
		commitReplay(
			thread: ThreadInfo,
			events: TurnEvent[],
			lease: ProjectOperationLease,
			epoch: string,
			failed: () => void,
		) {
			operations.assertCurrent(lease);
			const sessionId = thread.nanocoderSessionId;
			if (!sessionId)
				throw new IpcFailure('AGENT_UNAVAILABLE', 'No session is ready');
			const scope = {
				projectId: thread.projectId,
				threadId: thread.id,
				sessionId,
			};
			const owner = historyObservers.get(thread.id);
			let observer: Observer | undefined;
			try {
				const previous = store.threadHistory.read(scope);
				observer = observerFor(scope);
				const allocator = createThreadSequence({
					sequence: logs.get(thread.id)?.sequence ?? 0,
					highWaterMark: previous?.sequence,
				});
				const batches = allocator.reserve(events.length);
				const mapped = mapThreadReplay({
					scope,
					history: previous,
					generation: (previous?.generation ?? 0) + 1,
					firstSequence: batches[0].firstSlot,
					epoch,
					events,
					promptKey: promptRecallKey,
				});
				const interrupted =
					thread.runState === 'interrupted' ||
					previous?.lastTurnInterrupted ||
					mapped.patch.turns.at(-1)?.outcome === 'interrupted';
				operations.assertCurrent(lease);
				observer.commitReplay(
					{...mapped.patch, ...(interrupted && {lastTurnInterrupted: true})},
					mapped.observations,
				);
				if (owner?.observer !== observer) owner?.observer.dispose();
				historyObservers.set(thread.id, {sessionId, observer});
				const log: TurnEvent[] = [];
				if (interrupted)
					mapped.events.push({
						type: 'notice',
						severity: 'info',
						title: 'the previous turn was interrupted',
						description: 'send a new message to continue',
					});
				appendToSnapshot(log, structuredClone(mapped.events));
				logs.set(thread.id, {sequence: allocator.current(), events: log});
			} catch (error) {
				if (observer && owner?.observer !== observer) observer.dispose();
				failed();
				throw error;
			}
		},
		// A removed thread keeps nothing here.
		forget(threadId: string) {
			logs.delete(threadId);
			const history = historyObservers.get(threadId);
			history?.observer.forgetThread(threadId);
			history?.observer.dispose();
			historyObservers.delete(threadId);
			liveTurns.delete(threadId);
			permissionIds.delete(threadId);
		},
		// The renderer detached: no permission request is still open, so none stays in a log.
		detaching() {
			permissionIds.clear();
			for (const [threadId, state] of logs)
				logs.set(threadId, {
					...state,
					events: state.events.filter(
						event =>
							event.type !== 'permission' && event.type !== 'permission-closed',
					),
				});
		},
		// The turns the detach stopped have settled, so their observers and live state go.
		detached() {
			disposeObservers();
			liveTurns.clear();
		},
		dispose() {
			permissionIds.clear();
			disposeObservers();
			liveTurns.clear();
		},
	};
}

export type TurnRecorder = ReturnType<typeof createTurnRecorder>;
