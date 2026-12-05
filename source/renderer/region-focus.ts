import type {RegionFocusDirection} from '@/shared/browser';

export const FOCUS_REGIONS = [
	'rail',
	'transcript',
	'composer',
	'workbench',
	'terminal',
] as const;

export type FocusRegion = (typeof FOCUS_REGIONS)[number];

const REVERSE_FOCUS_REGIONS = [...FOCUS_REGIONS].reverse();

export function isRegionFocusKey(
	event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey'>,
): boolean {
	return (
		event.key === 'F6' && !event.altKey && !event.ctrlKey && !event.metaKey
	);
}

export function focusRegionOrder(
	visible: readonly FocusRegion[],
	current: FocusRegion | null,
	direction: RegionFocusDirection,
	modalOpen: boolean,
): FocusRegion[] {
	if (modalOpen) return [];
	const ordered =
		direction === 'forward' ? FOCUS_REGIONS : REVERSE_FOCUS_REGIONS;
	const start = current === null ? 0 : ordered.indexOf(current) + 1;
	return [...ordered.slice(start), ...ordered.slice(0, start)].filter(region =>
		visible.includes(region),
	);
}
