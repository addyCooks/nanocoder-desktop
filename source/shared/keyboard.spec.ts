import test from 'ava';
import {
	ariaKeyboardChord,
	captureKeyboardChord,
	defaultKeyboardBindings,
	formatKeyboardChord,
	keyboardActions,
	keyboardBindingConflict,
	matchesKeyboardChord,
	matchKeyboardAction,
	validateKeyboardBinding,
} from '@/shared/keyboard';

test('A11Y-01 issue 74 every default matches its exact chord on each platform', t => {
	for (const mac of [false, true]) {
		const primary = mac ? {metaKey: true} : {ctrlKey: true};
		const chords = [
			{key: 'k'},
			{key: 'n'},
			{key: 'O', shiftKey: true},
			{key: 'D', shiftKey: true},
			{key: 'B', shiftKey: true},
			{key: 'J', shiftKey: true},
		];
		for (const [index, action] of keyboardActions.entries()) {
			const event = {...chords[index], ...primary};
			t.is(matchKeyboardAction(defaultKeyboardBindings, event, mac), action);
			t.is(captureKeyboardChord(event, mac), defaultKeyboardBindings[action]);
			t.is(
				matchKeyboardAction(
					defaultKeyboardBindings,
					{...event, altKey: true},
					mac,
				),
				null,
			);
		}
	}
	t.is(
		matchKeyboardAction(
			defaultKeyboardBindings,
			{key: 'k', ctrlKey: true},
			true,
		),
		null,
	);
	t.is(
		matchKeyboardAction(
			{...defaultKeyboardBindings, palette: 'Mod+F8'},
			{key: 'F8', ctrlKey: true},
			false,
		),
		'palette',
	);
});

test('A11Y-01 issue 74 ignores composing input and respects already handled events', t => {
	const event = {key: 'k', ctrlKey: true};
	for (const ignored of [
		{...event, isComposing: true},
		{...event, keyCode: 229},
		{...event, altKey: true, getModifierState: () => true},
		{key: 'Dead'},
		{key: 'Control', ctrlKey: true},
	]) {
		t.is(captureKeyboardChord(ignored, false), null);
		t.is(matchKeyboardAction(defaultKeyboardBindings, ignored, false), null);
	}
	t.false(
		matchesKeyboardChord('Mod+K', {...event, defaultPrevented: true}, false),
	);
	t.true(
		matchesKeyboardChord(
			'Control+Shift+Tab',
			{key: 'Tab', ctrlKey: true, shiftKey: true},
			true,
		),
	);
	const captured = captureKeyboardChord(
		{key: 'Q', ctrlKey: true, shiftKey: true},
		true,
	);
	t.is(captured, 'Control+Shift+Q');
});

test('TERM-04 issue 74 a repeated panel shortcut still belongs to the workspace', t => {
	const bindings = {...defaultKeyboardBindings, files: 'Mod+D'};
	const repeat = {key: 'd', ctrlKey: true, repeat: true};
	t.is(matchKeyboardAction(bindings, repeat, false), 'files');
	t.is(captureKeyboardChord(repeat, false), null);
});

test('A11Y-03 issue 74 displays equivalent visual and ARIA shortcut labels', t => {
	t.is(formatKeyboardChord('Mod+Shift+O', true), '⌘⇧O');
	t.is(formatKeyboardChord('Mod+Shift+O', false), 'Ctrl+Shift+O');
	t.is(ariaKeyboardChord('Mod+Shift+O', true), 'Meta+Shift+O');
	t.is(ariaKeyboardChord('Mod+Shift+O', false), 'Control+Shift+O');
	t.is(ariaKeyboardChord('Control+Plus', true), 'Control+Plus');
	t.is(formatKeyboardChord('Control+Plus', true), '⌃+');
	t.is(formatKeyboardChord('Escape', false), 'Esc');
});

test('A11Y-01 issue 74 names fixed and configurable shortcut owners', t => {
	const reserved = {
		Enter: 'send message',
		'Shift+Enter': 'insert a newline',
		Escape: 'close a menu or dialog',
		'5': 'choose an approval option',
		'Control+Shift+Tab': 'leave the terminal',
		F6: 'move between workspace regions',
		'Shift+F6': 'move between workspace regions',
		'Meta+F6': 'move between workspace regions',
		'Control+Shift+F6': 'move between workspace regions',
		'Mod+F': 'find',
		'Control+F': 'find',
		'Mod+P': 'go to file',
		'Mod+Z': 'undo',
		'Meta+S': 'stash or restore draft',
		'Mod+N': 'new thread',
		'Control+Shift+O': 'toggle files',
		'?': 'keyboard shortcuts',
	};
	for (const [chord, owner] of Object.entries(reserved)) {
		t.is(
			keyboardBindingConflict(defaultKeyboardBindings, 'palette', chord),
			owner,
			chord,
		);
		t.true(
			validateKeyboardBinding(
				defaultKeyboardBindings,
				'palette',
				chord,
			)?.includes(owner),
			chord,
		);
	}
	t.is(
		validateKeyboardBinding(defaultKeyboardBindings, 'palette', 'Mod+K'),
		null,
	);
	t.is(validateKeyboardBinding(defaultKeyboardBindings, 'palette', 'F8'), null);
});

test('A11Y-01 issue 74 refuses plain typing and malformed saved chords', t => {
	for (const chord of [
		'Q',
		'0',
		'.',
		'Shift+Q',
		'Alt+Q',
		'Space',
		'ArrowLeft',
		'mod+Q',
		'Mod+q',
		'Mod+Q+R',
		'Shift+Mod+Q',
		'Mod+Mod+Q',
		'Mod+Control+Q',
		'Mod+Q\n',
		'Mod+Escape',
		'Mod+Shift+?',
	])
		t.truthy(
			validateKeyboardBinding(defaultKeyboardBindings, 'palette', chord),
			chord,
		);
	t.is(captureKeyboardChord({key: 'q'}, false), 'Q');
});
