import type {Terminal} from '@xterm/xterm';
import * as React from 'react';
import {useTerminalShortcutPassthrough} from '@/renderer/overlays';
import {isRegionFocusKey} from '@/renderer/region-focus';
import {terminalFocusLease} from '@/renderer/terminal-focus';
import {terminalLinks} from '@/renderer/terminal-links';
import {TerminalOutput} from '@/renderer/terminal-output';
import {mirrorTerminalStyles} from '@/renderer/terminal-styles';

export interface TerminalHandle {
	focus(): void;
}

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
		[],
	);

	React.useEffect(() => {
		const element = host.current;
		if (!element) return;
		let disposed = false;
		let frame = 0;
		let resize: ResizeObserver | undefined;
		let theme: MutationObserver | undefined;
		let subscription: {dispose(): void} | undefined;
		let links: {dispose(): void} | undefined;
		let output: TerminalOutput | undefined;
		let unmirror: (() => void) | undefined;
		const initialise = async () => {
			await document.fonts.ready;
			const {Terminal} = await import('@xterm/xterm');
			if (disposed) return;
			const terminal = new Terminal({
				cols: 80,
				rows: 8,
				scrollback: 10_000,
				cursorBlink: false,
				fontWeight: 'normal',
				fontWeightBold: 'normal',
				allowProposedApi: false,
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
					background: color('surface-panel'),
					foreground: color('on-surface'),
					cursor: color('primary'),
					cursorAccent: color('surface-panel'),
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
			terminal.textarea?.setAttribute('aria-keyshortcuts', 'Control+Shift+Tab');
			terminal.attachCustomKeyEventHandler(event => {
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
			output = new TerminalOutput(terminal);
			sync.current = () => {
				terminal.options.disableStdin = !latest.current.running;
				terminal.options.screenReaderMode = latest.current.screenReader;
				output?.update(latest.current.output, latest.current.outputStart);
				fit();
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
			output?.dispose();
			unmirror?.();
			instance.current?.dispose();
			instance.current = null;
			sync.current = () => {};
		};
	}, []);
	React.useEffect(() => {
		sync.current();
	});
	return <div className="terminal-view terminal" ref={host} />;
}
