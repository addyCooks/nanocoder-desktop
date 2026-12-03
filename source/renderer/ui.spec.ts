import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Loading, LoadingMark} from '@/renderer/ui';

test('a loading row is one status with a hidden moving mark and its words', t => {
	const html = renderToStaticMarkup(
		createElement(Loading, null, 'reading the file…'),
	);
	t.is(
		html,
		'<p role="status" class="ui-loading"><span class="ui-loading-mark" aria-hidden="true"></span>reading the file…</p>',
	);
});

test('a loading row keeps an extra class', t => {
	const html = renderToStaticMarkup(
		createElement(Loading, {className: 'palette-empty'}, 'searching…'),
	);
	t.true(html.startsWith('<p role="status" class="ui-loading palette-empty">'));
});

test('the inline mark is hidden from assistive technology', t => {
	t.is(
		renderToStaticMarkup(createElement(LoadingMark)),
		'<span class="ui-loading-mark" aria-hidden="true"></span>',
	);
});
