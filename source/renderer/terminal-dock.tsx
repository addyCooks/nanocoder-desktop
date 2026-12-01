import * as React from 'react';
import {
	type OpenCycleGate,
	shouldAutoStartTerminal,
} from '@/renderer/settings-controller';
import {TerminalPanel} from '@/renderer/terminal-panel';
import {type TerminalStore, useTerminal} from '@/renderer/use-terminal';

// The project terminal panel. It follows the terminal's state itself, so output renders
// this panel and nothing above it. Acting on the terminal ends the open's auto start.
export function TerminalDock({
	store,
	gate,
	projectId,
	projectName,
	disabledReason,
	onOpenUrl,
	onClose,
}: {
	store: TerminalStore;
	gate: OpenCycleGate;
	projectId: string;
	projectName: string;
	disabledReason: string | null;
	onOpenUrl(url: string): void;
	onClose(): void;
}) {
	const terminal = useTerminal(store, projectId);
	return (
		<TerminalPanel
			{...terminal}
			projectName={projectName}
			disabledReason={disabledReason}
			onAction={action => {
				gate.consume();
				return terminal.action(action);
			}}
			onData={terminal.write}
			onResize={terminal.resize}
			onOpenUrl={onOpenUrl}
			onClose={onClose}
		/>
	);
}

// Starts the shell once each time the terminal opens, when the setting asks for it and
// the project's terminal has loaded. It shows nothing and lives as long as the terminal is
// open, so the open's gate lives that long too, even while the project changes.
export function TerminalAutoStart({
	store,
	gate,
	projectId,
	settingsLoaded,
	autoStart,
	chatCovered,
	disabledReason,
}: {
	store: TerminalStore;
	gate: OpenCycleGate;
	projectId: string | null;
	settingsLoaded: boolean;
	autoStart: boolean;
	chatCovered: boolean;
	disabledReason: string | null;
}) {
	const terminal = useTerminal(store, projectId);
	const ready =
		!chatCovered &&
		settingsLoaded &&
		!terminal.loading &&
		terminal.snapshot !== null &&
		terminal.snapshot.projectId === projectId;
	const run = React.useRef(() => {});
	run.current = () => {
		if (
			shouldAutoStartTerminal({
				terminalOpen: true,
				autoStart,
				projectId,
				disabledReason: disabledReason ?? undefined,
				snapshot: terminal.snapshot,
				pending: terminal.pending,
				loading: terminal.loading,
			})
		)
			void terminal.action('start');
	};
	React.useEffect(() => {
		if (gate.claim(true, ready)) run.current();
	}, [gate, ready]);
	React.useEffect(
		() => () => {
			gate.claim(false, false);
		},
		[gate],
	);
	return null;
}
