import test from 'ava';
import {ProjectActivityTracker} from '@/main/threads/project-activity';
import type {
	ProjectActivityStatus,
	ProjectEvent,
	ThreadInfo,
	ThreadRunState,
} from '@/shared/ipc';

function fixture(active: string | undefined = 'a', focused = true) {
	const published: Array<[string, ProjectActivityStatus]> = [];
	let current: string | undefined = active;
	let windowFocused = focused;
	const tracker = new ProjectActivityTracker({
		active: () => current,
		windowFocused: () => windowFocused,
		publish: (projectId, status) => published.push([projectId, status]),
	});
	let sequence = 0;
	const thread = (
		projectId: string,
		id: string,
		runState: ThreadRunState,
	): ProjectEvent => {
		sequence += 1;
		return {
			type: 'thread',
			projectId,
			sequence,
			thread: {id, projectId, runState} as ThreadInfo,
		};
	};
	return {
		tracker,
		published,
		thread,
		setActive: (projectId: string | undefined) => {
			current = projectId;
		},
		setFocused: (next: boolean) => {
			windowFocused = next;
		},
	};
}

test('CHAT-22 a running turn and a turn waiting for approval are published, and approval wins', t => {
	const f = fixture();
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('b', '2', 'waiting-approval'));
	f.tracker.observe(f.thread('b', '2', 'running'));
	t.deepEqual(f.published, [
		['b', 'running'],
		['b', 'needs-approval'],
		['b', 'running'],
	]);
});

test('CHAT-22 a turn that finishes in the background leaves a finished marker until the project is opened', t => {
	const f = fixture();
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('b', '1', 'ready'));
	t.deepEqual(f.published.at(-1), ['b', 'finished']);
	f.tracker.activate('b');
	t.deepEqual(f.published.at(-1), ['b', 'idle']);
});

test('CHAT-22 a failed or interrupted background turn is marked failed', t => {
	for (const state of ['failed', 'interrupted'] as const) {
		const f = fixture();
		f.tracker.observe(f.thread('b', '1', 'running'));
		f.tracker.observe(f.thread('b', '1', state));
		t.deepEqual(f.published.at(-1), ['b', 'failed']);
	}
});

test('CHAT-22 a turn that ends in the project being viewed while focused leaves no marker', t => {
	const f = fixture('a', true);
	const heard: string[] = [];
	f.tracker.onChange(change =>
		heard.push(`${change.projectId}:${change.status}`),
	);
	f.tracker.observe(f.thread('a', '1', 'running'));
	f.tracker.observe(f.thread('a', '1', 'ready'));
	f.tracker.observe(f.thread('a', '2', 'running'));
	f.tracker.observe(f.thread('a', '2', 'failed'));
	t.deepEqual(f.published, [
		['a', 'running'],
		['a', 'idle'],
		['a', 'running'],
		['a', 'idle'],
	]);
	t.deepEqual(heard, ['a:running', 'a:idle', 'a:running', 'a:idle']);
});

test('CHAT-22 a turn that finishes or fails in the active project while unfocused notifies listeners without publishing active ended attention to the background rail', t => {
	const f = fixture('a', false);
	const heard: string[] = [];
	f.tracker.onChange(change =>
		heard.push(`${change.projectId}:${change.status}`),
	);
	f.tracker.observe(f.thread('a', '1', 'running'));
	f.tracker.observe(f.thread('a', '1', 'ready'));
	t.deepEqual(f.published, [
		['a', 'running'],
		['a', 'idle'],
	]);
	// Repeated ready or repeated focusWindow does not emit duplicates.
	f.tracker.observe(f.thread('a', '1', 'ready'));
	f.setFocused(true);
	f.tracker.focusWindow();
	f.tracker.focusWindow();
	// Failed and interrupted also notify while unfocused without publishing to the rail.
	f.setFocused(false);
	f.tracker.observe(f.thread('a', '1', 'running'));
	f.tracker.observe(f.thread('a', '1', 'failed'));
	f.setFocused(true);
	f.tracker.focusWindow();
	t.deepEqual(f.published, [
		['a', 'running'],
		['a', 'idle'],
		['a', 'running'],
		['a', 'idle'],
	]);
	t.deepEqual(heard, [
		'a:running',
		'a:finished',
		'a:idle',
		'a:running',
		'a:failed',
		'a:idle',
	]);
});

test('CHAT-22 refocusing clears only the active project attention and keeps background markers intact', t => {
	const f = fixture('a', false);
	const heard: string[] = [];
	f.tracker.onChange(change =>
		heard.push(`${change.projectId}:${change.status}`),
	);
	f.tracker.observe(f.thread('a', '1', 'running'));
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('a', '1', 'ready'));
	f.tracker.observe(f.thread('b', '1', 'ready'));
	t.deepEqual(f.published.slice(-2), [
		['a', 'idle'],
		['b', 'finished'],
	]);
	t.deepEqual(heard.slice(-2), ['a:finished', 'b:finished']);
	f.published.length = 0;
	heard.length = 0;
	f.setFocused(true);
	f.tracker.focusWindow();
	t.deepEqual(f.published, []);
	t.deepEqual(heard, ['a:idle']);
	// Background project b keeps its finished marker until activated.
	f.tracker.activate('b');
	t.deepEqual(f.published, [['b', 'idle']]);
	t.deepEqual(heard, ['a:idle', 'b:idle']);
});

test('CHAT-22 refocusing clears stale ended-turn attention while another active thread is still running', t => {
	const f = fixture('a', false);
	const heard: string[] = [];
	f.tracker.onChange(change =>
		heard.push(`${change.projectId}:${change.status}`),
	);
	f.tracker.observe(f.thread('a', '1', 'running'));
	f.tracker.observe(f.thread('a', '2', 'running'));
	f.tracker.observe(f.thread('a', '1', 'ready'));
	f.setFocused(true);
	f.tracker.focusWindow();
	f.published.length = 0;
	heard.length = 0;
	f.tracker.observe(f.thread('a', '2', 'ready'));
	t.deepEqual(f.published, [['a', 'idle']]);
	t.deepEqual(heard, ['a:idle']);
});

test('CHAT-22 switching away from an unfocused active project clears its attention silently without emitting renderer IPC or clearing background markers', t => {
	const f = fixture('a', false);
	const heard: string[] = [];
	f.tracker.onChange(change =>
		heard.push(`${change.projectId}:${change.status}`),
	);
	f.tracker.observe(f.thread('a', '1', 'running'));
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('a', '1', 'ready'));
	f.tracker.observe(f.thread('b', '1', 'ready'));
	f.published.length = 0;
	heard.length = 0;
	f.setActive('c');
	f.tracker.activate('c');
	t.deepEqual(f.published, []);
	t.deepEqual(heard, ['a:idle']);
	// Background project b still keeps its finished marker until opened.
	f.setActive('b');
	f.tracker.activate('b');
	t.deepEqual(f.published, [['b', 'idle']]);
	t.deepEqual(heard, ['a:idle', 'b:idle']);
});

test('CHAT-22 a status is published only when it changes', t => {
	const f = fixture();
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('b', '1', 'running'));
	t.deepEqual(f.published, [['b', 'running']]);
});

test('CHAT-22 several threads combine: any approval wins, then running', t => {
	const f = fixture();
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('b', '2', 'running'));
	f.tracker.observe(f.thread('b', '1', 'ready'));
	t.deepEqual(f.published.at(-1), ['b', 'running']);
	f.tracker.observe(f.thread('b', '2', 'ready'));
	t.deepEqual(f.published.at(-1), ['b', 'finished']);
});

test('CHAT-22 removing a thread or a project drops its activity', t => {
	const f = fixture();
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe({
		type: 'thread-removed',
		projectId: 'b',
		threadId: '1',
		sequence: 9,
	});
	t.deepEqual(f.published.at(-1), ['b', 'idle']);
	f.tracker.observe(f.thread('c', '1', 'running'));
	f.tracker.observe({type: 'project-removed', projectId: 'c', sequence: 10});
	t.deepEqual(f.published.at(-1), ['c', 'idle']);
	t.deepEqual(f.tracker.unfinished(), []);
});

test('CHAT-22 unfinished lists projects with a running or waiting turn, in any project', t => {
	const f = fixture('a');
	f.tracker.observe(f.thread('a', '1', 'running'));
	f.tracker.observe(f.thread('b', '1', 'waiting-approval'));
	f.tracker.observe(f.thread('c', '1', 'running'));
	f.tracker.observe(f.thread('c', '1', 'ready'));
	t.deepEqual(f.tracker.unfinished().sort(), ['a', 'b']);
});

test('CHAT-22 reset clears everything, and a turn that was running is then not marked failed', t => {
	const f = fixture();
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('c', '1', 'running'));
	f.tracker.observe(f.thread('c', '1', 'ready'));
	f.published.length = 0;
	f.tracker.reset();
	t.deepEqual(f.published.sort(), [
		['b', 'idle'],
		['c', 'idle'],
	]);
	t.deepEqual(f.tracker.unfinished(), []);
	// The stopped turn reports itself interrupted afterwards; nothing was tracked for it.
	f.published.length = 0;
	f.tracker.observe(f.thread('b', '1', 'interrupted'));
	t.deepEqual(f.published, []);
});

test('CHAT-22 listeners hear each change with the previous status, and can stop listening', t => {
	const f = fixture();
	const heard: string[] = [];
	const stop = f.tracker.onChange(change =>
		heard.push(`${change.projectId}:${change.previous}>${change.status}`),
	);
	f.tracker.observe(f.thread('b', '1', 'running'));
	f.tracker.observe(f.thread('b', '1', 'waiting-approval'));
	stop();
	f.tracker.observe(f.thread('b', '1', 'ready'));
	t.deepEqual(heard, ['b:idle>running', 'b:running>needs-approval']);
});

test('CHAT-22 a thread that was never running adds no marker when it settles', t => {
	const f = fixture();
	f.tracker.observe(f.thread('b', '1', 'new'));
	f.tracker.observe(f.thread('b', '1', 'ready'));
	t.deepEqual(f.published, []);
});
