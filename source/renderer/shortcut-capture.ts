import {
	captureKeyboardChord,
	formatKeyboardChord,
	type KeyboardAction,
	type KeyboardBindings,
	validateKeyboardBinding,
} from '@/shared/keyboard';

type CaptureResult =
	| {kind: 'ignore' | 'tab' | 'cancel'}
	| {kind: 'refused'; message: string}
	| {kind: 'save'; bindings: KeyboardBindings};

export function readShortcutCapture(
	event: Parameters<typeof captureKeyboardChord>[0],
	mac: boolean,
	bindings: KeyboardBindings,
	action: KeyboardAction,
): CaptureResult {
	if (event.isComposing || event.keyCode === 229 || event.repeat)
		return {kind: 'ignore'};
	if (!event.ctrlKey && !event.metaKey && !event.altKey) {
		if (event.key === 'Tab') return {kind: 'tab'};
		if (event.key === 'Escape' && !event.shiftKey) return {kind: 'cancel'};
	}
	const chord = captureKeyboardChord(event, mac);
	if (chord === null) return {kind: 'ignore'};
	const error = validateKeyboardBinding(bindings, action, chord);
	if (error)
		return {
			kind: 'refused',
			message: `${formatKeyboardChord(chord, mac)}. ${error}`,
		};
	return {kind: 'save', bindings: {...bindings, [action]: chord}};
}
