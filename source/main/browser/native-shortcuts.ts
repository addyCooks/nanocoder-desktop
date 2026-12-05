type NativeInput = Pick<
	Electron.Input,
	| 'type'
	| 'key'
	| 'alt'
	| 'shift'
	| 'control'
	| 'meta'
	| 'isAutoRepeat'
	| 'isComposing'
>;

export function nativeBrowserShortcut(
	input: NativeInput,
	platform: NodeJS.Platform,
): 'find' | null {
	if (input.type !== 'keyDown' || input.isAutoRepeat || input.isComposing)
		return null;
	const mac = platform === 'darwin';
	if (input.alt || input.shift || input.meta !== mac || input.control === mac)
		return null;
	return input.key.toLowerCase() === 'f' ? 'find' : null;
}
