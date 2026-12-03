import type {TranscriptItem} from '@/renderer/transcript';

export interface PromptHistoryWalk {
	index: number | null;
	recalledText: string | null;
}

export const idlePromptHistoryWalk: PromptHistoryWalk = {
	index: null,
	recalledText: null,
};

export interface PromptHistoryKeyEvent {
	key: string;
	shiftKey: boolean;
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
	isComposing: boolean;
	keyCode?: number;
}

export type PromptHistoryStep =
	| {handled: false; walk: PromptHistoryWalk}
	| {handled: true; draft: string; walk: PromptHistoryWalk};

export function extractPromptHistory(
	items: readonly TranscriptItem[],
): string[] {
	const prompts: string[] = [];
	for (const item of items) {
		if (
			item.kind === 'user' &&
			!item.excludeFromHistory &&
			item.text.trim() !== ''
		)
			prompts.push(item.text);
	}
	return prompts;
}

export function stepPromptHistory(
	walk: PromptHistoryWalk,
	input: {
		event: PromptHistoryKeyEvent;
		draft: string;
		hasAttachments: boolean;
		history: readonly string[];
	},
): PromptHistoryStep {
	const {event, draft, hasAttachments, history} = input;
	if (!isRecallKey(event)) return {handled: false, walk};
	if (hasAttachments) return {handled: false, walk: idlePromptHistoryWalk};
	if (walk.index === null) {
		if (event.key !== 'ArrowUp' || draft !== '' || history.length === 0)
			return {handled: false, walk};
		return recall(history, history.length - 1);
	}
	if (draft !== walk.recalledText || history.length === 0)
		return {handled: false, walk: idlePromptHistoryWalk};
	if (event.key === 'ArrowUp') {
		const previous = Math.min(walk.index, history.length) - 1;
		return recall(history, Math.max(0, previous));
	}
	if (walk.index + 1 >= history.length)
		return {handled: true, draft: '', walk: idlePromptHistoryWalk};
	return recall(history, walk.index + 1);
}

export function syncPromptHistoryOnDraft(
	walk: PromptHistoryWalk,
	draft: string,
): PromptHistoryWalk {
	return walk.index !== null && draft !== walk.recalledText
		? idlePromptHistoryWalk
		: walk;
}

function isRecallKey(event: PromptHistoryKeyEvent): boolean {
	return (
		(event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
		!event.shiftKey &&
		!event.altKey &&
		!event.ctrlKey &&
		!event.metaKey &&
		!event.isComposing &&
		event.keyCode !== 229
	);
}

function recall(history: readonly string[], index: number): PromptHistoryStep {
	const recalledText = history[index];
	return {handled: true, draft: recalledText, walk: {index, recalledText}};
}
