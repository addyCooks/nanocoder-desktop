import {
	type Citation,
	type ComposerApi,
	type ComposerThreadState,
	type DraftStash,
	type QueuedFollowUp,
} from '@/shared/composer';
import {
	type IpcResult,
	MAX_PROMPT_LENGTH,
	type ThreadRequest,
} from '@/shared/ipc';

export type QueuedFollowUpStatus = QueuedFollowUp['status'];

export type FollowUpTrigger = 'auto' | 'manual';

export type FollowUpScope = ThreadRequest;

export type FollowUpBridge = Pick<
	ComposerApi,
	| 'get'
	| 'queueFollowUp'
	| 'clearFollowUp'
	| 'holdFollowUp'
	| 'claimFollowUp'
	| 'stashDraft'
	| 'claimStash'
	| 'consumeStash'
	| 'setCitations'
>;

export interface ComposerStatusInput {
	running: boolean;
	waitingForDecision: boolean;
	queuedStatus: QueuedFollowUpStatus | null;
	// Blocks sending for a reason other than the running turn; null when only the turn is in the way.
	sendReason: string | null;
	editable: boolean;
	draftOverLimit: boolean;
}

export interface ComposerStatusCopy {
	placeholder: string;
	hint: string;
	followUpHint: string | null;
}

const CANNOT_ACCEPT = 'this thread cannot accept input';
const OVER_LIMIT = `message is over ${MAX_PROMPT_LENGTH.toLocaleString('en-US')} characters · shorten it to send`;
const READ_FAILED = 'the follow-up could not be read';
const WRITE_FAILED = 'the follow-up could not be saved';
const CLAIM_FAILED = 'the follow-up could not be sent';
const STASH_WRITE_FAILED = 'the draft could not be stashed';
const STASH_CLAIM_FAILED = 'the stashed draft could not be restored';
const STASH_REMOVE_FAILED = 'the stashed draft could not be removed';

export function composerStatusCopy(
	input: ComposerStatusInput,
): ComposerStatusCopy {
	return {
		placeholder:
			input.running && input.editable && input.sendReason === null
				? 'write a follow-up for the next turn…'
				: 'ask anything…',
		hint: blockedReason(input) ?? draftHint(input),
		followUpHint:
			input.queuedStatus === 'armed'
				? 'Sends as a new turn after this one finishes normally.'
				: input.queuedStatus === 'held'
					? 'Review and send when ready.'
					: null,
	};
}

export type FollowUpClaim =
	| {
			status: 'claimed';
			projectId: string;
			threadId: string;
			text: string;
			claimToken: string;
			mode: FollowUpTrigger;
	  }
	| {status: 'unavailable'}
	| {status: 'busy'}
	| {status: 'failed'; message: string};

export type StashClaim =
	| {
			status: 'claimed';
			projectId: string;
			threadId: string;
			stashId: string;
			text: string;
			claimToken: string;
	  }
	| {status: 'unavailable'}
	| {status: 'busy'}
	| {status: 'failed'; message: string};

export interface FollowUpViewState {
	projectId: string | null;
	threadId: string | null;
	loaded: boolean;
	followUp: QueuedFollowUp | null;
	stashes: DraftStash[];
	citations: Citation[];
	pending: boolean;
	claiming: FollowUpTrigger | null;
	error: string | null;
}

const initialView = (): FollowUpViewState => ({
	projectId: null,
	threadId: null,
	loaded: false,
	followUp: null,
	stashes: [],
	citations: [],
	pending: false,
	claiming: null,
	error: null,
});

export function createFollowUpController(options: {
	bridge: FollowUpBridge;
	onChange(state: FollowUpViewState): void;
}) {
	let state = initialView();
	let disposed = false;
	// Bumped on every thread switch and on dispose; answers from older generations never touch the view.
	let generation = 0;
	let pendingWrites = 0;
	// Reads that started before a write settled are stale and dropped.
	let settledWrites = 0;
	// A follow-up claim and a stash claim share this guard, so one claim runs per thread at a time.
	let claimGeneration: number | null = null;

	const update = (patch: Partial<FollowUpViewState>) => {
		if (disposed) return;
		state = {...state, ...patch};
		options.onChange(structuredClone(state));
	};
	const current = (token: number) => !disposed && token === generation;
	const scope = (): FollowUpScope | null =>
		state.projectId !== null && state.threadId !== null
			? {projectId: state.projectId, threadId: state.threadId}
			: null;
	const applyState = (token: number, value: ComposerThreadState) => {
		if (current(token))
			update({
				followUp: value.followUp,
				stashes: value.stashes,
				citations: value.citations,
				loaded: true,
				error: null,
			});
	};
	const fail = (token: number, message: string) => {
		if (current(token)) update({error: message});
	};
	const begin = (token: number, patch: Partial<FollowUpViewState> = {}) => {
		pendingWrites++;
		if (current(token)) update({pending: true, error: null, ...patch});
	};
	const finish = (token: number, patch: Partial<FollowUpViewState> = {}) => {
		if (!current(token)) return;
		settledWrites++;
		pendingWrites--;
		update({pending: pendingWrites > 0, ...patch});
	};

	const refresh = async () => {
		const target = scope();
		if (disposed || !target) return;
		const token = generation;
		const settled = settledWrites;
		try {
			const result = await options.bridge.get(target);
			if (settled !== settledWrites) return;
			if (result.ok) applyState(token, result.value);
			else fail(token, result.error.message);
		} catch {
			if (settled === settledWrites) fail(token, READ_FAILED);
		}
	};

	const select = async (projectId: string | null, threadId: string | null) => {
		if (
			disposed ||
			(projectId === state.projectId && threadId === state.threadId)
		)
			return;
		generation++;
		pendingWrites = 0;
		settledWrites = 0;
		update({
			projectId,
			threadId,
			loaded: false,
			followUp: null,
			stashes: [],
			citations: [],
			pending: false,
			claiming: null,
			error: null,
		});
		await refresh();
	};

	const writeState = async (
		write: () => Promise<IpcResult<ComposerThreadState>>,
		failed = WRITE_FAILED,
	): Promise<boolean> => {
		const token = generation;
		begin(token);
		try {
			const result = await write();
			if (result.ok) {
				applyState(token, result.value);
				return true;
			}
			fail(token, result.error.message);
		} catch {
			fail(token, failed);
		} finally {
			finish(token);
		}
		return false;
	};

	const queue = async (text: string, turnId: string): Promise<boolean> => {
		const target = scope();
		if (disposed || !target || text.trim() === '') return false;
		return writeState(() =>
			options.bridge.queueFollowUp({...target, text, turnId}),
		);
	};

	const clear = async (): Promise<boolean> => {
		const target = scope();
		if (disposed || !target) return false;
		return writeState(() => options.bridge.clearFollowUp(target));
	};

	const hold = async (claimToken?: string): Promise<boolean> => {
		const target = scope();
		if (disposed || !target) return false;
		return writeState(() =>
			options.bridge.holdFollowUp({...target, claimToken}),
		);
	};

	const matchesScope = ({projectId, threadId}: ThreadRequest): boolean =>
		!disposed && state.projectId === projectId && state.threadId === threadId;

	const stashDraft = async (target: ThreadRequest, text: string) => {
		if (!matchesScope(target) || text === '') return false;
		return writeState(
			() => options.bridge.stashDraft({...target, text}),
			STASH_WRITE_FAILED,
		);
	};

	// Replaces the thread's whole citation list; an empty list forgets them.
	const setCitations = async (
		target: ThreadRequest,
		citations: Citation[],
	): Promise<boolean> => {
		if (disposed) return false;
		// After a thread switch only the old thread's list is written, not shown.
		if (!matchesScope(target))
			return options.bridge
				.setCitations({...target, citations})
				.then(result => result.ok)
				.catch(() => false);
		return writeState(() =>
			options.bridge.setCitations({...target, citations}),
		);
	};

	const consumeStash = async (
		target: ThreadRequest,
		stashId: string,
		claimToken: string,
	): Promise<boolean> => {
		if (!matchesScope(target)) return false;
		return writeState(
			() => options.bridge.consumeStash({...target, stashId, claimToken}),
			STASH_REMOVE_FAILED,
		);
	};

	const claimStash = async (
		target: ThreadRequest,
		stashId?: string,
	): Promise<StashClaim> => {
		if (!matchesScope(target)) return {status: 'unavailable'};
		if (claimGeneration === generation) return {status: 'busy'};
		const token = generation;
		claimGeneration = token;
		begin(token);
		try {
			const result = await options.bridge.claimStash({...target, stashId});
			if (!current(token)) return {status: 'unavailable'};
			if (!result.ok) {
				fail(token, result.error.message);
				return {status: 'failed', message: result.error.message};
			}
			applyState(token, result.value.state);
			return result.value.claimed
				? {
						status: 'claimed',
						...target,
						stashId: result.value.stashId,
						text: result.value.text,
						claimToken: result.value.claimToken,
					}
				: {status: 'unavailable'};
		} catch {
			if (!current(token)) return {status: 'unavailable'};
			fail(token, STASH_CLAIM_FAILED);
			return {status: 'failed', message: STASH_CLAIM_FAILED};
		} finally {
			if (claimGeneration === token) claimGeneration = null;
			finish(token);
		}
	};

	const claim = async (trigger: FollowUpTrigger): Promise<FollowUpClaim> => {
		const target = scope();
		if (disposed || !target) return {status: 'unavailable'};
		if (claimGeneration === generation) return {status: 'busy'};
		const token = generation;
		claimGeneration = token;
		begin(token, {claiming: trigger});
		try {
			const result = await options.bridge.claimFollowUp({
				...target,
				mode: trigger,
			});
			if (!current(token)) return {status: 'unavailable'};
			if (!result.ok) {
				fail(token, result.error.message);
				return {status: 'failed', message: result.error.message};
			}
			applyState(token, result.value.state);
			return result.value.claimed
				? {
						status: 'claimed',
						...target,
						text: result.value.text,
						claimToken: result.value.claimToken,
						mode: trigger,
					}
				: {status: 'unavailable'};
		} catch {
			if (!current(token)) return {status: 'unavailable'};
			fail(token, CLAIM_FAILED);
			return {status: 'failed', message: CLAIM_FAILED};
		} finally {
			if (claimGeneration === token) claimGeneration = null;
			finish(token, {claiming: null});
		}
	};

	return {
		getState: () => structuredClone(state),
		select,
		refresh,
		queue,
		clear,
		hold,
		stashDraft,
		claimStash,
		consumeStash,
		setCitations,
		claimAuto: () => claim('auto'),
		claimManual: () => claim('manual'),
		dispose() {
			if (disposed) return;
			disposed = true;
			generation++;
			state = initialView();
		},
	};
}

function blockedReason(input: ComposerStatusInput): string | null {
	if (input.sendReason !== null) return input.sendReason;
	if (!input.editable) return CANNOT_ACCEPT;
	return input.draftOverLimit ? OVER_LIMIT : null;
}

function draftHint(input: ComposerStatusInput): string {
	if (!input.running)
		return input.queuedStatus === 'held'
			? 'follow-up held above for explicit send'
			: 'ready for your next message';
	const action = input.queuedStatus
		? 'enter replaces the queued follow-up'
		: 'enter queues a follow-up for the next turn';
	return input.waitingForDecision
		? `waiting for your decision · ${action}`
		: action;
}
