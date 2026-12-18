import {
	type IpcResult,
	MAX_PROMPT_LENGTH,
	type ThreadRequest,
} from '@/shared/ipc';

export const MAX_FOLLOW_UP_LENGTH = MAX_PROMPT_LENGTH;
export const MAX_COMPOSER_THREADS = 128;
export const MAX_COMPOSER_BYTES = 4 * 1024 * 1024;
export const MAX_STASHES_PER_THREAD = 10;
export const MAX_STASH_LENGTH = MAX_PROMPT_LENGTH;
export const MAX_STASH_PREVIEW_LENGTH = 80;
// A citation is one quoted assistant passage and an optional one-line comment.
// Longer input is refused, never cut down.
export const MAX_CITATIONS = 5;
export const MAX_CITATION_QUOTE_LENGTH = 2_000;
export const MAX_CITATION_COMMENT_LENGTH = 200;

export const COMPOSER_CHANNELS = {
	setDraftPresence: 'composer:set-draft-presence',
	get: 'composer:get',
	queueFollowUp: 'composer:queue-follow-up',
	clearFollowUp: 'composer:clear-follow-up',
	holdFollowUp: 'composer:hold-follow-up',
	claimFollowUp: 'composer:claim-follow-up',
	stashDraft: 'composer:stash-draft',
	claimStash: 'composer:claim-stash',
	consumeStash: 'composer:consume-stash',
	setCitations: 'composer:set-citations',
} as const;

export type FollowUpClaimMode = 'auto' | 'manual';

export interface FollowUpClaimToken {
	token: string;
	mode: FollowUpClaimMode;
}

// Turn identities stay in main; the renderer sees only these fields.
export interface QueuedFollowUp {
	text: string;
	status: 'armed' | 'held';
}

// Stash text stays in main until it is claimed; the renderer sees only id and preview.
export interface DraftStash {
	id: string;
	preview: string;
}

// Quoted assistant text waiting for the next prompt. The renderer picks the id.
export interface Citation {
	id: string;
	quote: string;
	comment: string;
}

export interface ComposerThreadState {
	followUp: QueuedFollowUp | null;
	stashes: DraftStash[];
	citations: Citation[];
}

export type ClaimFollowUpResult =
	| {
			claimed: true;
			text: string;
			claimToken: string;
			state: ComposerThreadState;
	  }
	| {claimed: false; state: ComposerThreadState};

export type ClaimStashResult =
	| {
			claimed: true;
			stashId: string;
			claimToken: string;
			text: string;
			state: ComposerThreadState;
	  }
	| {claimed: false; state: ComposerThreadState};

export interface ComposerRequests {
	setDraftPresence: {present: boolean};
	get: ThreadRequest;
	queueFollowUp: ThreadRequest & {text: string; turnId: string};
	clearFollowUp: ThreadRequest;
	holdFollowUp: ThreadRequest & {claimToken?: string};
	claimFollowUp: ThreadRequest & {mode: FollowUpClaimMode};
	stashDraft: ThreadRequest & {text: string};
	claimStash: ThreadRequest & {stashId?: string};
	consumeStash: ThreadRequest & {stashId: string; claimToken: string};
	setCitations: ThreadRequest & {citations: Citation[]};
}

export interface ComposerResults {
	setDraftPresence: null;
	get: ComposerThreadState;
	queueFollowUp: ComposerThreadState;
	clearFollowUp: ComposerThreadState;
	holdFollowUp: ComposerThreadState;
	claimFollowUp: ClaimFollowUpResult;
	stashDraft: ComposerThreadState;
	claimStash: ClaimStashResult;
	consumeStash: ComposerThreadState;
	setCitations: ComposerThreadState;
}

export type ComposerApi = {
	[K in keyof ComposerRequests]: (
		request: ComposerRequests[K],
	) => Promise<IpcResult<ComposerResults[K]>>;
};
