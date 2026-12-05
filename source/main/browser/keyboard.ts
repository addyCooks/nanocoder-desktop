import type {RegionFocusDirection} from '@/shared/browser';

export function nativeBrowserRegionDirection(
	input: Pick<
		Electron.Input,
		| 'type'
		| 'key'
		| 'control'
		| 'meta'
		| 'shift'
		| 'alt'
		| 'isComposing'
		| 'isAutoRepeat'
	>,
	platform: NodeJS.Platform,
): RegionFocusDirection | null {
	const mac = platform === 'darwin';
	if (
		input.type !== 'keyDown' ||
		input.key !== 'F6' ||
		input.isAutoRepeat ||
		input.isComposing ||
		input.alt ||
		input.meta !== mac ||
		input.control === mac
	)
		return null;
	return input.shift ? 'backward' : 'forward';
}
