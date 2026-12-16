import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react';
import {
	emptyReviewState,
	ReviewController,
	type ReviewFilter,
	type ReviewView,
} from '@/renderer/review-controller';
import {
	type ReviewInteraction,
	type ReviewInteractionIdentity,
	type ReviewInteractions,
	storeInteraction,
} from '@/renderer/review-interaction';

export type ReviewScrollPositions = Map<
	string,
	{
		fingerprint: string;
		top: number;
		left: number;
		targetRevision: number | null;
	}
>;

const noSubscription = () => () => {};
const idle = emptyReviewState(null);

// The app holds the controller and its actions but not the changes, so a
// refresh or a diff re-renders the review panel alone.
export function useReview(
	projectId: string | null,
	enabled: boolean,
	open = enabled,
) {
	const [model, setModel] = useState<ReviewController | null>(null);
	const [expandedProject, expand] = useState<string | null>(null);
	const controller = useRef<ReviewController | null>(null);
	const scrollPositions = useRef<ReviewScrollPositions>(new Map());
	const [interactions, setInteractions] = useState<ReviewInteractions>({});
	useEffect(() => {
		const next = new ReviewController(
			{
				status: request => window.desktop.review.status(request),
				diff: request => window.desktop.review.diff(request),
				agentDiff: request => window.desktop.review.agentDiff(request),
				onEvent: listener => window.desktop.files.onEvent(listener),
			},
			next => {
				if (!next.selected) expand(null);
			},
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
		const current = controller.current;
		if (!current) return;
		const retainProject = enabled || current.getState().projectId === projectId;
		current.select(retainProject ? projectId : null, enabled && open);
	}, [projectId, enabled, open]);
	return {
		controller: model,
		expanded: open && expandedProject === projectId && !!projectId,
		scrollPositions: scrollPositions.current,
		interactions,
		setInteraction: useCallback(
			(identity: ReviewInteractionIdentity, next: ReviewInteraction) => {
				setInteractions(current => storeInteraction(current, identity, next));
			},
			[],
		),
		setFilter: useCallback(
			(filter: ReviewFilter) => controller.current?.setFilter(filter),
			[],
		),
		setView: useCallback(
			(view: ReviewView) => controller.current?.setView(view),
			[],
		),
		show: useCallback(
			(path: string, staged: boolean, line?: number) => {
				expand(projectId);
				void controller.current?.show(path, staged, line);
			},
			[projectId],
		),
		openInProject: useCallback(
			(
				targetProjectId: string,
				path: string,
				staged: boolean,
				line?: number,
			) => {
				void controller.current?.openInProject(
					targetProjectId,
					path,
					staged,
					line,
				);
			},
			[],
		),
		collapse: useCallback(() => expand(null), []),
		clear: useCallback(() => controller.current?.clearSelection(), []),
		refresh: useCallback(() => {
			void controller.current?.refresh();
		}, []),
	};
}

export function useReviewView(controller: ReviewController | null) {
	return useSyncExternalStore(
		controller?.subscribe ?? noSubscription,
		controller?.getState ?? (() => idle),
	);
}

// The app follows only whether a text diff is open, for find routing.
export function useReviewTextDiff(controller: ReviewController | null) {
	return useSyncExternalStore(
		controller?.subscribe ?? noSubscription,
		() => controller?.getState().diff?.value?.kind === 'text',
	);
}
