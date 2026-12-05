import {Ellipsis, Square} from 'lucide-react';
import * as React from 'react';
import {Icon} from '@/renderer/icons';
import type {
	TerminalAction,
	TerminalController,
} from '@/renderer/terminal-controller';
import {terminalFocusLease} from '@/renderer/terminal-focus';
import {type TerminalHandle, TerminalView} from '@/renderer/terminal-view';
import {Button, LoadingMark} from '@/renderer/ui';
import {useTerminalOutput} from '@/renderer/use-terminal';
import {latestLocalUrl} from '@/shared/local-url';
import type {TerminalSnapshot} from '@/shared/terminal';

type TerminalPanelProps = {
	snapshot: TerminalSnapshot | null;
	outputStart?: number;
	pending: boolean;
	loading: boolean;
	error: string | null;
	disabledReason: string | null;
	projectName: string;
	onAction(action: TerminalAction): Promise<boolean>;
	onData(data: string): void;
	onResize(cols: number, rows: number): void;
	onClose(): void;
	onOpenUrl(url: string): void;
};

export function LiveTerminalPanel({
	controller,
	projectId,
	...props
}: Omit<
	TerminalPanelProps,
	'snapshot' | 'outputStart' | 'pending' | 'loading' | 'error'
> & {controller: TerminalController | null; projectId: string}) {
	return (
		<TerminalPanel {...props} {...useTerminalOutput(controller, projectId)} />
	);
}

export function TerminalPanel({
	snapshot,
	outputStart = 0,
	pending,
	loading,
	error,
	disabledReason,
	projectName,
	onAction,
	onData,
	onResize,
	onClose,
	onOpenUrl,
}: TerminalPanelProps) {
	const view = React.useRef<TerminalHandle>(null);
	const returnFocus = React.useRef<HTMLButtonElement>(null);
	const optionsButton = React.useRef<HTMLButtonElement>(null);
	const options = React.useRef<HTMLDivElement>(null);
	const optionsId = React.useId();
	const [screenReader, setScreenReader] = React.useState(false);
	const [viewFailed, setViewFailed] = React.useState(false);
	const running = snapshot?.status === 'running';
	const busy = pending || loading || snapshot?.status === 'starting';
	const serverUrl = React.useMemo(
		() => latestLocalUrl(snapshot?.output ?? ''),
		[snapshot?.output],
	);
	const status = snapshot?.status ?? (loading ? 'loading' : 'unavailable');
	const runAction = (action: TerminalAction) => {
		if (action !== 'start') view.current?.resetFind();
		return onAction(action);
	};
	const run = async (action: TerminalAction, target: HTMLButtonElement) => {
		const focus = terminalFocusLease(document, target);
		try {
			if (
				(await runAction(action)) &&
				(action === 'start' || action === 'restart') &&
				focus.canReturn()
			)
				view.current?.focus();
		} finally {
			focus.dispose();
		}
	};
	return (
		<section className="terminal-panel" aria-label="your project terminal">
			<header className="terminal-toolbar">
				<Button
					ref={returnFocus}
					aria-label="focus your terminal"
					title="focus your terminal"
					onClick={() => view.current?.focus()}
				>
					<Icon name="terminal" size={15} /> Terminal
				</Button>
				<span
					className="terminal-identity"
					title={
						snapshot?.shell ? `${projectName} · ${snapshot.shell}` : projectName
					}
				>
					{projectName}
					{snapshot?.shell && ` · ${snapshot.shell.split(/[\\/]/u).at(-1)}`}
				</span>
				<span className="terminal-state" role="status">
					{status === 'starting' || status === 'loading' ? (
						<LoadingMark />
					) : running ? (
						'●'
					) : status === 'failed' ? (
						'✕'
					) : (
						'○'
					)}{' '}
					{status}
					{snapshot?.exitCode !== null && snapshot?.exitCode !== undefined
						? ` (${snapshot.exitCode})`
						: ''}
				</span>
				<div className="terminal-actions">
					{serverUrl && (
						<Button
							aria-label={`Preview ${new URL(serverUrl).host} in the browser`}
							title={`open ${serverUrl} in the browser`}
							onClick={() => onOpenUrl(serverUrl)}
						>
							Preview
						</Button>
					)}
					{!running && (
						<Button
							disabled={busy || !!disabledReason || !snapshot}
							onClick={event => {
								void run(
									status === 'exited' || status === 'failed'
										? 'restart'
										: 'start',
									event.currentTarget,
								);
							}}
						>
							{status === 'exited' || status === 'failed'
								? 'retry terminal'
								: 'start terminal'}
						</Button>
					)}
					<Button
						aria-label="stop"
						title="stop terminal"
						disabled={pending || loading || !snapshot || status === 'stopped'}
						onClick={() => {
							void runAction('stop');
						}}
					>
						<Square size={14} aria-hidden="true" />
					</Button>
					<Button
						ref={optionsButton}
						popoverTarget={optionsId}
						className="terminal-options-button"
						aria-label="terminal options"
						title="terminal options"
					>
						<Ellipsis size={16} aria-hidden="true" />
					</Button>
					<div
						id={optionsId}
						ref={options}
						popover="auto"
						className="terminal-options"
						role="group"
						aria-label="terminal options"
					>
						{running && (
							<Button
								disabled={busy || !!disabledReason}
								onClick={() => {
									options.current?.hidePopover();
									const target = optionsButton.current;
									if (target) {
										target.focus();
										void run('restart', target);
									}
								}}
							>
								Restart terminal
							</Button>
						)}
						<Button
							disabled={busy || !snapshot}
							onClick={() => {
								options.current?.hidePopover();
								optionsButton.current?.focus();
								void runAction('clear');
							}}
						>
							Clear output
						</Button>
						<Button
							aria-pressed={screenReader}
							onClick={() => setScreenReader(value => !value)}
						>
							Screen-reader mode {screenReader ? 'on' : 'off'}
						</Button>
					</div>
					<Button
						className="close-button"
						aria-label="close terminal panel"
						title="close terminal panel"
						onClick={onClose}
					>
						<Icon name="close" size={16} />
					</Button>
				</div>
			</header>
			<div className="terminal-session">
				{(error || snapshot?.reason || disabledReason || viewFailed) && (
					<p className="terminal-error" role="alert">
						{error ??
							snapshot?.reason ??
							disabledReason ??
							'The terminal view could not be loaded. Stop the terminal before retrying.'}
					</p>
				)}
				{snapshot?.truncated && (
					<p className="terminal-hint">Older output is no longer available.</p>
				)}
				<TerminalView
					ref={view}
					output={snapshot?.output ?? ''}
					outputStart={outputStart}
					running={running && !pending && !disabledReason && !viewFailed}
					screenReader={screenReader}
					onData={onData}
					onResize={onResize}
					onExit={() => returnFocus.current?.focus()}
					onFailure={() => setViewFailed(true)}
					onOpenUrl={onOpenUrl}
				/>
			</div>
			<p id="terminal-help" className="terminal-help">
				Ctrl+Shift+Tab leaves terminal focus
			</p>
		</section>
	);
}
