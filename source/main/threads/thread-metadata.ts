import {IpcFailure} from '@/main/ipc/handle-request';
import type {SupervisorClock} from '@/main/nanocoder/clock';
import type {ProjectSupervisor} from '@/main/nanocoder/supervisor';
import type {DesktopStore} from '@/main/store/contracts';
import type {
	createProjectOperations,
	MetadataOperationLease,
	ProjectOperationLease,
} from '@/main/threads/project-operations';
import type {ResumeCoordinator} from '@/main/threads/thread-resume';
import type {TurnRecorder} from '@/main/threads/thread-turn-recorder';
import {createThreadUndo, THREAD_UNDO_MS} from '@/main/threads/thread-undo';
import type {ThreadInfo, ThreadRequest, ThreadUndoOffer} from '@/shared/ipc';

type ProjectOperations = ReturnType<typeof createProjectOperations>;
type TitlePatch = Parameters<DesktopStore['threads']['setTitle']>[0];

interface MetadataOptions {
	store: Pick<DesktopStore, 'threads' | 'getUiState' | 'updateUiState'>;
	supervisor: Pick<ProjectSupervisor, 'getState' | 'publishThreadRemoved'>;
	operations: Pick<
		ProjectOperations,
		'removeOwnedThread' | 'invalidateThread' | 'assertMetadataCurrent'
	>;
	runMetadataOperation: ProjectOperations['runMetadataOperation'];
	recorder: Pick<TurnRecorder, 'forget'>;
	resume: Pick<ResumeCoordinator, 'forget' | 'isResuming'>;
	undoClock: SupervisorClock;
	getThread(request: ThreadRequest): ThreadInfo;
	saveThread(thread: ThreadInfo): ThreadInfo;
	presentThread(thread: ThreadInfo): ThreadInfo;
	publishThread(thread: ThreadInfo): ThreadInfo;
	attachProject(projectId: string): void;
	// Whether a prompt for this thread is still being prepared.
	isPreparing(thread: ThreadInfo): boolean;
	onUndoOffered?(offer: ThreadUndoOffer): void;
	onThreadSelected?(projectId: string, threadId: string): void;
	onThreadRemoved?(threadId: string): void;
}

// Renaming, archiving, removing and selecting threads, and the undo each of them offers.
// It also knows which threads have a change in flight, so none is changed twice at once.
export function createThreadMetadata(options: MetadataOptions) {
	const {store, operations} = options;
	const undo = createThreadUndo(options.undoClock, store.threads);
	const mutations = new Set<string>();

	const assertMutable = (thread: ThreadInfo) => {
		const active = options.supervisor.getState(thread.projectId).activeThreadId;
		if (
			mutations.has(thread.id) ||
			options.resume.isResuming(thread) ||
			options.isPreparing(thread) ||
			(thread.nanocoderSessionId !== null &&
				active === thread.nanocoderSessionId)
		)
			throw new IpcFailure('BUSY', 'Wait for this thread to finish', true);
	};
	const select = (request: ThreadRequest) => {
		options.attachProject(request.projectId);
		const ids = store.getUiState().openThreadIds;
		store.updateUiState({
			activeProjectId: request.projectId,
			activeThreadId: request.threadId,
			openThreadIds: ids.includes(request.threadId)
				? ids
				: [...ids.slice(-99), request.threadId],
		});
		options.onThreadSelected?.(request.projectId, request.threadId);
	};
	const removeMetadata = (
		request: ThreadRequest,
		lease: ProjectOperationLease | MetadataOperationLease,
		expiresAt?: number,
	) => {
		operations.removeOwnedThread(lease, () => {
			if (expiresAt === undefined)
				store.threads.remove(request.projectId, request.threadId);
			else
				store.threads.softRemove(
					request.projectId,
					request.threadId,
					expiresAt,
				);
		});
		undo.forget(request.threadId);
		operations.invalidateThread(request.projectId, request.threadId);
		options.resume.forget(request);
		options.recorder.forget(request.threadId);
		options.onThreadRemoved?.(request.threadId);
		const ui = store.getUiState();
		store.updateUiState({
			activeThreadId:
				ui.activeThreadId === request.threadId ? null : ui.activeThreadId,
			openThreadIds: ui.openThreadIds.filter(id => id !== request.threadId),
		});
		options.supervisor.publishThreadRemoved(
			request.projectId,
			request.threadId,
		);
	};
	const renameMetadata = (patch: TitlePatch) => {
		const previous = options.getThread(patch);
		const manuallySet = store.threads.getTitleManuallySet(
			patch.projectId,
			patch.threadId,
		);
		const renamed = store.threads.setTitle(patch);
		const thread = options.presentThread(options.publishThread(renamed));
		options.onUndoOffered?.(
			undo.record(patch, {
				kind: 'rename',
				previousTitle: previous.title,
				manuallySet: manuallySet === true,
				title: renamed.title,
			}),
		);
		return thread;
	};

	return {
		assertMutable,
		select,
		removeMetadata,
		renameMetadata,
		// Holds a thread as busy while a change that needs the project process runs.
		async mutating<T>(threadId: string, work: () => Promise<T>): Promise<T> {
			mutations.add(threadId);
			try {
				return await work();
			} finally {
				mutations.delete(threadId);
			}
		},
		detached: () => mutations.clear(),
		dispose: () => undo.dispose(),
		// A thread that was never saved has no session to rename in Nanocoder.
		renameUnsaved: (request: ThreadRequest, patch: TitlePatch) =>
			options.runMetadataOperation(
				request.projectId,
				'rename-unsaved-thread',
				async lease => {
					assertMutable(options.getThread(request));
					operations.assertMetadataCurrent(lease);
					return renameMetadata(patch);
				},
				{threadId: request.threadId},
			),
		archive: (request: ThreadRequest & {archived: boolean}) =>
			options.runMetadataOperation(
				request.projectId,
				'archive-thread',
				async lease => {
					const previous = options.getThread(request);
					assertMutable(previous);
					operations.assertMetadataCurrent(lease);
					const thread = {
						...previous,
						archiveState: request.archived ? 'archived' : 'active',
					} satisfies ThreadInfo;
					options.saveThread(thread);
					if (thread.archiveState !== previous.archiveState) {
						const offer = undo.record(request, {
							kind: request.archived ? 'archive' : 'unarchive',
							previous: previous.archiveState,
						});
						options.onUndoOffered?.(offer);
					}
					return options.presentThread(thread);
				},
				{threadId: request.threadId},
			),
		remove: (request: ThreadRequest) =>
			options.runMetadataOperation(
				request.projectId,
				'remove-thread',
				async lease => {
					assertMutable(options.getThread(request));
					const expiresAt = options.undoClock.now() + THREAD_UNDO_MS;
					removeMetadata(request, lease, expiresAt);
					const offer = undo.record(request, {kind: 'remove'}, expiresAt);
					options.onUndoOffered?.(offer);
					return null;
				},
				{threadId: request.threadId},
			),
		undo: (request: ThreadRequest & {token: string}) =>
			options.runMetadataOperation(
				request.projectId,
				'undo-thread-change',
				async lease => {
					const {offer, change} = undo.get(request);
					const {projectId, threadId} = request;
					operations.assertMetadataCurrent(lease);
					let thread: ThreadInfo;
					let selected = false;
					if (change.kind === 'remove') {
						thread = store.threads.restoreRemoved(
							projectId,
							threadId,
							offer.expiresAt,
							options.undoClock.now(),
						);
					} else {
						const current = options.getThread(request);
						assertMutable(current);
						if (change.kind === 'rename') {
							if (
								current.title !== change.title ||
								store.threads.getTitleManuallySet(projectId, threadId) !== true
							)
								throw new IpcFailure('DENIED', 'The thread title changed');
							thread = store.threads.restoreTitle({
								projectId,
								threadId,
								title: change.previousTitle,
								manuallySet: change.manuallySet,
							});
						} else {
							if (
								current.archiveState === change.previous ||
								store.getUiState().activeProjectId !== projectId
							)
								throw new IpcFailure(
									'DENIED',
									'The thread or selected project changed',
								);
							thread = {...current, archiveState: change.previous};
							store.threads.save(thread);
							select(request);
							selected = true;
						}
					}
					undo.forget(threadId);
					return {
						thread: options.presentThread(options.publishThread(thread)),
						selected,
					};
				},
			),
	};
}
