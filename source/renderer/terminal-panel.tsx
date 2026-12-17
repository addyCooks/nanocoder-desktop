import {Ellipsis, Square} from 'lucide-react';
import * as React from 'react';
import {Dropdown} from '@/renderer/dropdown';
import {Icon} from '@/renderer/icons';
import {shouldAutoStartTerminal} from '@/renderer/settings-controller';
import type {
	TerminalAction,
	TerminalController,
} from '@/renderer/terminal-controller';
import {terminalFocusLease} from '@/renderer/terminal-focus';
import {type TerminalHandle, TerminalView} from '@/renderer/terminal-view';
import {Button, LoadingMark} from '@/renderer/ui';
import {useOncePerOpen} from '@/renderer/use-settings';
import {useTerminalOutput} from '@/renderer/use-terminal';
import {latestLocalUrl} from '@/shared/local-url';
import type {TerminalSnapshot} from '@/shared/terminal';

import {
	connectionArgs,
	type TerminalConnection,
	terminalConnection,
} from '@/shared/terminal-connection';

function RemoteShell({
	connect,
}: {
	connect: (connection: TerminalConnection) => void;
}) {
	const [kind, setKind] = React.useState<TerminalConnection['kind']>('ssh');
	const [target, setTarget] = React.useState('');
	const connection = terminalConnection.safeParse({kind, target});
	return (
		<details className="terminal-connection">
			<summary>
				<Icon name="terminal" size={15} />
				Remote shell
				<Icon name="expand" size={14} />
			</summary>
			<div className="terminal-kind">
				Connection
				<Dropdown
					aria-label="Connection"
					value={kind}
					options={[
						{value: 'ssh', label: 'SSH'},
						{value: 'docker', label: 'Docker'},
					]}
					onChange={value => {
						if (value === kind) return;
						setKind(value === 'ssh' ? 'ssh' : 'docker');
						setTarget('');
					}}
				/>
			</div>
			<label>
				{kind === 'ssh' ? 'Host or user@host' : 'Running container name or ID'}
				<input
					aria-invalid={!!target && !connection.success}
					value={target}
					maxLength={255}
					autoComplete="off"
					spellCheck={false}
					onChange={event => setTarget(event.currentTarget.value)}
				/>
			</label>
			<p>Only this terminal connects. Files and chat stay local.</p>
			<div role="status">
				{connection.success ? (
					<code>{[kind, ...connectionArgs(connection.data)].join(' ')}</code>
				) : target ? (
					'Enter a single target without spaces, passwords or options.'
				) : null}
			</div>
			<Button
				disabled={!connection.success}
				onClick={() => {
					if (connection.success) connect(connection.data);
				}}
			>
				Connect
			</Button>
		</details>
	);
}

type TerminalPanelProps = {
	active?: boolean;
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
	onOpenUrl(url: string): void;
};

export function LiveTerminalPanel({
	controller,
	projectId,
	autoStart,
	...props
}: Omit<
	TerminalPanelProps,
	'snapshot' | 'outputStart' | 'pending' | 'loading' | 'error'
> & {
	controller: TerminalController | null;
	projectId: string;
	autoStart: boolean | undefined;
}) {
	const state = useTerminalOutput(controller, projectId);
	const [measured, setMeasured] = React.useState(false);
	const cycle = useOncePerOpen({
		open: props.active ?? true,
		ready:
			measured &&
			autoStart !== undefined &&
			!state.loading &&
			!state.pending &&
			!!state.snapshot &&
			!props.disabledReason,
		run: () => {
			if (
				shouldAutoStartTerminal({
					terminalOpen: true,
					autoStart: !!autoStart,
					projectId,
					disabledReason: props.disabledReason ?? undefined,
					snapshot: state.snapshot,
					pending: state.pending,
					loading: state.loading,
				})
			)
				void props.onAction('start');
		},
	});
	return (
		<TerminalPanel
			{...props}
			{...state}
			onResize={(cols, rows) => {
				if (!state.snapshot || props.disabledReason) return;
				props.onResize(cols, rows);
				setMeasured(true);
			}}
			onAction={action => {
				cycle.consume();
				return props.onAction(action);
			}}
		/>
	);
}

export function TerminalPanel({
	active = true,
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
	onOpenUrl,
}: TerminalPanelProps) {
	const view = React.useRef<TerminalHandle>(null);
	React.useEffect(() => {
		if (!active) view.current?.resetFind();
	}, [active]);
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
				(typeof action === 'object' ||
					action === 'start' ||
					action === 'restart') &&
				focus.canReturn()
			)
				view.current?.focus();
		} finally {
			focus.dispose();
		}
	};
	return (
		<section className="terminal-panel" aria-label="your project terminal">
			<header
				className="terminal-toolbar"
				data-compact={running}
				data-preview={running && !!serverUrl}
			>
				<Button
					ref={returnFocus}
					aria-label="focus your terminal"
					title="focus your terminal"
					onClick={() => view.current?.focus()}
				>
					<Icon name="terminal" size={15} />
				</Button>
				<span
					className={running ? 'sr-only' : 'terminal-identity'}
					title={
						snapshot?.shell ? `${projectName} · ${snapshot.shell}` : projectName
					}
				>
					{projectName}
					{snapshot?.shell && ` · ${snapshot.shell.split(/[\\/]/u).at(-1)}`}
				</span>
				<span
					className={running ? 'terminal-state sr-only' : 'terminal-state'}
					data-running={running}
					role="status"
				>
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
					{!running && !busy && (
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
						{snapshot && !running && !busy && !disabledReason && (
							<RemoteShell
								key={snapshot.projectId}
								connect={connection => {
									options.current?.hidePopover();
									const target = optionsButton.current;
									if (target) {
										target.focus();
										void run(connection, target);
									}
								}}
							/>
						)}
						{running && (
							<div className="terminal-info">
								{projectName} · {snapshot?.shell?.split(/[\\/]/u).at(-1)} ·
								running
							</div>
						)}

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
						<Button
							aria-label="stop"
							title="stop terminal"
							disabled={pending || loading || !snapshot || status === 'stopped'}
							onClick={() => {
								options.current?.hidePopover();
								optionsButton.current?.focus();
								void runAction('stop');
							}}
						>
							<Square size={14} aria-hidden="true" /> Stop terminal
						</Button>
					</div>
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
			<p id="terminal-help" className="sr-only">
				Ctrl+Shift+Tab leaves terminal focus
			</p>
		</section>
	);
}
