import {createThreadStream} from '@/renderer/thread-stream';
import type {DesktopApi} from '@/shared/desktop-api';
import type {
	IpcResult,
	NanocoderMode,
	ProjectEvent,
	PromptAttachment,
	StartSelection,
	ThreadInfo,
	ThreadSnapshot,
	ThreadUndoOffer,
} from '@/shared/ipc';

type ThreadBridge = Pick<
	DesktopApi,
	| 'listThreads'
	| 'createThread'
	| 'onProjectEvent'
	| 'renameThread'
	| 'setThreadMode'
	| 'archiveThread'
	| 'removeThread'
	| 'deleteThreadHistory'
	| 'openThread'
	| 'getThreadSnapshot'
	| 'promptThread'
	| 'cancelThread'
	| 'answerThreadPermission'
> &
	Partial<Pick<DesktopApi, 'undoThreadChange'>>;

export interface ThreadControllerState {
	projectId: string | null;
	threads: ThreadInfo[];
	activeThreadId: string | null;
	loading: boolean;
	pending: boolean;
	opening?: boolean;
	promptingThreadId: string | null;
	cancellingThreadIds: string[];
	error: string | null;
	replay?: Record<string, 'replaying' | 'failed'>;
}

const GAP_RETRY_MS = [500, 1000, 2000, 4000, 8000];

const systemTimeout = (run: () => void, delay: number) => {
	const timer = setTimeout(run, delay);
	return () => clearTimeout(timer);
};

export function createThreadController(options: {
	bridge: ThreadBridge;
	onChange(state: ThreadControllerState): void;
	onSnapshot?(snapshot: ThreadSnapshot): void;
	onTurn?(event: Extract<ProjectEvent, {type: 'turn'}>): void;
	onRemoved?(threadId: string): void;
	onVisible?(threadId: string): void;
	setTimeout?(run: () => void, delay: number): () => void;
}) {
	let state: ThreadControllerState = {
		projectId: null,
		threads: [],
		activeThreadId: null,
		loading: false,
		pending: false,
		promptingThreadId: null,
		cancellingThreadIds: [],
		error: null,
	};
	let generation = 0;
	let disposed = false;
	let revision = 0;
	const later = options.setTimeout ?? systemTimeout;
	const retries = new Map<string, () => void>();
	let gapError: {threadId: string; message: string} | null = null;
	const clearRetries = () => {
		for (const cancel of retries.values()) cancel();
		retries.clear();
	};
	const sequences = new Map<string, number>();
	const commands = new Map<
		string,
		{threadId: string; kind: 'prompt' | 'cancel' | 'answer'}
	>();
	const changes = new Map<
		string,
		{revision: number; thread: ThreadInfo | null}
	>();
	const update = (patch: Partial<ThreadControllerState>) => {
		state = {...state, ...patch};
		options.onChange(structuredClone(state));
	};
	const commandState = () => ({
		promptingThreadId: commands.get('prompt')?.threadId ?? null,
		cancellingThreadIds: [...commands.values()]
			.filter(command => command.kind === 'cancel')
			.map(command => command.threadId),
	});
	const command = async <T>(
		threadId: string,
		key: string,
		kind: 'prompt' | 'cancel' | 'answer',
		work: (projectId: string) => Promise<IpcResult<T>>,
	): Promise<IpcResult<T> | null> => {
		const projectId = state.projectId;
		if (
			disposed ||
			!projectId ||
			state.loading ||
			(kind !== 'cancel' && state.replay?.[threadId] !== undefined) ||
			commands.has(key) ||
			!state.threads.some(
				thread => thread.id === threadId && thread.projectId === projectId,
			)
		)
			return null;
		const current = generation;
		const owned = {threadId, kind};
		commands.set(key, owned);
		update(commandState());
		const isCurrent = () =>
			current === generation &&
			commands.get(key) === owned &&
			state.threads.some(thread => thread.id === threadId);
		try {
			const result = await work(projectId);
			return isCurrent() ? result : null;
		} catch {
			return isCurrent()
				? {
						ok: false,
						error: {
							code: 'AGENT_UNAVAILABLE',
							message: 'the thread request could not finish',
							retryable: true,
						},
					}
				: null;
		} finally {
			if (current === generation && commands.get(key) === owned) {
				commands.delete(key);
				update(commandState());
			}
		}
	};
	const put = (thread: ThreadInfo) => {
		options.onVisible?.(thread.id);
		changes.set(thread.id, {
			revision: ++revision,
			thread: structuredClone(thread),
		});
		update({
			threads: [
				...state.threads.filter(row => row.id !== thread.id),
				structuredClone(thread),
			],
		});
	};
	const forget = (threadId: string) => {
		const existed = state.threads.some(thread => thread.id === threadId);
		stream.remove(threadId);
		for (const [key, command] of commands) {
			if (command.threadId === threadId) commands.delete(key);
		}
		changes.set(threadId, {revision: ++revision, thread: null});
		update({
			...commandState(),
			threads: state.threads.filter(row => row.id !== threadId),
			activeThreadId:
				state.activeThreadId === threadId ? null : state.activeThreadId,
			...(state.replay && {
				replay: Object.fromEntries(
					Object.entries(state.replay).filter(([id]) => id !== threadId),
				),
			}),
		});
		if (existed) options.onRemoved?.(threadId);
	};
	const accept = (thread: ThreadInfo, started: number, expectedId?: string) => {
		if (
			thread.projectId !== state.projectId ||
			(expectedId && thread.id !== expectedId)
		)
			throw new Error();
		const change = changes.get(thread.id);
		if (!change || change.revision <= started) put(thread);
		else if (!change.thread) return false;
		return true;
	};
	const run = async <T>(
		threadId: string | null,
		work: (projectId: string) => Promise<IpcResult<T>>,
		finish: (value: T, started: number) => boolean,
		opening = false,
	) => {
		const projectId = state.projectId;
		if (
			disposed ||
			!projectId ||
			state.pending ||
			state.loading ||
			(threadId !== null && !state.threads.some(row => row.id === threadId))
		)
			return false;
		const current = generation;
		const started = revision;
		update({pending: true, opening, error: null});
		try {
			const result = await work(projectId);
			if (current !== generation) return false;
			if (!result.ok) {
				update({error: result.error.message});
				return false;
			}
			return finish(result.value, started);
		} catch {
			if (current === generation)
				update({error: 'the thread request could not finish'});
			return false;
		} finally {
			if (current === generation) update({pending: false, opening: false});
		}
	};
	const stream = createThreadStream({
		onSnapshot: snapshot => options.onSnapshot?.(snapshot),
		onTurn: event => options.onTurn?.(event),
		onReplay: (threadId, phase) => {
			if (!state.threads.some(thread => thread.id === threadId)) return;
			const replay = {...state.replay};
			if (phase === 'complete') delete replay[threadId];
			else replay[threadId] = phase === 'failed' ? 'failed' : 'replaying';
			update({replay});
		},
		onGap: (threadId, token) => {
			void readGap(threadId, token);
		},
	});
	const replace = (
		snapshot: ThreadSnapshot,
		started: number,
		threadId: string,
		token: number,
	) => {
		if (
			!stream.isCurrent(threadId, token) ||
			!accept(snapshot.thread, started, threadId)
		)
			return false;
		const thread = state.threads.find(row => row.id === threadId);
		return !!thread && stream.replace(token, {...snapshot, thread});
	};
	async function readGap(threadId: string, token: number, attempt = 0) {
		const projectId = state.projectId;
		if (disposed || !projectId) return;
		const current = generation;
		const started = revision;
		const retry = (message: string | null) => {
			if (
				disposed ||
				current !== generation ||
				!stream.isCurrent(threadId, token)
			)
				return;
			if (message && state.activeThreadId === threadId) {
				gapError = {threadId, message};
				update({error: message});
			}
			const delay = GAP_RETRY_MS[attempt];
			if (delay === undefined) {
				stream.release(threadId, token);
				return;
			}
			retries.get(threadId)?.();
			retries.set(
				threadId,
				later(() => {
					retries.delete(threadId);
					void readGap(threadId, token, attempt + 1);
				}, delay),
			);
		};
		if (!state.threads.some(row => row.id === threadId)) {
			retry(null);
			return;
		}
		try {
			const result = await options.bridge.getThreadSnapshot({
				projectId,
				threadId,
			});
			if (current !== generation || !stream.isCurrent(threadId, token)) return;
			if (!result.ok) {
				retry(result.error.message);
				return;
			}
			replace(result.value, started, threadId, token);
			if (gapError?.threadId === threadId && state.error === gapError.message) {
				gapError = null;
				update({error: null});
			}
		} catch {
			retry('the thread snapshot is unavailable');
		}
	}
	const load = (threadId: string, open: boolean) => {
		let token = 0;
		return run(
			threadId,
			projectId => {
				token = stream.begin(threadId);
				return open
					? options.bridge.openThread({projectId, threadId})
					: options.bridge.getThreadSnapshot({projectId, threadId});
			},
			(snapshot, started) => {
				if (!replace(snapshot, started, threadId, token)) return false;
				update({activeThreadId: threadId});
				return true;
			},
			open,
		);
	};
	const selectProject = async (projectId: string | null) => {
		if (disposed) return;
		const current = ++generation;
		revision = 0;
		clearRetries();
		changes.clear();
		commands.clear();
		stream.selectProject(projectId);
		update({
			projectId,
			threads: [],
			activeThreadId: null,
			loading: projectId !== null,
			pending: false,
			opening: false,
			...commandState(),
			error: null,
			...(state.replay && {replay: {}}),
		});
		if (!projectId) return;
		try {
			const results = await Promise.all([
				options.bridge.listThreads({projectId, archiveState: 'active'}),
				options.bridge.listThreads({projectId, archiveState: 'archived'}),
			]);
			if (current !== generation) return;
			const failure = results.find(result => !result.ok);
			if (failure && !failure.ok) {
				update({error: failure.error.message});
				return;
			}
			const rows = new Map(
				results
					.flatMap(result => (result.ok ? result.value : []))
					.filter(row => row.projectId === projectId)
					.map(row => [row.id, structuredClone(row)]),
			);
			for (const [id, change] of changes) {
				if (change.thread) rows.set(id, structuredClone(change.thread));
				else rows.delete(id);
			}
			for (const id of rows.keys()) options.onVisible?.(id);
			update({threads: [...rows.values()]});
		} catch {
			if (current === generation)
				update({error: 'the thread list is unavailable'});
		} finally {
			if (current === generation) update({loading: false});
		}
	};
	const onEvent = (event: ProjectEvent) => {
		if (disposed || event.projectId !== state.projectId) return;
		if (event.type === 'turn') return stream.receive(event);
		if (event.sequence <= (sequences.get(event.projectId) ?? 0)) return;
		sequences.set(event.projectId, event.sequence);
		if (event.type === 'thread' && event.thread.projectId === event.projectId)
			put(event.thread);
		else if (event.type === 'thread-removed') {
			forget(event.threadId);
		} else if (event.type === 'project-removed') {
			void selectProject(null);
		}
	};
	const unsubscribe = options.bridge.onProjectEvent(onEvent);
	return {
		getState: () => structuredClone(state),
		selectProject,
		open: (threadId: string) => load(threadId, true),
		read: (threadId: string) => load(threadId, false),
		prompt: (
			threadId: string,
			text: string,
			attachments?: PromptAttachment[],
			followUpClaim?: {token: string; mode: 'auto' | 'manual'},
			start?: StartSelection,
		) => {
			const thread = state.threads.find(row => row.id === threadId);
			if (
				!text.trim() ||
				state.pending ||
				thread?.archiveState !== 'active' ||
				thread.runState === 'view-only'
			)
				return Promise.resolve(null);
			return command(threadId, 'prompt', 'prompt', projectId =>
				options.bridge.promptThread({
					projectId,
					threadId,
					text,
					...(attachments?.length ? {attachments} : {}),
					...(followUpClaim ? {followUpClaim} : {}),
					...(start ? {start} : {}),
				}),
			);
		},
		cancel: (threadId: string) =>
			command(threadId, `cancel:${threadId}`, 'cancel', projectId =>
				options.bridge.cancelThread({projectId, threadId}),
			),
		answer: (threadId: string, requestId: string, optionId: string) =>
			command(
				threadId,
				`answer:${threadId}:${requestId}`,
				'answer',
				projectId =>
					options.bridge.answerThreadPermission({
						projectId,
						threadId,
						requestId,
						optionId,
					}),
			),
		rename: (threadId: string, title: string) =>
			run(
				threadId,
				projectId => options.bridge.renameThread({projectId, threadId, title}),
				(thread, started) => accept(thread, started, threadId),
			),
		setMode: (threadId: string, mode: NanocoderMode) => {
			const selected = state.threads.find(thread => thread.id === threadId);
			if (
				selected?.archiveState !== 'active' ||
				selected.runState === 'view-only' ||
				state.promptingThreadId !== null ||
				state.cancellingThreadIds.length > 0 ||
				state.replay?.[threadId] !== undefined ||
				Object.values(state.replay ?? {}).includes('replaying') ||
				state.threads.some(
					thread =>
						thread.runState === 'running' ||
						thread.runState === 'waiting-approval',
				)
			)
				return Promise.resolve(false);
			return run(
				threadId,
				projectId => options.bridge.setThreadMode({projectId, threadId, mode}),
				(thread, started) => accept(thread, started, threadId),
			);
		},
		archive: (threadId: string, archived: boolean) =>
			run(
				threadId,
				projectId =>
					options.bridge.archiveThread({projectId, threadId, archived}),
				(thread, started) => accept(thread, started, threadId),
			),
		remove: (threadId: string) =>
			run(
				threadId,
				projectId => options.bridge.removeThread({projectId, threadId}),
				() => {
					forget(threadId);
					return true;
				},
			),
		undo: async (offer: ThreadUndoOffer) => {
			const undoThreadChange = options.bridge.undoThreadChange;
			const {projectId, threadId, token} = offer;
			if (
				!undoThreadChange ||
				disposed ||
				projectId !== state.projectId ||
				state.pending ||
				state.loading
			)
				return false;
			const current = generation;
			const started = revision;
			// The toast owns its pending state, so a metadata restore leaves the composer editable.
			const result = await undoThreadChange({projectId, threadId, token});
			if (current !== generation || !result.ok) return false;
			if (!accept(result.value.thread, started, threadId)) return false;
			if (result.value.selected) await load(threadId, false);
			return true;
		},
		deleteHistory: (threadId: string) =>
			run(
				threadId,
				projectId => options.bridge.deleteThreadHistory({projectId, threadId}),
				value => {
					if (value.status !== 'deleted') return false;
					forget(threadId);
					return true;
				},
			),
		create: (reuseDraftId?: string) =>
			run(
				null,
				projectId =>
					options.bridge.createThread({
						projectId,
						...(reuseDraftId && {reuseDraftId}),
					}),
				(thread, started) => {
					if (!accept(thread, started)) return false;
					update({activeThreadId: thread.id});
					return true;
				},
			),
		dispose: () => {
			if (disposed) return;
			disposed = true;
			generation++;
			clearRetries();
			changes.clear();
			commands.clear();
			sequences.clear();
			stream.selectProject(null);
			unsubscribe();
		},
	};
}
