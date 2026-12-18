import test, {type ExecutionContext} from 'ava';
import {appendToSnapshot} from '@/main/threads/thread-snapshot-log';
import {applyEvents, emptyTranscript} from '@/renderer/transcript';
import type {TurnEvent} from '@/shared/ipc';

const logOf = (events: TurnEvent[], limit?: number) => {
	const log: TurnEvent[] = [];
	for (const event of events)
		appendToSnapshot(log, [structuredClone(event)], limit);
	return log;
};

// Row ids derived from the first chunk differ; the renderer re-derives them.
const rendered = (events: TurnEvent[]) => {
	const transcript = applyEvents(emptyTranscript, structuredClone(events));
	return {
		...transcript,
		items: transcript.items.map(item => ({...item, rowId: undefined})),
	};
};

const sameTranscript = (t: ExecutionContext, events: TurnEvent[]) => {
	const log = logOf(events);
	t.deepEqual(rendered(log), rendered(events));
	return log;
};

const text = (value: string, messageId?: string): TurnEvent => ({
	type: 'text',
	text: value,
	...(messageId && {messageId}),
});
const context = (used: number): TurnEvent => ({
	type: 'context',
	used,
	size: 1000,
});

test('CHAT-05 message and thought chunks join, even between repeated usage updates', t => {
	const events: TurnEvent[] = [{type: 'user', text: 'prompt'}];
	for (let index = 0; index < 500; index++)
		events.push({type: 'thought', text: 'a'}, context(index));
	for (let index = 0; index < 500; index++)
		events.push(text('b', 'one'), context(index));
	events.push(text('c', 'two'), text('d'), text('e'));
	const log = sameTranscript(t, events);
	t.true(log.length <= 10, `${log.length} events`);
});

test('CHAT-05 separate messages, user rows and metadata are never joined away', t => {
	sameTranscript(t, [
		{type: 'user', text: 'one'},
		{type: 'user', text: 'two'},
		{type: 'user', text: 'three', messageId: 'u'},
		{type: 'user', text: ' more', messageId: 'u'},
		text('a'),
		{...text('b'), metadata: {durationMs: 1}},
		text('c'),
		{type: 'metadata', metadata: {usage: {inputTokens: 1}}},
		{type: 'user', text: 'four'},
		{...context(1), metadata: {usage: {outputTokens: 2}}},
		context(2),
		{type: 'mode', id: 'plan'},
		{type: 'mode', id: 'normal'},
		{type: 'commands', commands: [{name: 'a', description: 'a'}]},
		{type: 'commands', commands: []},
	]);
});

test('CHAT-05 snapshots keep structured replay attachments in order without changing canonical message text', t => {
	const messageId = 'replayed';
	const log = sameTranscript(t, [
		{type: 'user', messageId, text: 'Check '},
		{
			type: 'user',
			messageId,
			text: '[image not displayed]',
			displayText: '',
			attachmentSummary: [{name: 'Attached image', mimeType: 'image/png'}],
		},
		{type: 'user', messageId, text: 'and '},
		{
			type: 'user',
			messageId,
			text: '[resource: report.pdf (not opened)]',
			displayText: '',
			attachmentSummary: [{name: 'report.pdf', mimeType: 'application/pdf'}],
		},
		{type: 'user', messageId, text: 'compare.'},
	]);
	t.deepEqual(log, [
		{
			type: 'user',
			messageId,
			text: 'Check [image not displayed]and [resource: report.pdf (not opened)]compare.',
			displayText: 'Check and compare.',
			attachmentSummary: [
				{name: 'Attached image', mimeType: 'image/png'},
				{name: 'report.pdf', mimeType: 'application/pdf'},
			],
		},
	]);
});

test('CHAT-05 repeated tool, compaction and session message updates fold into one', t => {
	const events: TurnEvent[] = [
		{type: 'user', text: 'prompt'},
		{type: 'tool', id: 'a', title: 'read', status: 'pending', toolKind: 'read'},
	];
	for (let index = 0; index < 300; index++)
		events.push({
			type: 'tool',
			id: 'a',
			status: 'in_progress',
			title: undefined,
			details: index % 2 ? {output: `o${index}`} : {input: `i${index}`},
		});
	events.push({type: 'tool', id: 'a', status: 'completed'});
	events.push({type: 'tool', id: 'a', status: 'in_progress', title: 'late'});
	events.push({type: 'tool', id: 'a', status: 'in_progress', title: 'later'});
	events.push({type: 'tool', id: 'b', approvalOnly: true});
	events.push({type: 'tool', id: 'b', title: 'second'});
	for (let index = 0; index < 100; index++)
		events.push({type: 'compaction-chunk', id: 'c', text: 's'});
	for (let index = 0; index < 100; index++)
		events.push({type: 'session-message', id: 'm', text: 'x', append: true});
	const log = sameTranscript(t, events);
	t.true(log.length <= 10, `${log.length} events`);
});

test('CHAT-05 an answered permission leaves nothing behind and an open one stays', t => {
	const request = (id: string): TurnEvent => ({
		type: 'permission',
		request: {id, title: id, options: []},
	});
	const log = sameTranscript(t, [
		{type: 'user', text: 'prompt'},
		request('answered'),
		request('open'),
		text('a'),
		{type: 'permission-closed', id: 'answered'},
		text('b'),
	]);
	t.deepEqual(
		log.map(event => event.type),
		['user', 'permission', 'text'],
	);
});

test('PERF-04 a long session stays within its size limit and keeps the newest turns', t => {
	const limit = 20_000;
	const log: TurnEvent[] = [];
	for (let turn = 0; turn < 200; turn++)
		appendToSnapshot(
			log,
			[
				{type: 'user', text: `prompt ${turn}`},
				text(`reply ${turn} ${'x'.repeat(500)}`),
			],
			limit,
		);
	t.true(JSON.stringify(log).length <= limit);
	const rows = rendered(log).items;
	t.is(rows[0]?.kind, 'notice');
	t.is(rows.filter(item => item.kind === 'notice').length, 1);
	t.is(rows[1]?.kind, 'user');
	t.like(rows.at(-2), {kind: 'user', text: 'prompt 199'});
	t.like(rows.at(-1), {kind: 'agent'});
});

test('PERF-04 one oversized turn keeps its prompt and its newest output', t => {
	const limit = 20_000;
	const log: TurnEvent[] = [];
	appendToSnapshot(log, [{type: 'user', text: 'the prompt'}], limit);
	for (let index = 0; index < 400; index++)
		appendToSnapshot(
			log,
			[{type: 'tool', id: `t${index}`, title: 'y'.repeat(200)}],
			limit,
		);
	t.true(JSON.stringify(log).length <= limit);
	const rows = rendered(log).items;
	t.like(rows[0], {kind: 'user', text: 'the prompt'});
	t.is(rows[1]?.kind, 'notice');
	t.like(rows.at(-1), {kind: 'tool', id: 't399'});
});

test('PERF-04 a message that keeps growing is split so older parts can be dropped', t => {
	const limit = 400_000;
	const log: TurnEvent[] = [];
	appendToSnapshot(log, [{type: 'user', text: 'prompt'}], limit);
	for (let index = 0; index < 2000; index++)
		appendToSnapshot(log, [text('z'.repeat(1000))], limit);
	t.true(JSON.stringify(log).length <= limit);
	t.true(log.length > 3);
});

test('PERF-04 trimming never drops an open permission or the latest session state', t => {
	const limit = 20_000;
	const events: TurnEvent[] = [
		{type: 'user', text: 'prompt'},
		{type: 'commands', commands: [{name: 'help', description: 'help'}]},
		{type: 'mode', id: 'plan'},
		{type: 'permission', request: {id: 'open', title: 'run', options: []}},
	];
	for (let index = 0; index < 400; index++)
		events.push({type: 'tool', id: `t${index}`, title: 'y'.repeat(200)});
	const transcript = applyEvents(emptyTranscript, logOf(events, limit));
	t.deepEqual(
		transcript.permissions.map(request => request.id),
		['open'],
	);
	t.deepEqual(
		transcript.commands?.map(command => command.name),
		['help'],
	);
	t.is(transcript.mode, 'plan');
});
