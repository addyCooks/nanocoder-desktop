import {
	createStreamBatcher,
	type StreamBatchClock,
} from '@/renderer/stream-batcher';
import {
	appendFailure,
	applyEvents,
	carryFailureRows,
	carryMessageRows,
	carryMessageTimes,
	type EvictedThreadMemory,
	emptyTranscript,
	extractEvictedThread,
	settleSubagentTurn,
	type Transcript,
} from '@/renderer/transcript';
import type {
	IpcError,
	IpcResult,
	ProjectEvent,
	ThreadSnapshot,
	TurnEvent,
	TurnResult,
} from '@/shared/ipc';

export interface ThreadConversationState {
	projectId: string | null;
	activeThreadId: string | null;
	transcript: Transcript;
	draft: string;
	turn: IpcResult<TurnResult> | null;
	cancellation: IpcResult<null> | null;
}

interface TurnTicket {
	projectId: string;
	threadId: string;
	text: string;
	draft?: string;
	userCount: number;
	echoRemoved?: boolean;
	draftRestored?: boolean;
	eventHandled?: boolean;
}

interface UnconfirmedFailure {
	text: string;
	userCount: number;
	row: Extract<Transcript['items'][number], {kind: 'failure'}>;
	restoredDraft: boolean;
}

const isPreDispatchResult = (
	result: IpcResult<TurnResult>,
): result is {ok: false; error: IpcError & {preDispatch: true}} =>
	!result.ok &&
	'preDispatch' in result.error &&
	result.error.preDispatch === true;

// A write that touches only these fields leaves the shared state unchanged.
const DRAFT_ONLY = new Set(['draft', 'unconfirmedFailure']);

export function createThreadConversations(options: {
	onChange(state: ThreadConversationState): void;
	clock?: StreamBatchClock;
	now?: () => number;
	// Idle views beyond this count are dropped, least recently written first.
	maxViews?: number;
}) {
	const now = options.now ?? Date.now;
	const maxViews = options.maxViews ?? 16;
	type View = Omit<ThreadConversationState, 'projectId' | 'activeThreadId'> & {
		draftRevision: number;
		unconfirmedFailure?: UnconfirmedFailure;
		pendingPreDispatch?: TurnTicket;
	};
	const empty: View = {
		transcript: emptyTranscript,
		draft: '',
		draftRevision: 0,
		turn: null,
		cancellation: null,
	};
	const views = new Map<string, View>();
	// Bounded LRU memory of compact failure anchors and live session timestamps
	// kept when an idle view is evicted, without retaining unrelated prompt text.
	const maxRemembered = 64;
	const remembered = new Map<string, EvictedThreadMemory>();
	const removed = new Set<string>();
	const replaying = new Set<string>();
	// Threads with a turn that sent live events and has no result yet.
	const streaming = new Set<string>();
	const tickets = new Map<string, TurnTicket>();
	let projectId: string | null = null;
	let activeThreadId: string | null = null;
	let disposed = false;
	let generation = 0;
	let nextDraftRevision = 0;
	let evictionRevision = 0;
	const emptyView = (): View => ({...empty, draftRevision: evictionRevision});
	const scopedKey = (targetProjectId: string | null, threadId: string) =>
		JSON.stringify([targetProjectId, threadId]);
	const key = (threadId: string) => scopedKey(projectId, threadId);
	const view = (threadId: string | null) =>
		threadId ? (views.get(key(threadId)) ?? emptyView()) : empty;
	const state = (): ThreadConversationState => {
		const {transcript, draft, turn, cancellation} = view(activeThreadId);
		return {projectId, activeThreadId, transcript, draft, turn, cancellation};
	};
	const draftListeners = new Set<() => void>();
	const emitDraft = () => {
		if (!disposed) for (const listener of draftListeners) listener();
	};
	const transcriptListeners = new Set<() => void>();
	const emit = () => {
		if (disposed) return;
		options.onChange(state());
		emitDraft();
		for (const listener of transcriptListeners) listener();
	};
	const allowed = (threadId: string) =>
		!disposed && projectId !== null && !removed.has(key(threadId));
	const remember = (viewKey: string, transcript: Transcript) => {
		const compact = extractEvictedThread(transcript);
		if (!compact) return;
		remembered.delete(viewKey);
		remembered.set(viewKey, compact);
		while (remembered.size > maxRemembered) {
			const oldest = remembered.keys().next().value;
			if (oldest === undefined) break;
			remembered.delete(oldest);
		}
	};
	// Idle views go first. Live turns, approvals, drafts and the view just
	// written stay; an idle thread reloads from its snapshot when opened again.
	const trim = (keep?: string) => {
		const active = activeThreadId ? key(activeThreadId) : null;
		for (const [viewKey, held] of views) {
			if (views.size <= maxViews) return;
			if (
				viewKey === active ||
				viewKey === keep ||
				tickets.has(viewKey) ||
				replaying.has(viewKey) ||
				streaming.has(viewKey) ||
				held.draft !== '' ||
				held.transcript.permissions.length > 0
			)
				continue;
			remember(viewKey, held.transcript);
			views.delete(viewKey);
			evictionRevision = ++nextDraftRevision;
		}
	};
	const putKey = (viewKey: string, patch: Partial<View>) => {
		const previous = views.get(viewKey) ?? emptyView();
		const draftChanged =
			patch.draft !== undefined && patch.draft !== previous.draft;
		const next: View = {
			...previous,
			...patch,
			...(draftChanged && {draftRevision: ++nextDraftRevision}),
		};
		// Deleting first moves the view to the newest end of the map.
		views.delete(viewKey);
		views.set(viewKey, next);
		trim(viewKey);
		// Typing changes only the draft. Its readers follow it through
		// subscribeDraft, so a keystroke does not push a new state to the app.
		if (Object.keys(patch).every(name => DRAFT_ONLY.has(name))) emitDraft();
		else emit();
	};
	const editDraft = (viewKey: string, draft: string) => {
		const pending = views.get(viewKey)?.unconfirmedFailure;
		putKey(viewKey, {
			draft,
			...(pending?.restoredDraft && {
				unconfirmedFailure: {...pending, restoredDraft: false},
			}),
		});
	};
	const put = (threadId: string, patch: Partial<View>) =>
		putKey(key(threadId), patch);
	const terminal = (
		transcript: Transcript,
		result: IpcResult<TurnResult>,
		anchored = true,
	): Pick<View, 'turn' | 'transcript'> => {
		const settled = settleSubagentTurn(
			transcript,
			result.ok
				? result.value.stopReason === 'cancelled'
					? 'cancelled'
					: 'completed'
				: 'failed',
		);
		if (result.ok) return {turn: result, transcript: settled};
		const items = settled.items;
		for (let index = items.length - 1; index >= 0; index--) {
			const item = items[index];
			if (item.kind === 'user') break;
			if (item.kind !== 'failure' || item.text !== result.error.message)
				continue;
			return {
				turn: result,
				transcript:
					index === items.length - 1
						? settled
						: {
								...settled,
								items: [
									...items.slice(0, index),
									...items.slice(index + 1),
									item,
								],
							},
			};
		}
		return {
			turn: result,
			transcript: appendFailure(settled, result.error.message, anchored),
		};
	};
	const applyPreDispatchRollback = (
		threadId: string,
		result: Extract<IpcResult<TurnResult>, {ok: false}>,
		ticket: TurnTicket,
		source: 'finish' | 'event',
	) => {
		if (source === 'event') ticket.eventHandled = true;
		const current = view(threadId);
		let transcript = current.transcript;
		let draft = current.draft;
		if (!ticket.echoRemoved) {
			const items = transcript.items;
			const userCount = items.filter(item => item.kind === 'user').length;
			const last = items.at(-1);
			const beforeLast = items.at(-2);
			if (userCount > ticket.userCount) {
				if (last?.kind === 'user' && last.text === ticket.text) {
					transcript = {...transcript, items: items.slice(0, -1)};
					ticket.echoRemoved = true;
				} else if (
					last?.kind === 'failure' &&
					beforeLast?.kind === 'user' &&
					beforeLast.text === ticket.text
				) {
					transcript = {...transcript, items: items.slice(0, -2)};
					ticket.echoRemoved = true;
				}
			}
		}
		if (!ticket.draftRestored) {
			ticket.draftRestored = true;
			if (ticket.draft !== undefined && !draft) draft = ticket.draft;
		}
		const keepPending =
			source === 'finish' && !ticket.echoRemoved && !ticket.eventHandled;
		put(threadId, {
			draft,
			pendingPreDispatch: keepPending ? ticket : undefined,
			unconfirmedFailure: undefined,
			...terminal(transcript, result, false),
		});
	};
	// The command reply can arrive before the accepted user row. Remove the
	// unanchored copy so it can move beside the accepted turn.
	const reconcileEcho = (current: View, user: TurnEvent | undefined): View => {
		const pending = current.unconfirmedFailure;
		if (!pending || user?.type !== 'user') return current;
		if (user.text !== pending.text)
			return {...current, unconfirmedFailure: undefined};
		return {
			...current,
			transcript: {
				...current.transcript,
				items: current.transcript.items.filter(item => item !== pending.row),
			},
			draft: pending.restoredDraft ? '' : current.draft,
			unconfirmedFailure: undefined,
		};
	};
	const batcher = createStreamBatcher((threadId, events, tag) => {
		if (!allowed(threadId)) return;
		const user = events.find(event => event.type === 'user');
		const current = view(threadId);
		const next = tag === 'live' ? reconcileEcho(current, user) : current;
		const moved =
			next.transcript !== current.transcript
				? current.unconfirmedFailure?.row
				: undefined;
		if (moved) streaming.delete(key(threadId));
		const transcript = applyEvents(
			next.transcript,
			events,
			tag === 'live' ? now() : undefined,
		);
		put(threadId, {
			transcript: moved ? appendFailure(transcript, moved.text) : transcript,
			draft: next.draft,
			unconfirmedFailure: next.unconfirmedFailure,
			...(user && !moved && {turn: null}),
		});
	}, options.clock);
	return {
		getState: state,
		selectProject(selected: string | null) {
			if (disposed || selected === projectId) return;
			batcher.flush();
			tickets.clear();
			replaying.clear();
			streaming.clear();
			generation++;
			projectId = selected;
			activeThreadId = null;
			trim();
			emit();
		},
		selectThread(threadId: string | null) {
			if (
				disposed ||
				!projectId ||
				threadId === activeThreadId ||
				(threadId && !allowed(threadId))
			)
				return;
			batcher.flush();
			activeThreadId = threadId;
			trim();
			emit();
		},
		setDraft(draft: string) {
			if (!activeThreadId || !allowed(activeThreadId)) return;
			editDraft(key(activeThreadId), draft);
		},
		getDraft: () => view(activeThreadId).draft,
		hasDraft() {
			for (const held of views.values()) if (held.draft !== '') return true;
			return false;
		},
		subscribeDraft(listener: () => void) {
			draftListeners.add(listener);
			return () => {
				draftListeners.delete(listener);
			};
		},
		getTranscript: () => view(activeThreadId).transcript,
		subscribeTranscript(listener: () => void) {
			transcriptListeners.add(listener);
			return () => {
				transcriptListeners.delete(listener);
			};
		},
		receive(event: Extract<ProjectEvent, {type: 'turn'}>) {
			if (event.projectId !== projectId || !allowed(event.threadId)) return;
			const current = generation;
			if (event.replay) {
				batcher.flush(event.threadId);
				if (event.replay.phase === 'begin') replaying.add(key(event.threadId));
				else replaying.delete(key(event.threadId));
			}
			if (event.result) streaming.delete(key(event.threadId));
			else if (event.events.length && !replaying.has(key(event.threadId)))
				streaming.add(key(event.threadId));
			batcher.enqueue(
				event.threadId,
				event.events,
				replaying.has(key(event.threadId)) ? 'replay' : 'live',
			);
			if (
				event.events.some(
					item =>
						item.type === 'permission' || item.type === 'permission-closed',
				)
			) {
				batcher.flush(event.threadId);
			}
			if (event.result) {
				batcher.flush(event.threadId);
				if (
					current === generation &&
					event.projectId === projectId &&
					allowed(event.threadId)
				) {
					if (isPreDispatchResult(event.result)) {
						const currentView = view(event.threadId);
						const ticket =
							tickets.get(key(event.threadId)) ??
							currentView.pendingPreDispatch;
						if (ticket)
							applyPreDispatchRollback(
								event.threadId,
								event.result,
								ticket,
								'event',
							);
						else
							put(
								event.threadId,
								terminal(currentView.transcript, event.result, false),
							);
					} else {
						put(event.threadId, {
							pendingPreDispatch: undefined,
							...terminal(view(event.threadId).transcript, event.result),
						});
					}
				}
			}
		},
		snapshot(snapshot: ThreadSnapshot) {
			const threadId = snapshot.thread.id;
			if (snapshot.thread.projectId !== projectId || !allowed(threadId))
				return false;
			const current = generation;
			batcher.flush(threadId);
			if (
				current !== generation ||
				snapshot.thread.projectId !== projectId ||
				!allowed(threadId)
			)
				return false;
			// The stream folds a replay begin marker into this snapshot.
			if (snapshot.replaying) replaying.add(key(threadId));
			else replaying.delete(key(threadId));
			const viewKey = key(threadId);
			const currentView = view(threadId);
			const pending = currentView.unconfirmedFailure;
			const users =
				pending && !snapshot.replaying
					? snapshot.events.filter(event => event.type === 'user')
					: [];
			const next =
				pending && users.length === pending.userCount + 1
					? reconcileEcho(currentView, users.at(-1))
					: currentView;
			const previous = next.transcript;
			const moved =
				previous !== currentView.transcript ? pending?.row : undefined;
			const saved = remembered.get(viewKey);
			remembered.delete(viewKey);
			// Failure rows are not in the history, so messages match without them.
			const history = {
				...previous,
				items: previous.items.filter(item => item.kind !== 'failure'),
			};
			const rebuilt = carryFailureRows(
				previous,
				carryMessageTimes(
					history,
					carryMessageRows(
						history,
						applyEvents(emptyTranscript, snapshot.events),
					),
					saved?.times,
				),
				saved?.failures,
			);
			const transcript = moved ? appendFailure(rebuilt, moved.text) : rebuilt;
			if (snapshot.result) streaming.delete(key(threadId));
			put(threadId, {
				draft: next.draft,
				unconfirmedFailure: next.unconfirmedFailure,
				...(snapshot.result &&
					!isPreDispatchResult(snapshot.result) && {
						pendingPreDispatch: undefined,
					}),
				...(snapshot.result
					? terminal(transcript, snapshot.result)
					: {transcript, turn: moved ? next.turn : null}),
			});
			return true;
		},
		beginTurn(threadId: string, explicitText?: string): TurnTicket | null {
			const current = view(threadId);
			const raw = explicitText ?? current.draft;
			if (
				!allowed(threadId) ||
				!projectId ||
				activeThreadId !== threadId ||
				tickets.size ||
				!raw.trim()
			)
				return null;
			batcher.flush(threadId);
			const ticket = {
				projectId,
				threadId,
				text: raw.trim(),
				draft: explicitText === undefined ? raw : undefined,
				userCount: view(threadId).transcript.items.filter(
					item => item.kind === 'user',
				).length,
			};
			tickets.set(key(threadId), ticket);
			put(threadId, {
				...(explicitText === undefined ? {draft: ''} : {}),
				turn: null,
				cancellation: null,
				unconfirmedFailure: undefined,
			});
			return ticket;
		},
		readDraft(targetProjectId: string, threadId: string) {
			const held =
				views.get(scopedKey(targetProjectId, threadId)) ?? emptyView();
			return {text: held.draft, revision: held.draftRevision};
		},
		clearDraftIfMatch(
			targetProjectId: string,
			threadId: string,
			revision: number,
		): boolean {
			const targetKey = scopedKey(targetProjectId, threadId);
			if (disposed || removed.has(targetKey)) return false;
			const held = views.get(targetKey) ?? emptyView();
			if (held.draftRevision !== revision) return false;
			if (held.draft === '') return true;
			editDraft(targetKey, '');
			return true;
		},
		setDraftIfMatch(
			targetProjectId: string,
			threadId: string,
			revision: number,
			text: string,
		): boolean {
			const targetKey = scopedKey(targetProjectId, threadId);
			if (disposed || removed.has(targetKey)) return false;
			const held = views.get(targetKey) ?? emptyView();
			if (held.draftRevision !== revision) return false;
			if (held.draft === text) return true;
			editDraft(targetKey, text);
			return true;
		},
		finishTurn(ticket: TurnTicket, result: IpcResult<TurnResult> | null) {
			const isCurrent = () =>
				ticket.projectId === projectId &&
				allowed(ticket.threadId) &&
				tickets.get(key(ticket.threadId)) === ticket;
			if (!isCurrent()) return false;
			batcher.flush(ticket.threadId);
			if (!isCurrent()) return false;
			tickets.delete(key(ticket.threadId));
			if (result !== null) streaming.delete(key(ticket.threadId));
			if (result && isPreDispatchResult(result)) {
				applyPreDispatchRollback(ticket.threadId, result, ticket, 'finish');
				return true;
			}
			const current = view(ticket.threadId);
			if (current.turn) return result !== null;
			const interrupted =
				!result || !result.ok || result.value.stopReason === 'cancelled';
			const displayed = current.transcript.items
				.flatMap(item => (item.kind === 'user' ? [item.text] : []))
				.slice(ticket.userCount)
				.includes(ticket.text);
			const transcript =
				result && displayed
					? settleSubagentTurn(
							current.transcript,
							result.ok
								? result.value.stopReason === 'cancelled'
									? 'cancelled'
									: 'completed'
								: 'failed',
						)
					: current.transcript;
			const withFailure =
				result && !result.ok
					? appendFailure(transcript, result.error.message, displayed)
					: transcript;
			const row = withFailure.items.at(-1);
			const restoredDraft =
				ticket.draft !== undefined &&
				interrupted &&
				!displayed &&
				!current.draft;
			put(ticket.threadId, {
				draft: restoredDraft ? (ticket.draft ?? current.draft) : current.draft,
				turn: result,
				transcript: withFailure,
				pendingPreDispatch:
					result && !result.ok && displayed ? ticket : undefined,
				unconfirmedFailure:
					withFailure !== transcript && !displayed && row?.kind === 'failure'
						? {
								text: ticket.text,
								userCount: ticket.userCount,
								row,
								restoredDraft,
							}
						: undefined,
			});
			return result !== null;
		},
		setCancellation(owner: string, threadId: string, result: IpcResult<null>) {
			if (owner !== projectId || !allowed(threadId)) return false;
			batcher.flush(threadId);
			put(threadId, {cancellation: result});
			return true;
		},
		flush(threadId?: string) {
			if (!disposed) batcher.flush(threadId);
		},
		remove(threadId: string) {
			if (!allowed(threadId)) return;
			batcher.remove(threadId);
			views.delete(key(threadId));
			remembered.delete(key(threadId));
			tickets.delete(key(threadId));
			replaying.delete(key(threadId));
			streaming.delete(key(threadId));
			removed.add(key(threadId));
			if (activeThreadId === threadId) activeThreadId = null;
			emit();
		},
		restore(threadId: string) {
			if (!disposed && projectId !== null) removed.delete(key(threadId));
		},
		dispose() {
			disposed = true;
			batcher.dispose();
			tickets.clear();
			views.clear();
			remembered.clear();
			removed.clear();
			replaying.clear();
			streaming.clear();
			projectId = null;
			activeThreadId = null;
		},
	};
}
