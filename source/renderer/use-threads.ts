import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react';
import {
	createThreadWorkspace,
	sameWithoutTranscript,
	type ThreadWorkspaceState,
	threadWorkspaceForProject,
} from '@/renderer/thread-workspace';
import {emptyTranscript, type Transcript} from '@/renderer/transcript';
import type {
	IpcResult,
	NanocoderMode,
	PromptAttachment,
	StartSelection,
	ThreadUndoOffer,
} from '@/shared/ipc';

export interface TranscriptStore {
	subscribeTranscript(listener: () => void): () => void;
	getTranscript(): Transcript;
}

const sameItems = (a: unknown, b: unknown) =>
	Object.is(a, b) ||
	(Array.isArray(a) &&
		Array.isArray(b) &&
		a.length === b.length &&
		a.every((value, index) => Object.is(value, b[index])));
const sameSelection = (a: unknown, b: unknown) => {
	if (sameItems(a, b)) return true;
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
	const left = Object.entries(a);
	return (
		!Array.isArray(a) &&
		!Array.isArray(b) &&
		left.length === Object.keys(b).length &&
		left.every(([name, value]) =>
			sameItems(value, (b as Record<string, unknown>)[name]),
		)
	);
};

// Reads part of the live transcript. The component re-renders only when the
// selection changes, so a streamed reply does not reach readers of other parts.
// Keep `select` stable (module level or useCallback), or it runs on every render.
export function useTranscriptView<T>(
	{subscribeTranscript, getTranscript}: TranscriptStore,
	select: (transcript: Transcript) => T,
): T {
	const held = useRef<{
		transcript: Transcript;
		select: typeof select;
		value: T;
	} | null>(null);
	const read = () => {
		const transcript = getTranscript();
		const previous = held.current;
		if (previous?.transcript === transcript && previous.select === select)
			return previous.value;
		const next = select(transcript);
		const value =
			previous && sameSelection(previous.value, next) ? previous.value : next;
		held.current = {transcript, select, value};
		return value;
	};
	return useSyncExternalStore(subscribeTranscript, read, read);
}

const draftOwners = new Set<object>();

export function reportDraftPresence(owner: object, present: boolean) {
	const hadDraft = draftOwners.size > 0;
	if (present) draftOwners.add(owner);
	else draftOwners.delete(owner);
	const hasDraft = draftOwners.size > 0;
	if (hadDraft !== hasDraft)
		void window.desktop.composer.setDraftPresence({present: hasDraft});
}

export function useThreads(
	projectId: string | null,
	ready: boolean,
	side = false,
) {
	const [state, setState] = useState<ThreadWorkspaceState | null>(null);
	const model = useRef<ReturnType<typeof createThreadWorkspace> | null>(null);
	useEffect(() => {
		// The last state the app received. Streamed updates change only the
		// transcript, which its readers follow themselves, so they are not passed on.
		let shown: ThreadWorkspaceState | null = null;
		const show = (next: ThreadWorkspaceState) => {
			if (shown && sameWithoutTranscript(shown, next)) return;
			shown = next;
			setState(next);
		};
		const current = createThreadWorkspace({
			bridge: window.desktop,
			onChange: show,
		});
		model.current = current;
		const unsubscribe = current.subscribeDraft(() =>
			reportDraftPresence(current, current.hasDraft()),
		);
		show(current.getState());
		return () => {
			unsubscribe();
			reportDraftPresence(current, false);
			current.dispose();
			if (model.current === current) model.current = null;
		};
	}, []);
	useEffect(() => {
		void model.current?.selectProject(projectId, side);
	}, [projectId, side]);
	const scoped = threadWorkspaceForProject(state, projectId);
	const {workspace} = scoped;
	useEffect(() => {
		if (
			ready &&
			!workspace.loading &&
			!workspace.pending &&
			!workspace.error &&
			!workspace.threads.length
		)
			void model.current?.ensureThread();
	}, [
		ready,
		workspace.loading,
		workspace.pending,
		workspace.error,
		workspace.threads.length,
	]);
	const reload = useCallback(
		(id: string) => model.current?.reload(id) ?? Promise.resolve(false),
		[],
	);
	const undo = useCallback(
		(offer: ThreadUndoOffer) =>
			model.current?.undo(offer) ?? Promise.resolve(false),
		[],
	);
	const send = useCallback(
		(
			attachments?: PromptAttachment[],
			text?: string,
			followUpClaim?: {token: string; mode: 'auto' | 'manual'},
			start?: StartSelection,
		) =>
			model.current?.send(attachments, text, followUpClaim, start) ??
			Promise.resolve(null),
		[],
	);
	// The draft is read through these, not through the state, so typing does
	// not re-render the app.
	const subscribeDraft = useCallback(
		(listener: () => void) =>
			model.current?.subscribeDraft(listener) ?? (() => {}),
		[],
	);
	const getDraft = useCallback(() => model.current?.getDraft() ?? '', []);
	// Likewise the transcript: read it with useTranscriptView, not from
	// `conversation`, whose transcript is not refreshed while a reply streams.
	const subscribeTranscript = useCallback(
		(listener: () => void) =>
			model.current?.subscribeTranscript(listener) ?? (() => {}),
		[],
	);
	const getTranscript = useCallback(
		() => model.current?.getTranscript() ?? emptyTranscript,
		[],
	);
	return {
		...scoped,
		reload,
		undo,
		subscribeDraft,
		getDraft,
		subscribeTranscript,
		getTranscript,
		setDraft: (draft: string) => model.current?.setDraft(draft),
		readDraft: (targetProjectId: string, threadId: string) =>
			model.current?.readDraft(targetProjectId, threadId) ?? {
				text: '',
				revision: -1,
			},
		clearDraftIfMatch: (
			targetProjectId: string,
			threadId: string,
			revision: number,
		) =>
			model.current?.clearDraftIfMatch(targetProjectId, threadId, revision) ??
			false,
		setDraftIfMatch: (
			targetProjectId: string,
			threadId: string,
			revision: number,
			text: string,
		) =>
			model.current?.setDraftIfMatch(
				targetProjectId,
				threadId,
				revision,
				text,
			) ?? false,
		create: async (reuseDraftId?: string) => {
			const current = model.current;
			if (!current || !(await current.create(reuseDraftId))) return null;
			return current.getState().workspace.activeThreadId;
		},
		open: (id: string) => model.current?.open(id) ?? Promise.resolve(false),
		send,
		cancel: (id: string) => model.current?.cancel(id) ?? Promise.resolve(null),
		answer: (
			id: string,
			requestId: string,
			optionId: string,
		): Promise<IpcResult<null>> =>
			model.current?.answer(id, requestId, optionId) ??
			Promise.resolve({
				ok: false,
				error: {
					code: 'DENIED',
					message: 'this approval is no longer current',
					retryable: false,
				},
			}),
		rename: (id: string, title: string) =>
			model.current?.rename(id, title) ?? Promise.resolve(false),
		setMode: (id: string, mode: NanocoderMode) =>
			model.current?.setMode(id, mode) ?? Promise.resolve(false),
		archive: (id: string, archived: boolean) =>
			model.current?.archive(id, archived) ?? Promise.resolve(false),
		remove: (id: string) => model.current?.remove(id) ?? Promise.resolve(false),
		deleteHistory: (id: string) =>
			model.current?.deleteHistory(id) ?? Promise.resolve(false),
	};
}
