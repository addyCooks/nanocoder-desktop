// Keyboard and state rules for stashing composer drafts (#73). The stashes live in main.

export type StashShortcutAction =
	| 'ignore'
	| 'stash'
	| 'restore-single'
	| 'open-menu'
	| 'refuse-limit'
	| 'noop';

export interface StashShortcutEvent {
	key: string;
	metaKey: boolean;
	ctrlKey: boolean;
	altKey: boolean;
	shiftKey: boolean;
	repeat?: boolean;
	isComposing?: boolean;
	keyCode?: number;
}

export interface StashRouteInput {
	modalOpen: boolean;
	editable: boolean;
	inComposer: boolean;
	draft: string;
	stashCount: number;
	maxStashLength: number;
}

// Cmd and Ctrl both match on every platform, so the shortcut works the same everywhere.
export function isStashShortcut(event: StashShortcutEvent): boolean {
	if (event.repeat || event.isComposing || event.keyCode === 229) return false;
	return (
		(event.metaKey || event.ctrlKey) &&
		!event.altKey &&
		!event.shiftKey &&
		event.key.toLowerCase() === 's'
	);
}

export function routeStashShortcut(
	input: StashRouteInput,
): StashShortcutAction {
	if (input.modalOpen || !input.editable || !input.inComposer) return 'ignore';
	if (input.draft !== '')
		return input.draft.length > input.maxStashLength ? 'refuse-limit' : 'stash';
	if (input.stashCount <= 0) return 'noop';
	return input.stashCount === 1 ? 'restore-single' : 'open-menu';
}

export function stashCountLabel(count: number): string {
	return count === 1 ? '1 stashed draft' : `${count} stashed drafts`;
}

export function stashOverLimitMessage(maxLength: number): string {
	return `draft is over ${maxLength.toLocaleString('en-US')} characters · shorten it to stash`;
}

export interface StashMenuState {
	scope: string;
	open: boolean;
	error: string | null;
}

// A new draft action clears the last refusal, and the list stays open only for its own thread.
export function startDraftAction(
	menu: StashMenuState,
	scope: string,
): StashMenuState {
	return {scope, open: menu.scope === scope && menu.open, error: null};
}

export interface DraftActionGuard {
	isBusy(scope: string): boolean;
	run<T>(scope: string, work: () => Promise<T>): Promise<T> | null;
}

// Single synchronous gate shared by every operation that consumes or replaces
// the active thread's composer draft (send, queue, stash and restore).
export function createDraftActionGuard(): DraftActionGuard {
	const busyScopes = new Set<string>();
	return {
		isBusy(scope: string): boolean {
			return busyScopes.has(scope);
		},
		run<T>(scope: string, work: () => Promise<T>): Promise<T> | null {
			if (busyScopes.has(scope)) return null;
			busyScopes.add(scope);
			let pending: Promise<T>;
			try {
				pending = work();
			} catch (error) {
				busyScopes.delete(scope);
				throw error;
			}
			return pending.finally(() => {
				busyScopes.delete(scope);
			});
		},
	};
}
