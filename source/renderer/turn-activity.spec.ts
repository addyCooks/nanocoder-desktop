import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ConversationStream} from '@/renderer/conversation-stream';
import type {Transcript, TranscriptItem} from '@/renderer/transcript';

const prompt: TranscriptItem = {kind: 'user', text: 'check', at: 1000};
const command: TranscriptItem = {
	kind: 'tool',
	id: 'a',
	title: 'execute_bash: pnpm test',
	status: 'in_progress',
};
function activity(
	items: TranscriptItem[],
	extra: Partial<Transcript> = {},
	running = true,
	stopping = false,
) {
	const html = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: {items, permissions: [], ...extra},
			now: () => 66000,
			running,
			stopping,
		}),
	);
	return html.match(/<section class="turn-activity".*?<\/section>/s)?.[0] ?? '';
}

test('CHAT-05 shows only current turn activity, with no speculative thinking or previous commands', t => {
	const first = activity([command, prompt]);
	t.true(first.includes('working'));
	t.true(first.includes('1m 05s'));
	t.false(first.includes('thinking'));
	t.false(first.includes('pnpm'));
	t.is(activity([prompt, command], {}, false), '');
	t.true(
		activity([prompt, {kind: 'agent', text: 'reply'}]).includes('writing'),
	);
	const thought = activity([prompt, {kind: 'thought', text: 'reported text'}]);
	t.true(thought.includes('thinking'));
	t.false(thought.includes('reported text'));
});

test('CHAT-05 CHAT-06 distinguishes execution, pending consent and cancellation', t => {
	const items = [prompt, command];
	const running = activity(items);
	t.true(running.includes('running command'));
	t.true(running.includes('pnpm test'));
	t.true(running.includes('1 tool'));
	const pending = {permissions: [{id: 'x', title: 'check', options: []}]};
	t.true(activity(items, pending).includes('waiting for approval'));
	t.false(activity(items, pending).includes('running command'));
	t.true(activity(items, pending, true, true).includes('stopping'));
	t.false(
		activity([prompt, {...command, status: 'completed'}]).includes(
			'running command',
		),
	);
});

test('CHAT-19 displays reported context only and separates it from plan progress', t => {
	const plan: TranscriptItem = {
		kind: 'plan',
		id: 'p',
		content: {
			kind: 'items',
			entries: [
				{content: 'verify', priority: 'high', status: 'in_progress'},
				{content: 'edit', priority: 'high', status: 'completed'},
			],
		},
	};
	const items = [prompt, plan];
	t.true(activity(items).includes('1/2 steps'));
	t.false(activity(items).includes('%'));
	t.true(
		activity(items, {context: {used: 20, size: 80}}).includes('25% context'),
	);
	t.false(activity(items, {context: {used: 20, size: 0}}).includes('%'));
});

test('CHAT-05 active tools take priority over pending work, with bounded previews', t => {
	const file = {...command, title: 'src/test.ts', toolKind: 'read'};
	const queued = {...command, id: 'next', status: 'pending'};
	t.true(activity([prompt, queued]).includes('tool pending'));
	const concurrent = activity([prompt, file, queued]);
	t.true(concurrent.includes('reading'));
	t.true(concurrent.includes('2 tools'));
	t.false(concurrent.includes('pnpm test'));
	t.false(
		activity([prompt, {...command, title: 'x'.repeat(300)}]).includes(
			'x'.repeat(201),
		),
	);
	t.true(
		activity([
			prompt,
			{kind: 'compaction', status: 'in_progress', id: 'c'},
		]).includes('compacting context'),
	);
	t.true(
		activity([prompt], {
			permissions: [{id: 'q', question: true, title: 'which?', options: []}],
		}).includes('waiting for your answer'),
	);
});
