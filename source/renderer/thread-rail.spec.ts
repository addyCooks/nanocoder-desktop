import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {AppShell} from '@/renderer/app-shell';
import {ThreadRail} from '@/renderer/thread-rail';
import type {ThreadInfo} from '@/shared/ipc';

const thread: ThreadInfo = {
	id: 'fixture-thread',
	projectId: 'fixture-project',
	nanocoderSessionId: null,
	title: 'fixture thread',
	archiveState: 'active',
	runState: 'ready',
	lastActivityAt: new Date(2026, 9, 29, 12).toISOString(),
	sessionCwd: '/fixture/project',
	mode: 'normal',
	viewOnlyReason: null,
};
const props: Parameters<typeof ThreadRail>[0] = {
	projectId: thread.projectId,
	threads: [thread],
	activeThreadId: thread.id,
	pending: false,
	now: new Date(2026, 9, 29, 13),
	onOpen: () => {},
	onOpenArchives: () => {},
};
const render = (patch: Partial<typeof props> = {}) =>
	renderToStaticMarkup(createElement(ThreadRail, {...props, ...patch}));

test('plain-prop rail renders scoped groups selected semantics and literal titles (U.3)', t => {
	const html = render({
		threads: [
			{...thread, title: '<script>fixture</script>'},
			{...thread, id: 'running', title: 'fixture running', runState: 'running'},
			{
				...thread,
				id: 'earlier',
				lastActivityAt: new Date(2026, 9, 28).toISOString(),
			},
			{...thread, id: 'archived', archiveState: 'archived'},
			{
				...thread,
				id: 'other',
				projectId: 'other-project',
				title: 'other project fixture',
			},
		],
	});
	t.regex(
		html,
		/<h3 class="thread-group-heading"><span>today<\/span><span class="thread-group-count">2<\/span><\/h3>/,
	);
	t.regex(
		html,
		/<h3 class="thread-group-heading"><span>earlier<\/span><span class="thread-group-count">1<\/span><\/h3>/,
	);
	t.regex(html, /<span class="sidebar-link-count">1<\/span>/);
	t.true(html.includes('&lt;script&gt;fixture&lt;/script&gt;'));
	t.notRegex(html, /<script\b/i);
	t.false(html.includes('other project fixture'));
	t.true(html.includes('data-selected="true"'));
	t.true(html.includes('aria-current="true"'));
	t.false(html.includes('thread-status'));
	t.true(html.includes('aria-label="fixture running · running"'));
	t.false(html.includes('fixture archived'));
});

test('archived rows stay out of the rail; the archived link opens their dialog (CHAT-13, A-03)', t => {
	const archived = {
		...thread,
		id: 'archived',
		title: 'fixture archived',
		archiveState: 'archived' as const,
	};
	const html = render({threads: [thread, archived]});
	t.regex(
		html,
		/<button type="button" class="sidebar-link"[^>]*>[\s\S]*?archived[\s\S]*?sidebar-link-count">1</,
	);
	t.false(html.includes('fixture archived'));
	t.false(html.includes('aria-label="archived threads"'));
	t.false(html.includes('thread-archived'));
	t.false(html.includes('aria-expanded'));
});

test('thread status glyph, title and age share a single row', t => {
	const html = render();
	t.true(html.includes('thread-glyph thread-glyph--muted'));
	t.regex(html, /<time class="thread-age"[^>]*>1h<\/time>/);
	t.true(html.includes('aria-label="fixture thread · ready"'));
});

test('rail rows only open threads; rename, archive and remove live in the header thread actions (A-15)', t => {
	const html = render({threads: [thread, {...thread, id: 'other'}]});
	t.is(html.split('class="thread-open"').length - 1, 2);
	t.false(html.includes('thread-actions'));
	t.false(html.includes('actions for'));
	t.false(html.includes('<details'));
	t.false(html.includes('remove from desktop'));
});

test('shell accepts a plain thread child without replacing project or stream slots (U.3)', t => {
	const html = renderToStaticMarkup(
		createElement(AppShell, {
			title: 'fixture shell',
			statusBadges: 'fixture badges',
			projectRail: 'fixture projects',
			threadRail: createElement(ThreadRail, props),
			children: 'fixture stream',
		}),
	);
	t.true(html.includes('data-shell-slot="thread-rail"'));
	t.true(html.includes('fixture projects'));
	t.true(html.includes('fixture stream'));
	t.true(html.includes('aria-label="project threads"'));
	t.false(html.includes('thread list not built yet'));
});

test('CHAT-23 a thread Nanocoder may delete soon says so in its row, its name and its hint, and no other row does', t => {
	const html = render({
		threads: [thread, {...thread, id: 'safe', title: 'safe thread'}],
		retention: {
			hint: 'Nanocoder deletes chats not opened for 30 days. Open the chat to keep it.',
			byThread: new Map([
				[
					thread.id,
					{
						projectId: thread.projectId,
						threadId: thread.id,
						title: thread.title,
						idleDays: 27,
						daysLeft: 3,
					},
				],
			]),
		},
	});
	t.regex(html, /<span class="thread-retention">deleted in 3 days<\/span>/);
	t.regex(html, /aria-label="fixture thread · [^"]*, deleted in 3 days"/);
	t.regex(html, /Open the chat to keep it/);
	t.is(html.match(/thread-retention/g)?.length, 1);
	t.notRegex(html, /aria-label="safe thread[^"]*deleted/);
});
