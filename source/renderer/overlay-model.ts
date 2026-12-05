import type {icons} from '@/renderer/icons';
import type {KeyboardAction} from '@/shared/keyboard';

export function workspaceBindingAvailable(
	action: KeyboardAction,
	{dialogOpen, terminalInput}: {dialogOpen: boolean; terminalInput: boolean},
): boolean {
	if (action === 'palette') return !terminalInput;
	if (dialogOpen) return false;
	return action !== 'newThread' || !terminalInput;
}

export interface PaletteAction {
	id: string;
	label: string;
	icon: keyof typeof icons;
	shortcut?: string;
	keywords?: string;
	opensDialog?: boolean;
	disabledReason?: string;
	run(): void;
}

export interface PaletteThread extends PaletteAction {
	archived: boolean;
	current: boolean;
}

type PaletteResult =
	| (PaletteAction & {kind: 'action'})
	| (PaletteThread & {kind: 'thread'});

interface PaletteGroup {
	id: 'active-threads' | 'archived-threads' | 'actions';
	label: string;
	results: PaletteResult[];
}

export type ThreadDialog =
	| {kind: 'thread-menu'; threadId: string}
	| {kind: 'rename'; threadId: string}
	| {kind: 'archive'; threadId: string}
	| {kind: 'remove'; threadId: string}
	| {kind: 'other-thread'; threadId: string};

export const workspaceDialogLabels = {
	projects: 'your projects',
	usage: 'usage and stats',
	runtime: 'settings',
	capabilities: 'capabilities, with reasons',
	diagnostics: 'review captured diagnostics',
	settings: 'settings',
} as const;

export type WorkspaceDialog = keyof typeof workspaceDialogLabels;

export type DialogRequest = WorkspaceDialog | ThreadDialog;

export type OverlayRequest = 'palette' | 'shortcuts' | DialogRequest;

export interface DialogApi {
	open(request: OverlayRequest): void;
	close(): void;
}

export function dialogLabel(request: OverlayRequest): string {
	if (request === 'palette') return 'command palette';
	if (request === 'shortcuts') return 'keyboard shortcuts';
	if (typeof request === 'string') return workspaceDialogLabels[request];
	switch (request.kind) {
		case 'thread-menu':
			return 'thread actions';
		case 'rename':
			return 'rename thread';
		case 'archive':
			return 'archive thread';
		case 'remove':
			return 'remove from desktop';
		case 'other-thread':
			return 'another thread is running';
	}
}

export function commandModifier(platform: string) {
	return platform.startsWith('Mac') ? '⌘' : 'Ctrl+';
}

function currentPlatform() {
	return typeof navigator === 'undefined' ? '' : (navigator.platform ?? '');
}

export function keyHint(text: string, platform = currentPlatform()) {
	if (platform.startsWith('Mac')) return text;
	return text.replaceAll('⇧', 'Shift+').replaceAll(/[↵⏎]/g, 'Enter');
}

export function filterActions(actions: PaletteAction[], query: string) {
	const text = query.trim().toLocaleLowerCase();
	if (!text) return actions;
	const words = text.split(/\s+/);
	return actions
		.map((action, index) => {
			const label = action.label.toLocaleLowerCase();
			const searchable =
				`${label} ${action.keywords ?? ''}`.toLocaleLowerCase();
			const rank =
				label === text
					? 0
					: label.startsWith(text)
						? 1
						: words.every(word => label.includes(word))
							? 2
							: 3;
			return {
				action,
				index,
				rank,
				matches: words.every(word => searchable.includes(word)),
			};
		})
		.filter(item => item.matches)
		.sort((a, b) => a.rank - b.rank || a.index - b.index)
		.map(item => item.action);
}

export function filterPalette(
	actions: PaletteAction[],
	threads: PaletteThread[],
	query: string,
): PaletteGroup[] {
	if (!query.trim())
		return [
			{
				id: 'actions',
				label: 'actions',
				results: actions.map(action => ({...action, kind: 'action'})),
			},
		];
	const fold = (value: string) =>
		value.toLocaleLowerCase().replaceAll('ς', 'σ');
	const text = fold(query.trim());
	const matches = threads.filter(thread => fold(thread.label).includes(text));
	const groups: PaletteGroup[] = [
		{
			id: 'active-threads',
			label: 'active threads',
			results: matches
				.filter(thread => !thread.archived)
				.map(thread => ({...thread, kind: 'thread'})),
		},
		{
			id: 'archived-threads',
			label: 'archived threads',
			results: matches
				.filter(thread => thread.archived)
				.map(thread => ({...thread, kind: 'thread'})),
		},
		{
			id: 'actions',
			label: 'actions',
			results: filterActions(actions, query).map(action => ({
				...action,
				kind: 'action',
			})),
		},
	];
	return groups.filter(group => group.results.length > 0);
}

export function moveSelection(index: number, delta: number, length: number) {
	if (!length) return -1;
	if (index < 0 || index >= length) return 0;
	return (index + delta + length) % length;
}

export function runAction(action: PaletteAction | undefined) {
	if (!action || action.disabledReason) return false;
	action.run();
	return true;
}

export interface FocusTarget {
	isConnected: boolean;
	disabled?: boolean;
	focus(): void;
}

export function focusReturn(target: FocusTarget | null, fallback: FocusTarget) {
	return () => {
		if (target?.isConnected && !target.disabled) target.focus();
		else if (fallback.isConnected && !fallback.disabled) fallback.focus();
	};
}

export interface Toast {
	attachmentScope?: string;
	id: number;
	message: string;
	exiting: boolean;
}

export interface Clock {
	schedule(callback: () => void, delay: number): () => void;
}

export interface UndoClock extends Clock {
	now(): number;
}

export interface UndoAction {
	message: string;
	expiresAt: number;
	threadId?: string;
	undo(): Promise<boolean>;
}

export interface UndoToast extends UndoAction {
	id: number;
	error?: string;
	undoing: boolean;
}

export function shouldHandleUndoShortcut(input: {
	modifier: boolean;
	alt: boolean;
	shift: boolean;
	key: string;
	dialogOpen: boolean;
	typing: boolean;
}) {
	return (
		input.modifier &&
		!input.alt &&
		!input.shift &&
		input.key.toLowerCase() === 'z' &&
		!input.dialogOpen &&
		!input.typing
	);
}

export function undoToastQueue(
	clock: UndoClock,
	changed: (toasts: UndoToast[]) => void,
	failedAfterExpiry?: () => void,
) {
	let toasts: UndoToast[] = [];
	let sequence = 0;
	let disposed = false;
	let shortcutReleased = false;
	const timers = new Map<number, () => void>();
	const publish = () => changed(toasts.map(toast => ({...toast})));
	const remove = (id: number) => {
		timers.get(id)?.();
		timers.delete(id);
		toasts = toasts.filter(toast => toast.id !== id);
		publish();
	};
	const scheduleExpiry = (toast: UndoToast) => {
		timers.set(
			toast.id,
			clock.schedule(
				() => {
					timers.delete(toast.id);
					if (clock.now() >= toast.expiresAt) remove(toast.id);
					else scheduleExpiry(toast);
				},
				Math.max(0, toast.expiresAt - clock.now()),
			),
		);
	};
	const execute = async (toast: UndoToast | undefined): Promise<boolean> => {
		if (
			disposed ||
			!toast ||
			toast.expiresAt <= clock.now() ||
			toasts.some(item => item.undoing)
		)
			return false;
		toasts = toasts.map(item =>
			item.id === toast.id ? {...item, undoing: true, error: undefined} : item,
		);
		publish();
		let undone = false;
		try {
			undone = await toast.undo();
		} catch {
			undone = false;
		}
		if (disposed) return false;
		if (clock.now() >= toast.expiresAt) {
			remove(toast.id);
			if (!undone) failedAfterExpiry?.();
			return undone;
		}
		if (undone) {
			remove(toast.id);
			return true;
		}
		toasts = toasts.map(item =>
			item.id === toast.id
				? {...item, undoing: false, error: 'could not undo. try again.'}
				: item,
		);
		publish();
		return false;
	};
	const hasEligible = () =>
		!disposed &&
		!toasts.some(toast => toast.undoing) &&
		toasts.some(toast => toast.expiresAt > clock.now());
	return {
		push(action: UndoAction) {
			if (disposed || action.expiresAt <= clock.now()) return;
			const superseded =
				action.threadId &&
				toasts.find(item => item.threadId === action.threadId);
			if (superseded) remove(superseded.id);
			shortcutReleased = false;
			const toast: UndoToast = {
				...action,
				id: ++sequence,
				undoing: false,
			};
			toasts = [...toasts, toast];
			scheduleExpiry(toast);
			publish();
		},
		async undoLatest(): Promise<boolean> {
			const toast = [...toasts]
				.reverse()
				.find(item => item.expiresAt > clock.now());
			return execute(toast);
		},
		undo(id: number) {
			return execute(toasts.find(item => item.id === id));
		},
		hasEligible,
		hasShortcut() {
			return !shortcutReleased && hasEligible();
		},
		releaseShortcut() {
			shortcutReleased = true;
		},
		dispose() {
			disposed = true;
			for (const cancel of timers.values()) cancel();
			timers.clear();
			toasts = [];
		},
	};
}

export function toastQueue(
	clock: Clock,
	changed: (toast: Toast | null) => void,
) {
	let pending: Toast[] = [];
	let attachmentScope: string | null = null;
	let sequence = 0;
	let active: Toast | undefined;
	let disposed = false;
	let cancel: (() => void) | undefined;
	const next = () => {
		const toast = pending.shift();
		active = toast;
		if (!toast) {
			changed(null);
			return;
		}
		changed(toast);
		cancel = clock.schedule(() => {
			changed({...toast, exiting: true});
			cancel = clock.schedule(next, 180);
		}, 2400);
	};
	return {
		setAttachmentScope(scope: string | null) {
			attachmentScope = scope;
			pending = pending.filter(
				toast =>
					toast.attachmentScope === undefined ||
					toast.attachmentScope === scope,
			);
			if (
				active?.attachmentScope !== undefined &&
				active.attachmentScope !== scope
			) {
				cancel?.();
				next();
			}
		},
		push(message: string, scope?: string) {
			if (disposed || (scope !== undefined && scope !== attachmentScope))
				return;
			const toast: Toast = {id: ++sequence, message, exiting: false};
			if (scope !== undefined) toast.attachmentScope = scope;
			pending.push(toast);
			if (!active) next();
		},
		dispose() {
			disposed = true;
			cancel?.();
			pending.length = 0;
		},
	};
}

export const importedToast =
	'thread metadata imported. selection and draft unchanged.';

// Shows the import notice only after a metadata import succeeds (E-52).
export function notifyImported(
	importSession: (sessionId: string) => Promise<boolean>,
	notify: (message: string) => void,
): (sessionId: string) => Promise<boolean> {
	return async sessionId => {
		const imported = await importSession(sessionId);
		if (imported) notify(importedToast);
		return imported;
	};
}

export interface OverlayHooks {
	canClose(request: OverlayRequest): boolean;
	hide(): void;
	onClosed(request: OverlayRequest): void;
}

// The open and close rules behind the overlay provider. A refused open or close keeps the current dialog.
export function overlayRules(hooks: OverlayHooks) {
	let current: OverlayRequest | null = null;
	const closeNow = () => {
		const request = current;
		if (request === null) return;
		hooks.hide();
		current = null;
		hooks.onClosed(request);
	};
	return {
		current: () => current,
		open(request: OverlayRequest): boolean {
			const replaced = current;
			if (replaced !== null && replaced !== request) {
				if (!hooks.canClose(replaced)) return false;
				hooks.onClosed(replaced);
			}
			current = request;
			return true;
		},
		close(): boolean {
			if (current !== null && !hooks.canClose(current)) return false;
			closeNow();
			return true;
		},
		closeIf(request: OverlayRequest): boolean {
			if (current !== request) return false;
			closeNow();
			return true;
		},
	};
}
