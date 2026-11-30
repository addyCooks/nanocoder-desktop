import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SidebarFooter} from '@/renderer/sidebar-footer';

const props: Parameters<typeof SidebarFooter>[0] = {};
const render = (patch: Partial<typeof props> = {}) =>
	renderToStaticMarkup(createElement(SidebarFooter, {...props, ...patch}));

test('footer renders one root element for the shell footer slot (A-28)', t => {
	const html = render({onOpenUsage: () => {}});
	t.true(html.startsWith('<div class="sidebar-footer">'));
	t.true(html.endsWith('</div>'));
	t.is(html.match(/<div class="sidebar-footer"/g)?.length, 1);
});

test('a runtime error shows its message and a check-again button in the footer', t => {
	t.false(render().includes('role="alert"'));
	const html = render({
		runtimeError: 'Nanocoder was not found',
		onCheckRuntime: () => {},
	});
	t.true(html.includes('<p role="alert">Nanocoder was not found</p>'));
	t.regex(html, /footer-text-button"[^>]*>check again<\/button>/);
	t.false(
		render({runtimeError: 'Nanocoder was not found'}).includes('check again'),
	);
});

test('usage and settings buttons render only when their owner passes a callback (A-29)', t => {
	t.false(render().includes('aria-label="usage and stats"'));
	t.false(render().includes('aria-label="settings"'));
	const html = render({onOpenUsage: () => {}, onOpenSettings: () => {}});
	t.true(html.includes('aria-label="usage and stats"'));
	t.regex(
		html,
		/footer-icon-button"[^>]*><svg[^>]*lucide-chart-no-axes-column/,
	);
	t.true(html.includes('aria-label="settings"'));
	t.regex(html, /footer-icon-button"[^>]*><svg[^>]*lucide-settings/);
});
