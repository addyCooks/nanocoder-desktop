import type {ISearchResultChangeEvent} from '@xterm/addon-search';
import type {Terminal} from '@xterm/xterm';
import * as React from 'react';
import {FindBar} from '@/renderer/find-bar';
import {useTerminalShortcutPassthrough} from '@/renderer/overlays';
import {isRegionFocusKey} from '@/renderer/region-focus';
import {
	TerminalFind,
	terminalFindMatchLimit,
	terminalFindQueryLimit,
} from '@/renderer/terminal-find';
import {terminalFocusLease} from '@/renderer/terminal-focus';
import {terminalLinks} from '@/renderer/terminal-links';
import {TerminalOutput} from '@/renderer/terminal-output';
import {mirrorTerminalStyles} from '@/renderer/terminal-styles';
import {
	ariaKeyboardChord,
	FIND_SHORTCUT,
	matchesKeyboardChord,
} from '@/shared/keyboard';

export interface TerminalHandle {
	focus(): void;
	resetFind(): void;
}

const noResults: ISearchResultChangeEvent = {resultIndex: -1, resultCount: 0};

export function leavesTerminal(
	event: Pick<
		KeyboardEvent,
		'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'
	>,
): boolean {
	return (
		event.key === 'Tab' &&
		event.ctrlKey &&
		event.shiftKey &&
		!event.altKey &&
		!event.metaKey
	);
}

export function TerminalView(props: {
	ref: React.Ref<TerminalHandle>;
	output: string;
	outputStart: number;
	running: boolean;
	screenReader: boolean;
	onData(data: string): void;
	onResize(cols: number, rows: number): void;
	onExit(): void;
	onFailure(): void;
	onOpenUrl?(url: string): void;
}) {
	const host = React.useRef<HTMLDivElement>(null);
	const instance = React.useRef<Terminal | null>(null);
	const find = React.useRef<TerminalFind | null>(null);
	const findBar = React.useRef<HTMLDivElement>(null);
	const findInput = React.useRef<HTMLInputElement>(null);
	const [findOpen, setFindOpen] = React.useState(false);
	const [query, setQuery] = React.useState('');
	const [results, setResults] = React.useState(noResults);
	const resetFind = React.useCallback(() => {
		find.current?.clear();
		setFindOpen(false);
		setQuery('');
		setResults(noResults);
		if (findBar.current?.contains(document.activeElement))
			instance.current?.focus();
	}, []);
	const search = (query: string, direction: 'query' | 'next' | 'previous') => {
		if (instance.current?.buffer.active.type === 'normal')
			find.current?.search(query, direction);
	};
	React.useLayoutEffect(() => {
		if (findOpen) findInput.current?.focus();
	}, [findOpen]);
	const passthrough = useTerminalShortcutPassthrough();
	const latest = React.useRef({...props, passthrough});
	latest.current = {...props, passthrough};
	const focusPending = React.useRef<ReturnType<
		typeof terminalFocusLease
	> | null>(null);
	const sync = React.useRef<() => void>(() => {});
	React.useImperativeHandle(
		props.ref,
		() => ({
			resetFind,
			focus() {
				if (instance.current) instance.current.focus();
				else {
					focusPending.current?.dispose();
					focusPending.current = terminalFocusLease(
						document,
						document.activeElement ?? document.body,
					);
				}
			},
		}),
		[resetFind],
	);

	React.useEffect(() => {
		const element = host.current;
		if (!element) return;
		let disposed = false;
		let frame = 0;
		let resize: ResizeObserver | undefined;
		let theme: MutationObserver | undefined;
		let subscription: {dispose(): void} | undefined;
		let bufferChange: {dispose(): void} | undefined;
		let links: {dispose(): void} | undefined;
		let output: TerminalOutput | undefined;
		let unmirror: (() => void) | undefined;
		const initialise = async () => {
			await document.fonts.ready;
			const [{Terminal}, {SearchAddon}] = await Promise.all([
				import('@xterm/xterm'),
				import('@xterm/addon-search'),
			]);
			if (disposed) return;
			const terminal = new Terminal({
				cols: 80,
				rows: 8,
				scrollback: 10_000,
				cursorBlink: false,
				cursorStyle: 'block',
				cursorInactiveStyle: 'block',
				fontWeight: 'normal',
				fontWeightBold: 'normal',
				allowProposedApi: true, // SearchAddon uses registerDecoration.
				disableStdin: !latest.current.running,
				linkHandler: {activate() {}},
			});
			instance.current = terminal;
			const style = () => {
				const css = getComputedStyle(element);
				const color = (name: string) =>
					css.getPropertyValue(`--colors-${name}`).trim();
				terminal.options.fontFamily = css
					.getPropertyValue('--components-terminal-font-family')
					.trim();
				terminal.options.fontSize = Number.parseFloat(
					css.getPropertyValue('--components-terminal-font-size'),
				);
				terminal.options.lineHeight = Number.parseFloat(
					css.getPropertyValue('--components-terminal-line-height'),
				);
				terminal.options.theme = {
					background: color('surface'),
					foreground: color('on-surface'),
					cursor: color('on-surface'),
					cursorAccent: color('surface'),
					selectionBackground: color('primary-soft'),
					selectionForeground: color('on-surface'),
					black: color('on-surface-muted'),
					brightBlack: color('on-surface-muted'),
					red: color('error'),
					brightRed: color('error'),
					green: color('success'),
					brightGreen: color('success'),
					yellow: color('warning'),
					brightYellow: color('warning'),
					blue: color('primary'),
					brightBlue: color('primary'),
					magenta: color('heading'),
					brightMagenta: color('heading'),
					cyan: color('mention'),
					brightCyan: color('mention'),
					white: color('on-surface'),
					brightWhite: color('on-surface'),
				};
			};
			style();
			terminal.open(element);
			unmirror = mirrorTerminalStyles(element);
			find.current = new TerminalFind(
				() => {
					const addon = new SearchAddon({
						highlightLimit: terminalFindMatchLimit,
					});
					terminal.loadAddon(addon);
					return addon;
				},
				() => terminal.clearSelection(),
				{
					decorations: {
						matchBorder: 'var(--colors-on-surface-muted)',
						activeMatchBorder: 'var(--colors-primary)',
						matchOverviewRuler: 'transparent',
						activeMatchColorOverviewRuler: 'transparent',
					},
				},
				setResults,
			);
			bufferChange = terminal.buffer.onBufferChange(resetFind);
			links = terminal.registerLinkProvider({
				provideLinks(line, done) {
					const buffer = terminal.buffer.active;
					const found = terminalLinks(
						buffer.getLine(line - 1),
						buffer.getLine(line),
					).map(link => ({
						range: {
							start: {x: link.startX, y: line},
							end: {x: link.endX, y: line},
						},
						text: link.url,
						activate: () => latest.current.onOpenUrl?.(link.url),
					}));
					done(found.length > 0 ? found : undefined);
				},
			});
			terminal.textarea?.setAttribute('aria-label', 'your terminal input');
			terminal.textarea?.setAttribute('aria-describedby', 'terminal-help');
			const mac = navigator.platform.startsWith('Mac');
			terminal.textarea?.setAttribute(
				'aria-keyshortcuts',
				`Control+Shift+Tab ${ariaKeyboardChord(FIND_SHORTCUT, mac)}`,
			);
			terminal.attachCustomKeyEventHandler(event => {
				if (
					event.type === 'keydown' &&
					matchesKeyboardChord(FIND_SHORTCUT, event, mac) &&
					terminal.buffer.active.type === 'normal' &&
					element.ownerDocument.activeElement === terminal.textarea &&
					!element.ownerDocument.querySelector('dialog:modal')
				) {
					event.preventDefault();
					event.stopPropagation();
					if (!event.repeat) {
						setFindOpen(true);
						findInput.current?.focus();
						findInput.current?.select();
					}
					return false;
				}
				if (!leavesTerminal(event))
					return !isRegionFocusKey(event) && !latest.current.passthrough(event);
				if (event.type === 'keydown') {
					event.preventDefault();
					event.stopPropagation();
					latest.current.onExit();
				}
				return false;
			});
			subscription = terminal.onData(data => latest.current.onData(data));
			const fit = () => {
				const screen = element
					.querySelector('.xterm-screen')
					?.getBoundingClientRect();
				if (
					!screen?.width ||
					!screen.height ||
					!element.clientWidth ||
					!element.clientHeight
				)
					return;
				const cols = Math.max(
					2,
					Math.min(
						500,
						Math.floor(
							(element.clientWidth - 16) / (screen.width / terminal.cols),
						),
					),
				);
				const rows = Math.max(
					2,
					Math.min(
						500,
						Math.floor(element.clientHeight / (screen.height / terminal.rows)),
					),
				);
				if (cols !== terminal.cols || rows !== terminal.rows)
					terminal.resize(cols, rows);
				latest.current.onResize(cols, rows);
			};
			output = new TerminalOutput(terminal, resetFind);
			sync.current = () => {
				terminal.options.disableStdin = !latest.current.running;
				terminal.options.screenReaderMode = latest.current.screenReader;
				fit();
				output?.update(latest.current.output, latest.current.outputStart);
			};
			resize = new ResizeObserver(() => {
				cancelAnimationFrame(frame);
				frame = requestAnimationFrame(fit);
			});
			resize.observe(element);
			theme = new MutationObserver(() => {
				style();
				fit();
			});
			theme.observe(document.documentElement, {
				attributes: true,
				attributeFilter: ['data-theme', 'data-code-font'],
			});
			sync.current();
			if (focusPending.current?.canReturn()) terminal.focus();
			focusPending.current?.dispose();
			focusPending.current = null;
		};
		void initialise().catch(() => {
			if (!disposed) latest.current.onFailure();
		});
		return () => {
			disposed = true;
			focusPending.current?.dispose();
			focusPending.current = null;
			cancelAnimationFrame(frame);
			resize?.disconnect();
			theme?.disconnect();
			links?.dispose();
			subscription?.dispose();
			bufferChange?.dispose();
			output?.dispose();
			find.current?.clear();
			find.current = null;
			unmirror?.();
			instance.current?.dispose();
			instance.current = null;
			sync.current = () => {};
		};
	}, [resetFind]);
	React.useEffect(() => {
		sync.current();
	});
	return (
		<>
			{findOpen && (
				<div className="terminal-find" ref={findBar}>
					<FindBar
						open
						query={query}
						activeIndex={results.resultIndex}
						total={results.resultCount}
						totalIsCapped={results.resultCount === terminalFindMatchLimit}
						scopeLabel="terminal scrollback"
						hostLabel="find in terminal"
						inputRef={findInput}
						maxLength={terminalFindQueryLimit}
						onQueryChange={value => {
							const next = value.slice(0, terminalFindQueryLimit);
							setQuery(next);
							if (!next) setResults(noResults);
							search(next, 'query');
						}}
						onNext={() => search(query, 'next')}
						onPrevious={() => search(query, 'previous')}
						onClose={resetFind}
					/>
				</div>
			)}
			<div className="terminal-view terminal" ref={host} />
		</>
	);
}
