import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react';
import {
	emptyFilesState,
	FilesController,
	flattenTree,
} from '@/renderer/files-controller';

const noSubscription = () => () => {};
const idle = emptyFilesState(null);

// The app holds the controller and its actions but not the tree, so listing,
// expanding and previewing re-render the workbench alone.
export function useFiles(projectId: string | null, enabled: boolean) {
	const [model, setModel] = useState<FilesController | null>(null);
	const controller = useRef<FilesController | null>(null);
	useEffect(() => {
		const next = new FilesController(
			window.desktop.files,
			() => {},
			path =>
				window.confirm(
					`${path.split('/').at(-1) ?? path} has unsaved changes. Discard them?`,
				),
		);
		controller.current = next;
		setModel(next);
		return () => {
			next.dispose();
			controller.current = null;
			setModel(current => (current === next ? null : current));
		};
	}, []);
	useEffect(() => {
		controller.current?.select(enabled ? projectId : null);
	}, [projectId, enabled]);
	return {
		controller: model,
		toggle: useCallback((path: string) => controller.current?.toggle(path), []),
		focus: useCallback(
			(path: string | null) => controller.current?.focus(path),
			[],
		),
		open: useCallback((path: string, line?: number) => {
			void controller.current?.open(path, line);
		}, []),
		openInProject: useCallback(
			(targetProjectId: string, path: string, line?: number) => {
				void controller.current?.openInProject(targetProjectId, path, line);
			},
			[],
		),
		closePreview: useCallback(
			() => controller.current?.closePreview() ?? true,
			[],
		),
		edit: useCallback((dirty: boolean) => controller.current?.edit(dirty), []),
		save: useCallback(
			(text: string) =>
				controller.current?.save(text) ?? Promise.resolve(false),
			[],
		),
		refresh: useCallback(() => {
			void controller.current?.refresh();
		}, []),
	};
}

export function useFilesView(controller: FilesController | null) {
	const state = useSyncExternalStore(
		controller?.subscribe ?? noSubscription,
		controller?.getState ?? (() => idle),
	);
	const rows = useMemo(() => flattenTree(state), [state]);
	return {state, rows};
}

// The app follows only whether a preview is open, to give the editor the window.
export function useFilesPreviewOpen(controller: FilesController | null) {
	return useSyncExternalStore(
		controller?.subscribe ?? noSubscription,
		() => controller?.getState().preview !== null,
	);
}
