import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {DialogApi, ThreadDialog} from '@/renderer/overlay-model';
import {projectTurnReason} from '@/renderer/thread-actions';
import {
	type ThreadDialogActions,
	type ThreadDialogData,
	ThreadDialogs,
} from '@/renderer/thread-dialogs';
import type {ThreadInfo} from '@/shared/ipc';

const thread: ThreadInfo = {
	id: 'fixture-thread',
	projectId: 'fixture-project',
	nanocoderSessionId: null,
	title: 'fixture thread',
	archiveState: 'active',
	runState: 'ready',
	lastActivityAt: '2026-10-29T00:00:00.000Z',
	sessionCwd: '/fixture/project',
	mode: 'normal',
	viewOnlyReason: null,
};

const actions: ThreadDialogActions = {
	open: async () => true,
	rename: async () => true,
	archive: async () => true,
	remove: async () => true,
	deleteHistory: async () => true,
};

const api: DialogApi = {
	open() {},
	close() {},
};

function render(
	request: ThreadDialog,
	overrides: Partial<ThreadDialogData> = {},
	threads: ThreadInfo[] = [thread],
) {
	const data: ThreadDialogData = {
		threads,
		projectName: 'tide',
		pending: false,
		projectBusy: false,
		actions,
		...overrides,
	};
	return renderToStaticMarkup(
		createElement(ThreadDialogs, {request, data, api}),
	);
}

function count(html: string, text: string) {
	return html.split(text).length - 1;
}

test('thread menu lists four commands for the named thread (E-30, E-32, E-34)', t => {
	const html = render({kind: 'thread-menu', threadId: thread.id});
	t.true(html.includes('thread actions'));
	t.true(html.includes('rename…'));
	t.true(html.includes('archive thread…'));
	t.true(html.includes('remove from desktop…'));
	t.true(html.includes('delete Nanocoder history…'));
	t.true(html.includes('thread-menu-item--danger'));
	t.true(html.includes('thread actions for fixture thread'));
	t.false(html.includes(projectTurnReason));
});

test('thread menu busy state shows the refusal once and disables every action (E-35)', t => {
	const html = render(
		{kind: 'thread-menu', threadId: thread.id},
		{projectBusy: true},
	);
	t.is(count(html, projectTurnReason), 1);
	t.is(count(html, 'disabled=""'), 4);
	t.false(html.includes('deleting history always needs its own confirmation.'));
});

test('thread menu explains history and rename refusals beside its actions (CHAT-12, CHAT-14)', t => {
	const local = render(
		{kind: 'thread-menu', threadId: thread.id},
		{renameDisabledReason: 'rename unavailable'},
	);
	t.true(local.includes('this thread has no Nanocoder history'));
	t.is(count(local, 'disabled=""'), 1);
	const stored = {
		...thread,
		id: 'stored',
		nanocoderSessionId: 'fixture-session',
	};
	const html = render(
		{kind: 'thread-menu', threadId: stored.id},
		{
			renameDisabledReason: 'rename unavailable',
			deleteHistoryDisabledReason: 'history deletion unavailable',
		},
		[stored],
	);
	t.true(html.includes('rename unavailable'));
	t.true(html.includes('history deletion unavailable'));
	t.false(html.includes('this thread has no Nanocoder history'));
	t.is(count(html, 'disabled=""'), 2);
});

test('rename shows the manual title precedence note and disables save for a busy project (E-22)', t => {
	const idle = render({kind: 'rename', threadId: thread.id});
	t.true(idle.includes('Desktop keeps your title'));
	t.true(idle.includes('save title'));
	t.false(idle.includes('disabled=""'));
	const busy = render(
		{kind: 'rename', threadId: thread.id},
		{projectBusy: true},
	);
	t.true(busy.includes(projectTurnReason));
	t.true(busy.includes('disabled=""'));
});

test('archive confirmation holds initial focus on cancel and names the desktop-only effect (B1, E-02)', t => {
	const html = render({kind: 'archive', threadId: thread.id});
	t.true(html.includes('archive this thread?'));
	t.true(
		html.includes(
			'<strong>fixture thread</strong> to archived threads in tide',
		),
	);
	t.true(html.includes('Nanocoder keeps its history.'));
	t.regex(html, /data-autofocus[^>]*>cancel</);
});

test('remove confirmation states that Nanocoder history stays put (B1, E-03)', t => {
	const html = render({kind: 'remove', threadId: thread.id});
	t.true(html.includes('remove this thread from desktop?'));
	t.true(html.includes('<strong>fixture thread</strong> from tide'));
	t.true(html.includes('saved chat history stays in Nanocoder.'));
	t.regex(html, /data-autofocus[^>]*>cancel</);
	t.true(html.includes('remove from desktop'));
});

test('other-thread notice names the running thread and offers both ways out (E-37)', t => {
	const running = {
		...thread,
		id: 'running-thread',
		runState: 'running' as const,
	};
	const html = render({kind: 'other-thread', threadId: running.id}, {}, [
		running,
	]);
	t.true(html.includes('<h2>fixture thread</h2>'));
	t.true(html.includes('This thread is running in tide.'));
	t.true(html.includes('keep reading'));
	t.true(html.includes('return to active turn'));
	t.true(html.includes('You can send here once that turn ends.'));
});

test('stale dialog requests render nothing', t => {
	t.is(render({kind: 'rename', threadId: 'missing-thread'}), '');
	t.is(render({kind: 'other-thread', threadId: thread.id}), '');
});
