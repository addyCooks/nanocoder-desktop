import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ShortcutsList} from '@/renderer/shortcuts-list';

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
