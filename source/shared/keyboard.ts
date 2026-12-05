export const keyboardActions = [
	'palette',
	'newThread',
	'files',
	'review',
	'browser',
	'terminal',
] as const;

export type KeyboardAction = (typeof keyboardActions)[number];
export type KeyboardBindings = Readonly<Record<KeyboardAction, string>>;

export const keyboardActionLabels: Readonly<Record<KeyboardAction, string>> = {
	palette: 'command palette',
	newThread: 'new thread',
	files: 'toggle files',
	review: 'toggle review',
	browser: 'toggle browser',
	terminal: 'toggle terminal',
};

export const defaultKeyboardBindings: KeyboardBindings = Object.freeze({
	palette: 'Mod+K',
	newThread: 'Mod+N',
	files: 'Mod+Shift+O',
	review: 'Mod+Shift+D',
	browser: 'Mod+Shift+B',
	terminal: 'Mod+Shift+J',
});

const modifierOrder = ['Mod', 'Control', 'Alt', 'Shift', 'Meta'] as const;
type Modifier = (typeof modifierOrder)[number];
type PhysicalModifier = Exclude<Modifier, 'Mod'>;

interface Chord {
	key: string;
	modifiers: Modifier[];
}

export interface ShortcutEvent {
	key: string;
	altKey?: boolean;
	ctrlKey?: boolean;
	metaKey?: boolean;
	shiftKey?: boolean;
	isComposing?: boolean;
	keyCode?: number;
	repeat?: boolean;
	defaultPrevented?: boolean;
	getModifierState?(modifier: string): boolean;
}

const functionKey = /^F(?:[1-9]|1[0-9]|2[0-4])$/;
const namedKeys = new Set([
	'ArrowDown',
	'ArrowLeft',
	'ArrowRight',
	'ArrowUp',
	'Backspace',
	'Delete',
	'End',
	'Enter',
	'Escape',
	'Home',
	'Insert',
	'PageDown',
	'PageUp',
	'Plus',
	'Space',
	'Tab',
]);

function knownKey(key: string): boolean {
	return (
		(key.length === 1 && /^[!-~]$/.test(key) && !/^[a-z]$/.test(key)) ||
		namedKeys.has(key) ||
		(key.trim() === key && functionKey.test(key))
	);
}

function parseChord(value: string): Chord | null {
	if (value.length > 32) return null;
	const parts = value.split('+');
	const key = parts.pop();
	const modifiers = modifierOrder.filter(modifier => parts.includes(modifier));
	if (
		!key ||
		!knownKey(key) ||
		modifiers.length !== parts.length ||
		modifiers.some((modifier, index) => modifier !== parts[index]) ||
		primaryModifierCount(modifiers) > 1
	)
		return null;
	return {key, modifiers};
}

function primaryModifierCount(modifiers: readonly Modifier[]): number {
	return modifiers.filter(
		modifier => modifier !== 'Alt' && modifier !== 'Shift',
	).length;
}

function primaryModifier(mac: boolean): PhysicalModifier {
	return mac ? 'Meta' : 'Control';
}

function resolveModifiers(chord: Chord, mac: boolean): PhysicalModifier[] {
	return chord.modifiers.map(modifier =>
		modifier === 'Mod' ? primaryModifier(mac) : modifier,
	);
}

function eventChord(event: ShortcutEvent): Chord | null {
	if (
		event.isComposing ||
		event.keyCode === 229 ||
		event.getModifierState?.('AltGraph')
	)
		return null;
	const key =
		event.key === ' '
			? 'Space'
			: event.key === '+'
				? 'Plus'
				: /^[a-z]$/i.test(event.key) && event.key.length === 1
					? event.key.toUpperCase()
					: event.key;
	if (!knownKey(key)) return null;
	const active = {
		Mod: false,
		Control: event.ctrlKey,
		Alt: event.altKey,
		Shift: event.shiftKey,
		Meta: event.metaKey,
	};
	return {key, modifiers: modifierOrder.filter(modifier => active[modifier])};
}

export function captureKeyboardChord(
	event: ShortcutEvent,
	mac: boolean,
): string | null {
	if (event.repeat) return null;
	const chord = eventChord(event);
	if (!chord) return null;
	const primary = primaryModifier(mac);
	const modifiers = modifierOrder.filter(modifier =>
		modifier === 'Mod'
			? chord.modifiers.includes(primary)
			: modifier !== primary && chord.modifiers.includes(modifier),
	);
	return [...modifiers, chord.key].join('+');
}

function sameChord(left: Chord, right: Chord, mac: boolean): boolean {
	if (
		left.key !== right.key ||
		left.modifiers.length !== right.modifiers.length
	)
		return false;
	const rightModifiers = resolveModifiers(right, mac);
	return resolveModifiers(left, mac).every(modifier =>
		rightModifiers.includes(modifier),
	);
}

function matchesInput(value: string, input: Chord, mac: boolean): boolean {
	const chord = parseChord(value);
	return chord !== null && sameChord(chord, input, mac);
}

export function matchesKeyboardChord(
	value: string,
	event: ShortcutEvent,
	mac: boolean,
): boolean {
	const input = event.defaultPrevented ? null : eventChord(event);
	return input !== null && matchesInput(value, input, mac);
}

export function matchKeyboardAction(
	bindings: KeyboardBindings,
	event: ShortcutEvent,
	mac: boolean,
): KeyboardAction | null {
	const input = event.defaultPrevented ? null : eventChord(event);
	if (!input) return null;
	return (
		keyboardActions.find(action =>
			matchesInput(bindings[action], input, mac),
		) ?? null
	);
}

export function ariaKeyboardChord(value: string, mac: boolean): string {
	const chord = parseChord(value);
	return chord ? [...resolveModifiers(chord, mac), chord.key].join('+') : '';
}

const macSymbols: Record<PhysicalModifier, string> = {
	Control: '⌃',
	Alt: '⌥',
	Shift: '⇧',
	Meta: '⌘',
};

export function formatKeyboardChord(value: string, mac: boolean): string {
	const chord = parseChord(value);
	if (!chord) return '';
	const key =
		chord.key === 'Escape' ? 'Esc' : chord.key === 'Plus' ? '+' : chord.key;
	const modifiers = resolveModifiers(chord, mac);
	if (mac)
		return `${modifiers.map(modifier => macSymbols[modifier]).join('')}${key}`;
	return [
		...modifiers.map(modifier => (modifier === 'Control' ? 'Ctrl' : modifier)),
		key,
	].join('+');
}

export const FIND_SHORTCUT = 'Mod+F';

const reservedChords = {
	Enter: 'send message',
	'Shift+Enter': 'insert a newline',
	'Control+Shift+Tab': 'leave the terminal',
	'Alt+F4': 'close the window',
	'Shift+F10': 'open the context menu',
	[FIND_SHORTCUT]: 'find',
	'Mod+P': 'go to file',
	'Mod+S': 'stash or restore draft',
	'Mod+Z': 'undo',
	'Mod+Shift+Z': 'redo',
	'Control+Y': 'redo',
	'Mod+A': 'select all',
	'Mod+C': 'copy',
	'Mod+V': 'paste',
	'Mod+X': 'cut',
};

function collides(chord: Chord, otherValue: string): boolean {
	const other = parseChord(otherValue);
	return (
		other !== null &&
		(sameChord(chord, other, false) || sameChord(chord, other, true))
	);
}

export function keyboardBindingConflict(
	bindings: KeyboardBindings,
	action: KeyboardAction,
	value: string,
): string | null {
	const chord = parseChord(value);
	if (!chord) return null;
	if (chord.key === 'Escape') return 'close a menu or dialog';
	if (chord.key === 'F6') return 'move between workspace regions';
	if (
		primaryModifierCount(chord.modifiers) === 0 &&
		!chord.modifiers.includes('Alt')
	) {
		if (chord.key === '?') return 'keyboard shortcuts';
		if (!chord.modifiers.length && /^[1-9]$/.test(chord.key))
			return 'choose an approval option';
	}
	for (const [reserved, owner] of Object.entries(reservedChords))
		if (collides(chord, reserved)) return owner;
	const other = keyboardActions.find(
		candidate => candidate !== action && collides(chord, bindings[candidate]),
	);
	return other ? keyboardActionLabels[other] : null;
}

export function validateKeyboardBinding(
	bindings: KeyboardBindings,
	action: KeyboardAction,
	value: string,
): string | null {
	const chord = parseChord(value);
	if (!chord) return 'Choose a supported key combination.';
	const owner = keyboardBindingConflict(bindings, action, value);
	if (owner) return `This shortcut is used by ${owner}.`;
	if (
		primaryModifierCount(chord.modifiers) === 0 &&
		(!functionKey.test(chord.key) || chord.modifiers.includes('Alt'))
	)
		return 'Use Command, Control or a function key.';
	if (
		chord.modifiers.some(
			modifier => modifier === 'Shift' || modifier === 'Alt',
		) &&
		(chord.key === 'Plus' ||
			(chord.key.length === 1 && !/^[A-Z]$/.test(chord.key)))
	)
		return 'Use a letter or named key with Shift or Alt.';
	return null;
}
