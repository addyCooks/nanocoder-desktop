import {useEffect, useState, useSyncExternalStore} from 'react';
import {
	type TerminalAction,
	TerminalController,
	type TerminalState,
} from '@/renderer/terminal-controller';
import type {TerminalApi} from '@/shared/terminal';

// The terminal's state lives here, outside any component, so the workspace that owns the
// store does not render again for every chunk of output. A component that shows the
// terminal subscribes with `useTerminal`; one that does not only keeps the store alive.
export function createTerminalStore(bridge: TerminalApi) {
	let controller: TerminalController | null = null;
	let state: TerminalState | null = null;
	const listeners = new Set<() => void>();
	return {
		// Starts following the terminal. The returned function stops it.
		connect() {
			const model = new TerminalController(bridge, next => {
				state = next;
				for (const listener of listeners) listener();
			});
			controller = model;
			return () => {
				model.dispose();
				if (controller === model) controller = null;
			};
		},
		controller: () => controller,
		snapshot: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

export type TerminalStore = ReturnType<typeof createTerminalStore>;

// Keeps the terminal of the open project followed, without subscribing to its state.
export function useTerminalStore(projectId: string | null): TerminalStore {
	const [store] = useState(() => createTerminalStore(window.desktop.terminal));
	useEffect(() => store.connect(), [store]);
	useEffect(() => {
		void store.controller()?.select(projectId);
	}, [store, projectId]);
	return store;
}

export function useTerminal(store: TerminalStore, projectId: string | null) {
	const state = useSyncExternalStore(
		store.subscribe,
		store.snapshot,
		store.snapshot,
	);
	return {
		snapshot: state?.projectId === projectId ? state.snapshot : null,
		outputStart: state?.projectId === projectId ? state.outputStart : 0,
		loading: state?.projectId === projectId ? state.loading : true,
		pending: state?.projectId === projectId ? state.pending : false,
		error: state?.projectId === projectId ? state.error : null,
		action: (action: TerminalAction) =>
			store.controller()?.action(action) ?? Promise.resolve(false),
		write: (data: string) => {
			void store.controller()?.write(data);
		},
		resize: (cols: number, rows: number) => {
			void store.controller()?.resize(cols, rows);
		},
	};
}
