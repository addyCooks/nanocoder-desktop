import {randomUUID} from 'node:crypto';
import {IpcFailure} from '@/main/ipc/handle-request';
import {
	type NanocoderConnection,
	NanocoderFailure,
} from '@/main/nanocoder/acp-client';
import type {ProjectSupervisor} from '@/main/nanocoder/supervisor';
import {canonicalPath} from '@/main/paths';
import type {DesktopStore} from '@/main/store/contracts';
import {nanocoderSessionIdSchema, validate} from '@/main/store/validation';
import type {
	createProjectOperations,
	ProjectOperationLease,
} from '@/main/threads/project-operations';
import type {TurnRecorder} from '@/main/threads/thread-turn-recorder';
import type {
	NanocoderMode,
	ProjectInfo,
	SessionInfo,
	ThreadInfo,
	ThreadReplay,
	ThreadRequest,
} from '@/shared/ipc';
import {missingSessionReason} from '@/shared/retention';

type ProjectOperations = ReturnType<typeof createProjectOperations>;
type Replay = ThreadReplay & {
	threadId: string;
	sessionId: string;
	lease: ProjectOperationLease;
};
type SessionSource = 'new' | 'resume';
type ThreadChanges = Partial<
	Pick<
		ThreadInfo,
		| 'nanocoderSessionId'
		| 'title'
		| 'mode'
		| 'runState'
		| 'viewOnlyReason'
		| 'lastActivityAt'
	>
>;

export const startingMode = (thread: ThreadInfo, project: ProjectInfo) =>
	thread.mode === 'yolo' ? project.defaultMode : thread.mode;

function assertResumedIdentity(expected: string, session: SessionInfo): void {
	const id = validate(nanocoderSessionIdSchema, session.id);
	if (id !== expected)
		throw new IpcFailure('DENIED', 'The resumed session changed');
}

interface ResumeOptions {
	store: Pick<DesktopStore, 'retention' | 'threadHistory'>;
	operations: Pick<ProjectOperations, 'assertCurrent' | 'runOwnedStep'>;
	supervisor: Pick<ProjectSupervisor, 'getConnection'>;
	recorder: Pick<TurnRecorder, 'append' | 'startLog' | 'commitReplay'>;
	getProject(projectId: string): ProjectInfo;
	getThread(request: ThreadRequest): ThreadInfo;
	updateThread(
		expected: ThreadInfo,
		changes: (current: ThreadInfo) => ThreadChanges,
	): ThreadInfo;
	saveThread(thread: ThreadInfo): ThreadInfo;
	validateProject(thread: ThreadInfo): Promise<ProjectInfo>;
	// Hands a resumed session to the owner of the project before its history is shown.
	handoff(
		lease: ProjectOperationLease,
		thread: ThreadInfo,
		connection: NanocoderConnection,
		session: SessionInfo,
		source: SessionSource,
		requestedMode: NanocoderMode,
	): Promise<void>;
	attachProject(projectId: string): void;
	isAttached(projectId: string): boolean;
	isDisposed(): boolean;
	activeLease(
		projectId: string,
	): {lease: ProjectOperationLease; threadId?: string} | undefined;
	runProjectOperation: ProjectOperations['runProjectOperation'];
	validateBeforePrepare?(
		lease: ProjectOperationLease,
		thread: ThreadInfo,
		reason: 'restore',
	): void;
}

// What a project's threads have prepared with Nanocoder, the replay that shows a resumed
// thread's history, and the one pipeline that resumes a saved session for both opening
// a thread and restoring it after the project process came back.
export function createResumeCoordinator(options: ResumeOptions) {
	const {operations, recorder} = options;
	const replays = new Map<string, Replay>();
	const prepared = new Map<string, NanocoderConnection>();
	const preparedSessions = new Map<
		string,
		{session: SessionInfo; source: SessionSource}
	>();
	const prompted = new Map<string, NanocoderConnection>();
	const currentSessions = new Map<
		string,
		{thread: ThreadInfo; connection: NanocoderConnection}
	>();
	const restoring = new Map<string, AbortSignal>();
	const recovering = new Map<
		string,
		{connection: NanocoderConnection; signal: AbortSignal}
	>();

	const forgetPrepared = (threadId: string) => {
		prepared.delete(threadId);
		preparedSessions.delete(threadId);
		prompted.delete(threadId);
	};
	const remember = (thread: ThreadInfo, connection: NanocoderConnection) => {
		if (replays.get(thread.projectId)?.threadId !== thread.id)
			replays.delete(thread.projectId);
		prepared.set(thread.id, connection);
		currentSessions.set(thread.projectId, {
			thread: structuredClone(thread),
			connection,
		});
		options.attachProject(thread.projectId);
	};
	const beginReplay = (thread: ThreadInfo, lease: ProjectOperationLease) => {
		operations.assertCurrent(lease);
		if (!thread.nanocoderSessionId)
			throw new IpcFailure('AGENT_UNAVAILABLE', 'No saved session is ready');
		recorder.startLog(thread, thread.nanocoderSessionId, lease);
		const replay: Replay = {
			epoch: randomUUID(),
			phase: 'begin',
			threadId: thread.id,
			sessionId: thread.nanocoderSessionId,
			lease,
		};
		replays.set(thread.projectId, replay);
		recorder.append(thread, [], undefined, false, undefined, {
			epoch: replay.epoch,
			phase: 'begin',
		});
		return replay;
	};
	const finishReplay = (
		thread: ThreadInfo,
		replay: Replay,
		phase: 'complete' | 'failed',
	) => {
		if (replays.get(thread.projectId) !== replay) return;
		replay.phase = phase;
		if (phase === 'failed') forgetPrepared(thread.id);
		try {
			operations.assertCurrent(replay.lease);
		} catch (error) {
			if (phase === 'complete') throw error;
			return;
		}
		recorder.append(thread, [], undefined, false, undefined, {
			epoch: replay.epoch,
			phase,
		});
	};

	// The one pipeline: resume the saved session, check nothing moved, hand it over, show
	// its history and mark the thread ready. `recheck` re-reads the thread and throws when
	// the thread, its project or its process changed; it runs after the session came back
	// and again after the hand-over. `started` is set once the replay has begun.
	const pipeline = async (input: {
		thread: ThreadInfo;
		failedThread: ThreadInfo;
		connection: NanocoderConnection;
		project: ProjectInfo;
		lease: ProjectOperationLease;
		requestedMode: NanocoderMode;
		signal: AbortSignal;
		recheck(
			stage: 'restored' | 'handed-off',
			acknowledged?: ThreadInfo,
		): Promise<ThreadInfo>;
		started: {replay?: Replay};
	}) => {
		const {thread, connection, project, lease, signal} = input;
		const sessionId = thread.nanocoderSessionId;
		if (!sessionId) return;
		const replay = beginReplay(thread, lease);
		input.started.replay = replay;
		try {
			const restored = await operations.runOwnedStep(lease, () =>
				connection.resumeSession(sessionId, startingMode(thread, project)),
			);
			signal.throwIfAborted();
			assertResumedIdentity(sessionId, restored.session);
			const fresh = await input.recheck('restored');
			const acknowledged = options.updateThread(fresh, () => ({
				mode: restored.session.mode,
			}));
			await options.handoff(
				lease,
				acknowledged,
				connection,
				restored.session,
				'resume',
				input.requestedMode,
			);
			const current = await input.recheck('handed-off', acknowledged);
			recorder.commitReplay(
				current,
				restored.history,
				lease,
				replay.epoch,
				() => forgetPrepared(current.id),
			);
			finishReplay(current, replay, 'complete');
			const ready = options.updateThread(current, () => ({
				runState: 'ready',
				viewOnlyReason: null,
			}));
			remember(ready, connection);
		} catch (error) {
			finishReplay(input.failedThread, replay, 'failed');
			throw error;
		}
	};

	// Resumes a thread the user opened or prompted.
	const resume = (
		thread: ThreadInfo,
		connection: NanocoderConnection,
		project: ProjectInfo,
		signal: AbortSignal,
		lease: ProjectOperationLease,
		requestedMode: NanocoderMode,
	) =>
		pipeline({
			thread,
			failedThread: thread,
			connection,
			project,
			lease,
			requestedMode,
			signal,
			started: {},
			recheck: async (stage, acknowledged) => {
				if (stage === 'handed-off') {
					signal.throwIfAborted();
					return acknowledged as ThreadInfo;
				}
				const request = {projectId: thread.projectId, threadId: thread.id};
				const current = options.getThread(request);
				if (current.nanocoderSessionId !== thread.nanocoderSessionId)
					throw new IpcFailure('DENIED', 'The thread session changed');
				await options.validateProject(current);
				signal.throwIfAborted();
				if (options.supervisor.getConnection(project.id) !== connection)
					throw new IpcFailure(
						'AGENT_UNAVAILABLE',
						'The project process changed',
					);
				const fresh = options.getThread(request);
				if (
					fresh.nanocoderSessionId !== thread.nanocoderSessionId ||
					fresh.sessionCwd !== current.sessionCwd
				)
					throw new IpcFailure('DENIED', 'The thread session changed');
				return fresh;
			},
		});

	const markResumeFailure = (request: ThreadRequest, error: unknown) => {
		const current = options.getThread(request);
		const missing =
			error instanceof NanocoderFailure && error.code === 'NOT_FOUND';
		const reason = missing
			? missingSessionReason(options.store.retention.get())
			: error instanceof IpcFailure || error instanceof NanocoderFailure
				? error.message
				: 'Nanocoder could not resume this thread';
		// Only `failed` accepts prompts, so a view-only thread keeps its reason.
		if (current.runState === 'view-only') {
			options.saveThread({
				...current,
				viewOnlyReason: current.viewOnlyReason ?? reason,
			});
			return;
		}
		// The replay shows the interruption notice from the ledger once the run state is gone.
		if (current.runState === 'interrupted' && current.nanocoderSessionId)
			options.store.threadHistory.markInterrupted({
				projectId: current.projectId,
				threadId: current.id,
				sessionId: current.nanocoderSessionId,
			});
		options.saveThread({
			...current,
			runState: missing ? 'view-only' : 'failed',
			viewOnlyReason: reason,
		});
	};

	// Resumes the thread a project had open once its process is back.
	const restore = async (
		project: ProjectInfo,
		connection: NanocoderConnection,
		signal: AbortSignal,
	) => {
		signal.throwIfAborted();
		const cached = currentSessions.get(project.id);
		if (!cached || !options.isAttached(project.id)) return;
		const request = {projectId: project.id, threadId: cached.thread.id};
		const active = options.activeLease(project.id);
		if (active && active.threadId !== cached.thread.id) return;
		if (restoring.has(project.id))
			throw new IpcFailure('BUSY', 'The project is already resuming', true);
		const check = async () => {
			signal.throwIfAborted();
			if (options.isDisposed() || !options.isAttached(project.id))
				throw new IpcFailure(
					'AGENT_UNAVAILABLE',
					'The thread workspace detached',
				);
			const thread = options.getThread(request);
			const owner = options.getProject(project.id);
			if (
				thread.nanocoderSessionId !== cached.thread.nanocoderSessionId ||
				!thread.nanocoderSessionId ||
				thread.sessionCwd !== cached.thread.sessionCwd ||
				thread.sessionCwd !== owner.sessionCwd ||
				owner.sessionCwd !== owner.canonicalRoot ||
				owner.canonicalRoot !== project.canonicalRoot ||
				owner.sessionCwd !== project.sessionCwd ||
				cached.connection.agent.root !== project.canonicalRoot ||
				connection.agent.root !== project.canonicalRoot ||
				(await canonicalPath(owner.canonicalRoot)) !== owner.canonicalRoot
			)
				throw new IpcFailure(
					'DENIED',
					'The project folder changed; open it again before resuming',
				);
			signal.throwIfAborted();
			const fresh = options.getThread(request);
			if (
				options.getProject(project.id).canonicalRoot !== owner.canonicalRoot ||
				options.getProject(project.id).sessionCwd !== owner.sessionCwd ||
				fresh.nanocoderSessionId !== thread.nanocoderSessionId ||
				fresh.sessionCwd !== thread.sessionCwd
			)
				throw new IpcFailure('DENIED', 'The thread session changed');
			return {...fresh, nanocoderSessionId: thread.nanocoderSessionId};
		};
		const binding = {connection, signal};
		recovering.set(project.id, binding);
		const restoreOwned = async (lease: ProjectOperationLease) => {
			const started: {replay?: Replay} = {};
			binding.signal = AbortSignal.any([signal, lease.signal]);
			restoring.set(project.id, signal);
			try {
				options.validateBeforePrepare?.(
					lease,
					structuredClone(options.getThread(request)),
					'restore',
				);
				const thread = await check();
				await pipeline({
					thread,
					failedThread: cached.thread,
					connection,
					project,
					lease,
					requestedMode: thread.mode,
					signal,
					started,
					recheck: () => check(),
				});
			} catch (error) {
				if (
					started.replay &&
					!binding.signal.aborted &&
					!(
						error instanceof IpcFailure &&
						['DENIED', 'BUSY', 'VALIDATION'].includes(error.code)
					)
				) {
					operations.assertCurrent(lease);
					markResumeFailure(request, error);
					// One thread's failed resume must not take the project process down or be retried.
					if (currentSessions.get(project.id) === cached)
						currentSessions.delete(project.id);
					return;
				}
				throw error;
			} finally {
				if (restoring.get(project.id) === signal) restoring.delete(project.id);
			}
		};
		try {
			if (active)
				await operations.runOwnedStep(active.lease, () =>
					restoreOwned(active.lease),
				);
			else
				await options.runProjectOperation(project.id, 'resume', restoreOwned, {
					threadId: cached.thread.id,
					signal,
				});
		} catch (error) {
			if (signal.aborted) throw signal.reason;
			throw error;
		} finally {
			if (recovering.get(project.id) === binding) recovering.delete(project.id);
		}
	};

	return {
		resume,
		restore,
		markResumeFailure,
		remember,
		replay: (projectId: string) => replays.get(projectId),
		// The replay that is showing this thread's current session, if any.
		replayOf(thread: ThreadInfo) {
			const candidate = replays.get(thread.projectId);
			return candidate?.threadId === thread.id &&
				candidate.sessionId === thread.nanocoderSessionId
				? candidate
				: undefined;
		},
		replaying(thread: ThreadInfo) {
			const replay = replays.get(thread.projectId);
			return replay?.threadId === thread.id && replay.phase !== 'complete';
		},
		// The connection a project recovery is binding, while its process comes back.
		recovery: (projectId: string) => recovering.get(projectId),
		isRestoring: (projectId: string) => restoring.has(projectId),
		restoringProjects: () => [...restoring.keys()],
		// The thread whose resume is running right now.
		isResuming: (thread: ThreadInfo) =>
			restoring.has(thread.projectId) &&
			currentSessions.get(thread.projectId)?.thread.id === thread.id,
		isPrepared: (thread: ThreadInfo, connection: NanocoderConnection) =>
			prepared.get(thread.id) === connection,
		acknowledgedSession: (
			thread: ThreadInfo,
			connection: NanocoderConnection | undefined,
		) =>
			prepared.get(thread.id) === connection
				? preparedSessions.get(thread.id)?.session
				: undefined,
		preparedSession: (threadId: string) => preparedSessions.get(threadId),
		prepare(threadId: string, session: SessionInfo, source: SessionSource) {
			preparedSessions.set(threadId, {
				session: structuredClone(session),
				source,
			});
			prompted.delete(threadId);
		},
		wasPrompted: (threadId: string, connection: NanocoderConnection) =>
			prompted.get(threadId) === connection,
		markPrompted: (threadId: string, connection: NanocoderConnection) =>
			prompted.set(threadId, connection),
		forgetPrompted: (threadId: string) => prompted.delete(threadId),
		// An unused session was deleted, so the thread keeps nothing of it.
		discardSession(thread: ThreadInfo) {
			prepared.delete(thread.id);
			preparedSessions.delete(thread.id);
			if (currentSessions.get(thread.projectId)?.thread.id === thread.id)
				currentSessions.delete(thread.projectId);
		},
		// A removed thread keeps nothing here.
		forget(request: ThreadRequest) {
			if (
				currentSessions.get(request.projectId)?.thread.id === request.threadId
			)
				currentSessions.delete(request.projectId);
			if (replays.get(request.projectId)?.threadId === request.threadId)
				replays.delete(request.projectId);
			forgetPrepared(request.threadId);
		},
		// The renderer detached: no resume is running for it any more. Prepared sessions stay,
		// so a returning renderer can resume where it left off.
		detaching() {
			restoring.clear();
		},
		// The work the detach stopped has settled, so the replays it was showing go.
		detached() {
			replays.clear();
		},
		dispose() {
			replays.clear();
		},
	};
}

export type ResumeCoordinator = ReturnType<typeof createResumeCoordinator>;
