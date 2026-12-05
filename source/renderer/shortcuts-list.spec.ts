import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ShortcutsList} from '@/renderer/shortcuts-list';
import {defaultKeyboardBindings} from '@/shared/keyboard';

test('the shortcut list names the stash shortcut with the platform modifier (#73)', t => {
	t.regex(
		renderToStaticMarkup(createElement(ShortcutsList, {mac: true})),
		/<dt>stash or restore draft<\/dt><dd><kbd>⌘S<\/kbd><\/dd>/,
	);
	t.regex(
		renderToStaticMarkup(createElement(ShortcutsList, {mac: false})),
		/<dt>stash or restore draft<\/dt><dd><kbd>Ctrl\+S<\/kbd><\/dd>/,
	);
});

test('standalone shortcut sheet presents live bindings and fixed commands without edit controls', t => {
	const html = renderToStaticMarkup(
		createElement(ShortcutsList, {
			mac: false,
			bindings: {
				...defaultKeyboardBindings,
				palette: 'Mod+F8',
				files: 'Mod+F9',
			},
		}),
	);
	for (const [label, chord] of [
		['command palette', 'Ctrl+F8'],
		['toggle files', 'Ctrl+F9'],
		['toggle review', 'Ctrl+Shift+D'],
		['toggle browser', 'Ctrl+Shift+B'],
		['toggle terminal', 'Ctrl+Shift+J'],
		['new thread', 'Ctrl+N'],
		['find in focused panel or conversation', 'Ctrl+F'],
		['go to file', 'Ctrl+P'],
		['send message', 'Enter'],
		['insert a newline', 'Shift+Enter'],
		['close a menu or dialog', 'Esc'],
		['keyboard shortcuts', '?'],
		['choose an option in the focused approval request', '1–9'],
		['focus the next workspace region', 'F6'],
		['focus the previous workspace region', 'Shift+F6'],
		['move focus from the browser', 'Ctrl+F6'],
		['leave terminal input', 'Ctrl+Shift+Tab'],
	])
		t.true(
			html.includes(`<dt>${label}</dt><dd><kbd>${chord}</kbd></dd>`),
			label,
		);
	t.true(html.includes('aria-label="workspace shortcuts" tabindex="0"'));
	t.false(html.includes('<button'));
	t.false(html.includes('<kbd>Ctrl+K</kbd>'));
});
