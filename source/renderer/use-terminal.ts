import {useEffect, useState, useSyncExternalStore} from 'react';
import {
	type TerminalAction,
	TerminalController,
} from '@/renderer/terminal-controller';

const noSubscription = () => () => {};
const nothing = () => null;

// The app reads only the status, so terminal output re-renders the panel alone.
export function useTerminal(projectId: string | null) {
	const [controller, setController] = useState<TerminalController | null>(null);
	useEffect(() => {
		const model = new TerminalController(window.desktop.terminal);
		setController(model);
		return () => {
			model.dispose();
			setController(current => (current === model ? null : current));
		};
	}, []);
	useEffect(() => {
		void controller?.select(projectId);
	}, [controller, projectId]);
	const status = useSyncExternalStore(
		controller?.subscribe ?? noSubscription,
		controller?.getStatus ?? nothing,
	);
	const current = status?.projectId === projectId ? status : null;
	return {
		controller,
		snapshot: current?.snapshot ?? null,
		loading: current?.loading ?? true,
		pending: current?.pending ?? false,
		error: current?.error ?? null,
		action: (action: TerminalAction) =>
			controller?.action(action) ?? Promise.resolve(false),
		write: (data: string) => {
			void controller?.write(data);
		},
		resize: (cols: number, rows: number) => {
			void controller?.resize(cols, rows);
		},
	};
}

export function useTerminalOutput(
	controller: TerminalController | null,
	projectId: string,
) {
	const state = useSyncExternalStore(
		controller?.subscribe ?? noSubscription,
		controller?.getState ?? nothing,
	);
	const current = state?.projectId === projectId ? state : null;
	return {
		snapshot: current?.snapshot ?? null,
		outputStart: current?.outputStart ?? 0,
		loading: current?.loading ?? true,
		pending: current?.pending ?? false,
		error: current?.error ?? null,
	};
}
