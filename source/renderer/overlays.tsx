import * as React from 'react';
import {
	createContext,
	type Ref,
	useCallback,
	useContext,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import {DialogShell} from '@/renderer/dialog-shell';
import {Icon} from '@/renderer/icons';
import {
	commandModifier,
	type DialogApi,
	type DialogRequest,
	dialogLabel,
	filterPalette,
	focusReturn,
	keyHint,
	moveSelection,
	type OverlayRequest,
	overlayRules,
	type PaletteAction,
	type PaletteThread,
	runAction,
	shouldHandleUndoShortcut,
	type Toast,
	toastQueue,
	type UndoAction,
	type UndoToast,
	undoToastQueue,
} from '@/renderer/overlay-model';
import {ShortcutsList} from '@/renderer/shortcuts-list';
import {
	describeTheme,
	type EffectiveTheme,
	nextToggleTheme,
	type ThemeChoice,
} from '@/renderer/theme';
import {Button} from '@/renderer/ui';

export interface OverlayHandle {
	// The opener is the element focus returns to after the last dialog closes.
	open(request: OverlayRequest, opener?: HTMLElement | null): void;
	close(): void;
	closeIf(request: OverlayRequest): void;
	notify(message: string): void;
	notifyUndo(action: UndoAction): void;
	selectTheme(theme: ThemeChoice): Promise<boolean>;
}

const OverlayContext = createContext<{
	open(request: OverlayRequest): void;
	shortcut: string;
	theme: EffectiveTheme;
	themeChoice: ThemeChoice;
	toggleTheme(): void;
} | null>(null);

export function ThemeButton() {
	const overlays = useContext(OverlayContext);
	if (!overlays) return null;
	const next = nextToggleTheme(overlays.theme);
	const title =
		overlays.themeChoice === 'system'
			? `theme: ${describeTheme(overlays.themeChoice, overlays.theme)} · switch to ${next} theme`
			: `switch to ${next} theme`;
	return (
		<Button
			className="theme-toggle"
			aria-label={`switch to ${next} theme`}
			title={title}
			data-theme-choice={overlays.themeChoice}
			onClick={overlays.toggleTheme}
		>
			<Icon name={next === 'light' ? 'sun' : 'moon'} size={16} />
		</Button>
	);
}

export function PaletteButton() {
	const overlays = useContext(OverlayContext);
	if (!overlays) return null;
	return (
		<Button
			aria-label="command palette"
			aria-haspopup="dialog"
			onClick={() => overlays.open('palette')}
		>
			<kbd>{overlays.shortcut}</kbd>
		</Button>
	);
}

function Notifications({
	active,
	toast,
	undoToasts,
	onUndo,
	error,
	pendingApprovalCount = 0,
}: {
	active: boolean;
	toast: Toast | null;
	undoToasts: UndoToast[];
	onUndo(toast: UndoToast): void;
	error: string;
	pendingApprovalCount?: number;
}) {
	return (
		<div
			className="toast-region"
			role="status"
			aria-label="notification"
			aria-live={active ? 'polite' : 'off'}
			aria-hidden={!active}
			aria-atomic="true"
		>
			<span className="overlay-approval-announcement">
				{active && pendingApprovalCount > 0
					? `approval required · ${pendingApprovalCount} waiting`
					: ''}
			</span>
			{active && error && <p className="overlay-error">{error}</p>}
			{active && toast && (
				<div
					key={toast.id}
					className="overlay-toast"
					data-exiting={toast.exiting}
				>
					{toast.message}
				</div>
			)}
			{active && undoToasts.length > 0 && (
				<div className="overlay-undo-list">
					{undoToasts.map(item => (
						<UndoNotice key={item.id} item={item} onUndo={onUndo} />
					))}
				</div>
			)}
		</div>
	);
}

export function UndoNotice({
	item,
	onUndo,
}: {
	item: UndoToast;
	onUndo(item: UndoToast): void;
}) {
	return (
		<div className="overlay-undo-toast">
			<span>{item.message}</span>
			{item.error && <span className="overlay-error">{item.error}</span>}
			<Button
				className="overlay-undo-button"
				aria-label={`undo: ${item.message}`}
				disabled={item.undoing}
				onMouseDown={event => event.preventDefault()}
				onClick={() => onUndo(item)}
			>
				{item.undoing ? 'undoing…' : 'undo'}
			</Button>
		</div>
	);
}

const notificationClock = {
	now: Date.now,
	schedule(callback: () => void, delay: number) {
		const timer = window.setTimeout(callback, delay);
		return () => window.clearTimeout(timer);
	},
};

export function OverlayProvider({
	ref,
	actions,
	threads = [],
	undoProjectId = null,
	pendingApprovalCount = 0,
	themeChoice = 'dark',
	effectiveTheme = 'dark',
	onSelectTheme,
	canClose = () => true,
	onClosed,
	onOpenChange,
	onFind,
	onQuickOpen,
	renderDialog,
	children,
}: {
	ref?: Ref<OverlayHandle>;
	actions: PaletteAction[];
	threads?: PaletteThread[];
	undoProjectId?: string | null;
	pendingApprovalCount?: number;
	themeChoice?: ThemeChoice;
	effectiveTheme?: EffectiveTheme;
	onSelectTheme?(theme: ThemeChoice): Promise<EffectiveTheme | null>;
	// A dismissal or replacement is refused when this returns false; the dialog stays open.
	canClose?(request: OverlayRequest): boolean;
	onClosed?(request: OverlayRequest): void;
	onOpenChange?(open: boolean): void;
	// Returns true when it took the find shortcut, which then keeps its default.
	onFind?(event: KeyboardEvent, dialogOpen: boolean): boolean;
	// Returns true when it took the quick-open shortcut, leaving terminal input untouched otherwise.
	onQuickOpen?(event: KeyboardEvent, dialogOpen: boolean): boolean;
	renderDialog(request: DialogRequest, api: DialogApi): React.ReactNode;
	children: React.ReactNode;
}) {
	const [current, setCurrent] = useState<OverlayRequest | null>(null);
	const [query, setQuery] = useState('');
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [toast, setToast] = useState<Toast | null>(null);
	const [undoToasts, setUndoToasts] = useState<UndoToast[]>([]);
	const [themeError, setThemeError] = useState('');
	const dialog = useRef<HTMLDialogElement>(null);
	const latestHooks = useRef({
		canClose,
		onClosed,
		onOpenChange,
		onFind,
		onQuickOpen,
		onSelectTheme,
	});
	const returnFocus = useRef<(() => void) | null>(null);
	const closingFocus = useRef<Element | null>(null);
	const notifications = useRef<ReturnType<typeof toastQueue> | null>(null);
	const undoNotifications = useRef<ReturnType<typeof undoToastQueue> | null>(
		null,
	);
	const latestActions = useRef(actions);
	const [rules] = useState(() =>
		overlayRules({
			canClose: request => latestHooks.current.canClose(request),
			hide() {
				dialog.current?.close();
				const active = document.activeElement;
				closingFocus.current = active;
				// Do not expose native-restored editor focus before close has settled.
				if (
					active instanceof HTMLTextAreaElement ||
					(active instanceof HTMLInputElement &&
						active.selectionStart !== null) ||
					(active instanceof HTMLElement && active.isContentEditable)
				)
					active.blur();
			},
			onClosed: request => latestHooks.current.onClosed?.(request),
		}),
	);
	const mac = navigator.platform.startsWith('Mac');
	const shortcut = `${commandModifier(navigator.platform)}K`;
	const opened = current !== null;

	useEffect(() => {
		const queue = toastQueue(notificationClock, setToast);
		notifications.current = queue;
		return () => queue.dispose();
	}, []);

	useLayoutEffect(() => {
		setUndoToasts(current => (current.length ? [] : current));
		if (undoProjectId === null) return;
		const queue = undoToastQueue(notificationClock, setUndoToasts, () =>
			notifications.current?.push('could not undo.'),
		);
		undoNotifications.current = queue;
		return () => {
			queue.dispose();
			undoNotifications.current = null;
		};
	}, [undoProjectId]);

	const activeThemeRef = useRef(effectiveTheme);
	activeThemeRef.current = effectiveTheme;
	const activeThemeChoiceRef = useRef(themeChoice);
	activeThemeChoiceRef.current = themeChoice;
	const [paletteThemeOverride, setPaletteThemeOverride] = useState<{
		forTheme: EffectiveTheme;
		domTheme: EffectiveTheme;
	} | null>(null);

	useEffect(() => {
		if (current !== 'palette' || activeThemeChoiceRef.current === 'system') {
			setPaletteThemeOverride(null);
			return;
		}
		const domTheme = document.documentElement.dataset.theme;
		const currentEffective = activeThemeRef.current;
		if (
			(domTheme === 'light' || domTheme === 'dark') &&
			domTheme !== currentEffective
		) {
			setPaletteThemeOverride({forTheme: currentEffective, domTheme});
		} else {
			setPaletteThemeOverride(null);
		}
	}, [current]);

	const notify = useCallback((message: string) => {
		notifications.current?.push(message);
	}, []);
	const notifyUndo = useCallback((action: UndoAction) => {
		undoNotifications.current?.push(action);
	}, []);
	const runUndo = useCallback((item: UndoToast) => {
		if (undoNotifications.current?.hasEligible())
			void undoNotifications.current.undo(item.id);
	}, []);

	// Only the first opener is kept, so a dialog that replaces another still returns focus to the original.
	const open = useCallback(
		(request: OverlayRequest, opener?: HTMLElement | null) => {
			if (!rules.open(request)) return;
			if (!dialog.current?.open) {
				const target = opener === undefined ? document.activeElement : opener;
				returnFocus.current = focusReturn(
					target instanceof HTMLElement ? target : null,
					document.querySelector<HTMLButtonElement>(
						'[aria-label="command palette"]',
					) ?? document.body,
				);
			}
			setQuery('');
			setSelectedId(null);
			setCurrent(request);
		},
		[rules],
	);

	const close = useCallback(() => {
		if (rules.close()) setCurrent(null);
	}, [rules]);

	const closeIf = useCallback(
		(request: OverlayRequest) => {
			if (rules.closeIf(request)) setCurrent(null);
		},
		[rules],
	);

	const api = useMemo<DialogApi>(() => ({open, close}), [open, close]);
	const toggleTheme = useRef(() => {});
	const selectThemeRef = useRef<(theme: ThemeChoice) => Promise<boolean>>(
		async () => false,
	);
	const selectTheme = useCallback(
		(theme: ThemeChoice) => selectThemeRef.current(theme),
		[],
	);
	const context = useMemo(
		() => ({
			open,
			shortcut,
			theme: effectiveTheme,
			themeChoice,
			toggleTheme: () => toggleTheme.current(),
		}),
		[open, shortcut, effectiveTheme, themeChoice],
	);
	useImperativeHandle(
		ref,
		() => ({open, close, closeIf, notify, notifyUndo, selectTheme}),
		[open, close, closeIf, notify, notifyUndo, selectTheme],
	);

	useLayoutEffect(() => {
		latestActions.current = actions;
		latestHooks.current = {
			canClose,
			onClosed,
			onOpenChange,
			onFind,
			onQuickOpen,
			onSelectTheme,
		};
	});

	useLayoutEffect(() => {
		if (opened && !dialog.current?.open) dialog.current?.showModal();
	}, [opened]);

	useLayoutEffect(() => {
		latestHooks.current.onOpenChange?.(opened);
	}, [opened]);

	useLayoutEffect(() => {
		if (current === null) return;
		const target =
			dialog.current?.querySelector<HTMLElement>('[data-autofocus]') ??
			dialog.current?.querySelector<HTMLElement>('button');
		target?.focus();
	}, [current]);

	const runNewThread = useCallback(() => {
		const action = latestActions.current.find(item => item.id === 'thread-new');
		if (!action) return;
		if (action.disabledReason) notify(action.disabledReason);
		else runAction(action);
	}, [notify]);

	useEffect(() => {
		const isComposerInput = (target: EventTarget | null) =>
			target instanceof HTMLTextAreaElement && !!target.closest('.composer');
		const input = (event: Event) => {
			if (isComposerInput(event.target))
				undoNotifications.current?.releaseShortcut();
		};
		const keydown = (event: KeyboardEvent) => {
			const composer = isComposerInput(event.target);
			const modifier = mac ? event.metaKey : event.ctrlKey;
			const key = event.key.toLowerCase();
			const undoChord =
				modifier && !event.altKey && !event.shiftKey && key === 'z';
			if (
				composer &&
				!undoChord &&
				!['alt', 'control', 'meta', 'shift'].includes(key)
			)
				undoNotifications.current?.releaseShortcut();
			if (event.defaultPrevented || event.isComposing || event.keyCode === 229)
				return;
			if (event.key === 'Escape' && dialog.current?.open) {
				event.preventDefault();
				close();
				return;
			}
			const target = event.target;
			const typing =
				target instanceof HTMLElement &&
				(target.isContentEditable ||
					!!target.closest('input, textarea, select, [role="textbox"]'));
			if (
				!event.repeat &&
				shouldHandleUndoShortcut({
					modifier,
					alt: event.altKey,
					shift: event.shiftKey,
					key,
					dialogOpen:
						undoChord && document.querySelector('dialog:modal') !== null,
					typing: typing && !composer,
				}) &&
				undoNotifications.current?.hasShortcut()
			) {
				event.preventDefault();
				void undoNotifications.current.undoLatest();
			} else if (modifier && !event.altKey && !event.shiftKey && key === 'k') {
				event.preventDefault();
				open('palette');
			} else if (modifier && !event.altKey && !event.shiftKey && key === 'n') {
				event.preventDefault();
				if (!dialog.current?.open) runNewThread();
			} else if (modifier && !event.altKey && !event.shiftKey && key === 'f') {
				if (latestHooks.current.onFind?.(event, dialog.current?.open === true))
					event.preventDefault();
			} else if (modifier && !event.altKey && !event.shiftKey && key === 'p') {
				if (
					latestHooks.current.onQuickOpen?.(
						event,
						dialog.current?.open === true,
					)
				)
					event.preventDefault();
			} else if (
				event.key === '?' &&
				!typing &&
				!event.metaKey &&
				!event.ctrlKey &&
				!event.altKey
			) {
				event.preventDefault();
				open('shortcuts');
			}
		};
		document.addEventListener('keydown', keydown);
		document.addEventListener('input', input);
		return () => {
			document.removeEventListener('keydown', keydown);
			document.removeEventListener('input', input);
		};
	}, [close, mac, open, runNewThread]);

	const changeTheme = async (theme: ThemeChoice): Promise<boolean> => {
		setThemeError('');
		const resolved = (await latestHooks.current.onSelectTheme?.(theme)) ?? null;
		if (!resolved) {
			setThemeError('theme could not be saved. try again.');
			notifications.current?.push('theme could not be saved. try again.');
			return false;
		}
		notifications.current?.push(
			theme === 'system'
				? `switched to system theme (${resolved})`
				: `switched to ${theme} theme`,
		);
		return true;
	};
	selectThemeRef.current = changeTheme;
	const paletteEffectiveTheme =
		paletteThemeOverride && paletteThemeOverride.forTheme === effectiveTheme
			? paletteThemeOverride.domTheme
			: effectiveTheme;
	const nextTheme = nextToggleTheme(paletteEffectiveTheme);
	toggleTheme.current = () => {
		void changeTheme(nextToggleTheme(effectiveTheme));
	};
	const commands: PaletteAction[] = [
		...actions,
		{
			id: `theme-${nextTheme}`,
			label:
				themeChoice === 'system'
					? `switch to ${nextTheme} theme (currently ${describeTheme(themeChoice, paletteEffectiveTheme)})`
					: `switch to ${nextTheme} theme`,
			glyph: '◐',
			keywords: 'appearance colour',
			run: () => {
				void changeTheme(nextTheme);
			},
		},
		{
			id: 'shortcuts',
			label: 'keyboard shortcuts',
			glyph: '?',
			shortcut: '?',
			opensDialog: true,
			run: () => open('shortcuts'),
		},
	];
	const groups = filterPalette(commands, threads, query);
	const filtered = groups.flatMap(group => group.results);
	const resultKey = (result: (typeof filtered)[number]) =>
		`${result.kind}-${result.id}`;
	const selectedIndex = selectedId
		? filtered.findIndex(result => resultKey(result) === selectedId)
		: -1;
	const index = moveSelection(selectedIndex, 0, filtered.length);
	const activeResultId = filtered[index] ? resultKey(filtered[index]) : null;
	useLayoutEffect(() => {
		if (current === 'palette' && selectedId !== activeResultId)
			setSelectedId(activeResultId);
	}, [current, selectedId, activeResultId]);
	useLayoutEffect(() => {
		if (current === 'palette' && activeResultId)
			document
				.getElementById(`palette-option-${activeResultId}`)
				?.scrollIntoView({block: 'nearest'});
	}, [current, activeResultId]);
	const execute = (action: PaletteAction | undefined) => {
		if (!action || action.disabledReason) return;
		runAction(action);
		if (!action.opensDialog) closeIf('palette');
	};

	return (
		<OverlayContext value={context}>
			{children}
			<dialog
				ref={dialog}
				className="overlay-dialog"
				aria-label={current ? dialogLabel(current) : 'command palette'}
				onClose={() => {
					if (dialog.current?.open) return;
					const restore = returnFocus.current;
					returnFocus.current = null;
					const active = document.activeElement;
					if (
						active !== document.body &&
						active !== closingFocus.current &&
						!dialog.current?.contains(active)
					)
						return;
					restore?.();
				}}
				onCancel={event => {
					event.preventDefault();
					close();
				}}
				onClick={event => {
					if (event.target === dialog.current) close();
				}}
				onKeyDown={event => {
					if (
						event.nativeEvent.isComposing ||
						event.nativeEvent.keyCode === 229
					)
						return;
					if (event.key === 'Escape') {
						event.preventDefault();
						close();
					}
				}}
			>
				{current === 'palette' && (
					<DialogShell
						title="command palette"
						closeLabel="close command palette"
						onClose={close}
						className="dialog-shell--palette"
					>
						<div className="palette-search">
							<input
								data-autofocus
								role="combobox"
								aria-label="find a thread or action"
								aria-expanded={filtered.length > 0}
								aria-autocomplete="list"
								aria-controls={filtered.length ? 'palette-results' : undefined}
								aria-activedescendant={
									activeResultId
										? `palette-option-${activeResultId}`
										: undefined
								}
								value={query}
								placeholder="find a thread or action…"
								onChange={event => {
									setQuery(event.target.value);
									setSelectedId(null);
								}}
								onKeyDown={event => {
									if (
										event.nativeEvent.isComposing ||
										event.nativeEvent.keyCode === 229
									)
										return;
									if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
										event.preventDefault();
										const next = moveSelection(
											index,
											event.key === 'ArrowDown' ? 1 : -1,
											filtered.length,
										);
										setSelectedId(
											filtered[next] ? resultKey(filtered[next]) : null,
										);
									} else if (event.key === 'Enter') {
										event.preventDefault();
										execute(filtered[index]);
									}
								}}
							/>
						</div>
						{filtered.length ? (
							<div
								id="palette-results"
								role="listbox"
								aria-label="matching threads and actions"
								className="palette-results"
							>
								{groups.map(group => (
									<div
										key={group.id}
										role={query.trim() ? 'group' : undefined}
										aria-labelledby={
											query.trim() ? `palette-group-${group.id}` : undefined
										}
										className="palette-group"
									>
										{query.trim() && (
											<div
												id={`palette-group-${group.id}`}
												role="presentation"
												className="palette-group-heading"
											>
												{group.label}
											</div>
										)}
										{group.results.map(result => {
											return (
												<div
													key={resultKey(result)}
													id={`palette-option-${resultKey(result)}`}
													role="option"
													tabIndex={-1}
													aria-selected={resultKey(result) === activeResultId}
													aria-current={
														result.kind === 'thread' && result.current
															? 'true'
															: undefined
													}
													aria-disabled={!!result.disabledReason}
													className="palette-option"
													onPointerMove={() => setSelectedId(resultKey(result))}
													onMouseDown={event => event.preventDefault()}
													onClick={() => execute(result)}
													onKeyDown={event => {
														if (event.key === 'Enter') execute(result);
													}}
												>
													<span aria-hidden="true">{result.glyph}</span>
													<span className="palette-label">
														{result.label}
														{result.kind === 'thread' && result.current && (
															<span className="palette-current">
																{' '}
																· current thread
															</span>
														)}
														{result.disabledReason && (
															<span className="palette-reason">
																{' '}
																· unavailable: {result.disabledReason}
															</span>
														)}
													</span>
													{result.shortcut && <kbd>{result.shortcut}</kbd>}
												</div>
											);
										})}
									</div>
								))}
							</div>
						) : (
							<p className="palette-empty" role="status">
								no threads or actions found. try a different search.
							</p>
						)}
						<p className="overlay-hint">
							{keyHint('↑↓ move · ↵ choose · esc close')}
						</p>
					</DialogShell>
				)}
				{current === 'shortcuts' && (
					<DialogShell
						title="keyboard shortcuts"
						closeLabel="close keyboard shortcuts"
						onClose={close}
						footer={<Button onClick={close}>close</Button>}
					>
						<ShortcutsList mac={mac} />
					</DialogShell>
				)}
				{current !== null &&
					current !== 'palette' &&
					current !== 'shortcuts' &&
					renderDialog(current, api)}
				<div data-stream-announcement-host="modal" />
				<Notifications
					active={opened}
					toast={toast}
					undoToasts={undoToasts}
					onUndo={runUndo}
					error={themeError}
					pendingApprovalCount={pendingApprovalCount}
				/>
			</dialog>
			<Notifications
				active={!opened}
				toast={toast}
				undoToasts={undoToasts}
				onUndo={runUndo}
				error={themeError}
			/>
		</OverlayContext>
	);
}
