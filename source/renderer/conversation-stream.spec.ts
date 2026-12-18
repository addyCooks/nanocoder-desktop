import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
	ConnectedConversationStream,
	ConversationStream,
} from '@/renderer/conversation-stream';
import {
	applyEvents,
	emptyTranscript,
	type TranscriptItem,
} from '@/renderer/transcript';

const render = (
	items: TranscriptItem[],
	running = false,
	showTokenUsage = true,
) =>
	renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: {...emptyTranscript, items},
			running,
			showTokenUsage,
			children: createElement('p', null, 'approval slot fixture'),
		}),
	);

test('a long resumed history renders one row per message and no agent label (PERF-03)', t => {
	const items = Array.from({length: 200}, (_, index): TranscriptItem[] => [
		{kind: 'user', text: `question ${index}`},
		{kind: 'agent', text: `answer ${index}`},
	]).flat();
	const html = render(items);
	t.is(html.match(/gate-message-user/g)?.length, 200);
	t.is(html.match(/gate-message-agent/g)?.length, 200);
	t.false(html.includes('stream-author-agent'));
});

test('user and assistant rows expose copy controls without changing message text or composer labels', t => {
	const first = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: {
				...emptyTranscript,
				items: [
					{kind: 'user', text: 'original user text', rowId: 'user-row'},
					{kind: 'agent', text: 'original **agent** text', rowId: 'agent-row'},
				],
			},
			running: false,
			onCopy() {},
		}),
	);
	t.is(first.match(/aria-label="copy text"/g)?.length, 2);
	t.false(first.includes('aria-label="copy message"'));
	t.false(first.includes('>copy<'));
});

test('empty streaming rows have no copy action and attachment summaries remain separate display text', t => {
	const html = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: {
				...emptyTranscript,
				items: [
					{
						kind: 'user',
						text: 'original',
						attachmentSummary: ['attached: fixture.ts'],
					},
					{kind: 'agent', text: ''},
				],
			},
			running: true,
			onCopy() {},
		}),
	);
	t.is(html.match(/aria-label="copy text"/g)?.length, 1);
	t.regex(
		html,
		/<div class="stream-plain" data-find-id="[^"]+">original<\/div>/,
	);
	t.true(html.includes('>attached: fixture.ts</li>'));
});

test('CHAT-05 sent attachments are typed static items and literal attachment prose stays in the message', t => {
	const html = render([
		{
			kind: 'user',
			text: 'attached: not-a-file.pdf',
			attachmentSummary: [
				{name: 'report.pdf', mimeType: 'application/pdf'},
				{name: 'notes.txt', mimeType: 'text/plain'},
				{name: 'fixture.ts', mimeType: 'text/plain'},
				{name: 'diagram.jpg', mimeType: 'image/png'},
				{name: 'unknown'},
				'browser page: localhost',
				'review comment: src/a.ts:1-2',
			],
		},
		{kind: 'user', text: '', attachmentSummary: [{name: 'notes.txt'}]},
	]);
	t.regex(html, /data-find-id="[^"]+">attached: not-a-file\.pdf<\/div>/);
	t.is(html.match(/aria-label="Attachments"/g)?.length, 2);
	t.is(html.match(/class="stream-file"/g)?.length, 6);
	for (const label of ['PDF', 'Text file', 'Code', 'Image', 'File'])
		t.true(html.includes(`>${label}</span>`), label);
	t.true(html.includes('>browser page: localhost</li>'));
	t.true(html.includes('>review comment: src/a.ts:1-2</li>'));
	t.notRegex(html, /<(?:button|a|img)\b/);
	t.notRegex(html, /data-find-id="[^"]+"><\/div>/);
});

test('CHAT-05 replayed attachment chunks keep copy text but render only the actual prose and file tiles', t => {
	const messageId = 'fixture-user';
	const transcript = applyEvents(emptyTranscript, [
		{type: 'user', messageId, text: 'Compare '},
		{
			type: 'user',
			messageId,
			text: '[resource: report.pdf (not opened)]',
			displayText: '',
			attachmentSummary: [{name: 'report.pdf'}],
		},
		{type: 'user', messageId, text: 'and '},
		{
			type: 'user',
			messageId,
			text: '[image not displayed]',
			displayText: '',
			attachmentSummary: [{name: 'Image', mimeType: 'image/png'}],
		},
		{type: 'user', messageId, text: 'these notes.'},
	]);
	t.like(transcript.items[0], {
		text: 'Compare [resource: report.pdf (not opened)]and [image not displayed]these notes.',
		displayText: 'Compare and these notes.',
	});
	const html = render(transcript.items);
	t.regex(html, /data-find-id="[^"]+">Compare and these notes\.<\/div>/);
	t.false(html.includes('[image not displayed]'));
	t.false(html.includes('(not opened)]'));
	t.is(html.match(/class="stream-file"/g)?.length, 2);
});

test('reported token and cost metadata show, with no agent label (CHAT-05 CHAT-19)', t => {
	const html = render([
		{kind: 'user', text: 'question'},
		{
			kind: 'agent',
			text: '# answer',
			metadata: {usage: {totalTokens: 20, cost: 0.01}},
		},
	]);
	t.false(html.includes('stream-author'));
	t.false(html.includes('>Nanocoder<'));
	t.true(html.includes('+20 tok'));
	t.true(html.includes('reported cost: 0.01'));
	t.true(html.includes('<h1>answer</h1>'));
	t.true(html.includes('approval slot fixture'));
	const absent = render([{kind: 'agent', text: 'no usage reported'}]);
	t.false(absent.includes('stream-token-chip'));
	t.false(absent.includes('reported context:'));
});

test('reported usage and turn details are hidden unless the setting is on', t => {
	const transcript = applyEvents(emptyTranscript, [
		{type: 'user', text: 'question'},
		{type: 'text', text: 'answer'},
		{type: 'metadata', metadata: {usage: {totalTokens: 17, cost: 0.02}}},
		{type: 'user', text: 'next'},
		{type: 'tool', id: 'tool', status: 'failed'},
		{type: 'metadata', metadata: {usage: {totalTokens: 31}, outcome: 'failed'}},
	]);
	const hidden = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript,
			running: false,
		}),
	);
	t.false(hidden.includes('stream-reported'));
	t.false(hidden.includes('turn details'));
	t.false(hidden.includes('reported cost'));
	t.true(hidden.includes('answer'));
	const shown = render(transcript.items);
	t.true(shown.includes('+17 tok'));
	t.true(shown.includes('reported cost: 0.02'));
	t.true(shown.includes('turn details'));
});

test('assistant-less turns show reported usage in their own turn row (CHAT-19)', t => {
	const transcript = applyEvents(emptyTranscript, [
		{type: 'user', text: 'first question'},
		{type: 'text', text: 'settled answer'},
		{
			type: 'metadata',
			metadata: {usage: {totalTokens: 17}, outcome: 'completed'},
		},
		{type: 'user', text: 'next question'},
		{type: 'tool', id: 'next-tool', status: 'failed'},
		{
			type: 'metadata',
			metadata: {usage: {totalTokens: 31}, outcome: 'failed'},
		},
	]);
	const html = render(transcript.items);
	t.regex(
		html,
		/<li class="gate-message-agent"[^>]*>(?:(?!<\/li>).)*\+17 tok(?:(?!<\/li>).)*completed(?:(?!<\/li>).)*settled answer(?:(?!<\/li>).)*<\/li>/,
	);
	t.regex(
		html,
		/<li class="gate-message-turn-metadata"[^>]*>(?:(?!<\/li>).)*turn details(?:(?!<\/li>).)*\+31 tok(?:(?!<\/li>).)*failed(?:(?!<\/li>).)*<\/li>/,
	);
	t.notRegex(
		html,
		/<li class="gate-message-agent"[^>]*>(?:(?!<\/li>).)*\+31 tok/,
	);
});

test('a cursor belongs only to the currently streaming last agent message (CHAT-05)', t => {
	const agent: TranscriptItem = {kind: 'agent', text: 'answer', at: 10000};
	t.false(render([agent], true).includes('stream-message-actions'));
	t.true(render([agent], true).includes('stream-cursor'));
	t.false(render([agent]).includes('stream-cursor'));
	t.false(
		render(
			[agent, {kind: 'tool', id: 't', title: 'tool', status: 'in_progress'}],
			true,
		).includes('stream-cursor'),
	);
});

test('reasoning has its own label and tool details expand through native disclosure (CHAT-05)', t => {
	const html = render([
		{kind: 'thought', text: 'reasoning fixture'},
		{
			kind: 'tool',
			id: 't',
			title: 'fixture tool',
			status: 'in_progress',
			details: {input: '<script>fixture</script>', content: ['fixture result']},
		},
	]);
	t.true(html.includes('stream-reasoning'));
	t.true(html.includes('reasoning fixture'));
	t.true(html.includes('<details'));
	t.true(html.includes('<summary'));
	t.true(html.includes('spinner'));
	t.true(html.includes('running'));
	t.true(html.includes('&lt;script&gt;fixture&lt;/script&gt;'));
	t.notRegex(html, /<script\b/i);
});

test('tool status always has a word and a result glyph (CHAT-05)', t => {
	for (const [status, glyph] of [
		['completed', '✓'],
		['failed', '✕'],
		['pending', '○'],
	]) {
		const html = render([
			{kind: 'tool', id: 't', title: 'fixture tool', status},
		]);
		t.true(html.includes(glyph));
		t.true(html.includes(status));
	}
});

test('approval without a reported result has one spoken tool outcome', t => {
	const html = render([
		{
			kind: 'tool',
			id: 'approved',
			title: 'inspect file',
			status: 'completed',
			approvalOnly: true,
		},
	]);
	t.true(html.includes('approved · execution result not reported'));
	t.false(html.includes('>completed<'));
});

test('subagent and file-plan rows are inert truthful display, not child capabilities (ACP-12)', t => {
	const html = render([
		{kind: 'subagent', id: 'child', title: 'fixture child', state: null},
		{
			kind: 'plan',
			id: 'p',
			content: {kind: 'file', uri: 'file:///fixture/plan.md'},
		},
	]);
	t.true(html.includes('fixture child'));
	t.true(html.includes('state not reported'));
	t.true(html.includes('plan file not opened'));
	t.notRegex(html, /<button|<a\b|\shref=|\ssrc=/);
	t.false(html.includes('stop whole turn'));
});

test('context is shown only from an actual usage_update, never turn token totals (CHAT-19)', t => {
	const transcript = applyEvents(emptyTranscript, [
		{
			type: 'context',
			used: 12,
			size: 100,
			cost: {amount: 0.5, currency: 'USD'},
		},
	]);
	const html = renderToStaticMarkup(
		createElement(ConversationStream, {transcript, running: false}),
	);
	t.false(html.includes('role="progressbar"'));
	t.true(html.includes('reported context: 12 / 100 tokens'));
	t.true(html.includes('session cost: 0.5 USD'));
});

test('finished reasoning and completed tools fold while reported failures start open', t => {
	const html = render([
		{kind: 'thought', text: 'finished reasoning fixture'},
		{
			kind: 'tool',
			id: 'done',
			title: 'done',
			status: 'completed',
			details: {output: 'routine output'},
		},
		{
			kind: 'tool',
			id: 'bad',
			title: 'bad',
			status: 'failed',
			details: {output: 'reported failure'},
		},
	]);
	t.regex(html, /<details class="stream-reasoning">/);
	t.regex(html, /<details open="">/);
	t.true(html.includes('reported failure'));
	t.true(html.includes('routine output'));
});

test('the agent footer shows the message time before copy, with no agent label (A2 C-22 C-23 C-28)', t => {
	const at = new Date(2026, 9, 31, 10, 42).getTime();
	const html = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: {
				...emptyTranscript,
				items: [
					{kind: 'user', text: 'question', at},
					{kind: 'thought', text: 'thinking'},
					{
						kind: 'tool',
						id: 't',
						title: 'src/export.ts',
						status: 'completed',
						toolKind: 'read',
					},
					{kind: 'agent', text: 'answer', at: at + 5000},
				],
			},
			running: false,
			onCopy() {},
			now: () => new Date(2026, 9, 31, 12, 0).getTime(),
		}),
	);
	t.false(html.includes('stream-author-agent'));
	t.regex(
		html,
		/<li class="gate-message-agent"[^>]*>(?:(?!<\/li>).)*<div class="stream-message-actions"><time class="stream-time" dateTime="[^"]+">10:42 AM<\/time><button[^>]*aria-label="copy text"/,
	);
	t.true(html.includes('today · 10:42'));
	t.false(html.includes('you <time'));
	t.true(html.includes('stream-author"><time'));
	t.true(html.includes('reasoning · reported by Nanocoder'));
});

test('untimed history omits the day label and times (A2)', t => {
	const html = render([
		{kind: 'user', text: 'old question'},
		{kind: 'agent', text: 'old answer'},
	]);
	t.false(html.includes('saved history'));
	t.false(html.includes('stream-day-label'));
	t.false(html.includes('<time'));
});

test('a failed turn shows the supplied notice in place of the failure row (B-32 B-33)', t => {
	const notice = createElement('p', null, 'notice fixture');
	const withNotice = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: {
				...emptyTranscript,
				items: [
					{kind: 'user', text: 'question'},
					{kind: 'failure', text: 'stopped'},
				],
			},
			running: false,
			failureNotice: notice,
		}),
	);
	t.true(withNotice.includes('notice fixture'));
	t.false(withNotice.includes('failed turn: stopped'));
	t.true(
		render([{kind: 'failure', text: 'stopped'}]).includes(
			'failed turn: stopped',
		),
	);
});

test('the stop reason stays in a data attribute and shows a line only when it is not end_turn (C-26)', t => {
	const agent = {
		...emptyTranscript,
		items: [{kind: 'agent' as const, text: 'done'}],
	};
	const normal = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: agent,
			running: false,
			stopReason: 'end_turn',
		}),
	);
	t.true(normal.includes('data-stop-reason="end_turn"'));
	t.false(normal.includes('stream-turn-note'));
	t.false(normal.includes('turn ended'));
	const interrupted = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: agent,
			running: false,
			stopReason: 'cancelled',
		}),
	);
	t.true(interrupted.includes('turn interrupted'));
});

test('consecutive tool calls share one panel with fold, status and verb rows (C-17 C-18 C-19)', t => {
	const html = render([
		{
			kind: 'tool',
			id: 'a',
			title: 'src/export.ts',
			status: 'completed',
			toolKind: 'read',
		},
		{
			kind: 'tool',
			id: 'b',
			title: 'src/export.ts',
			status: 'in_progress',
			toolKind: 'edit',
		},
	]);
	t.true(html.includes('stream-tool-first'));
	t.true(html.includes('stream-tool-last'));
	t.true(html.includes('running'));
	t.true(html.includes('waiting for Nanocoder&#x27;s tool result'));
	t.false(html.includes('tool <code'));
	t.false(html.includes(': completed'));
});

test('a running tool row shows its kind once and its reported title once (C-19)', t => {
	const html = render(
		[
			{
				kind: 'tool',
				id: 'c',
				title: 'execute_bash: pnpm test:unit -- export',
				status: 'in_progress',
				toolKind: 'execute',
			},
		],
		true,
	);
	t.true(html.includes('<span class="stream-tool-verb">execute </span>'));
	t.regex(
		html,
		/<p class="stream-tool-detail" data-find-id="[^"]+">execute_bash: pnpm test:unit -- export<\/p>/,
	);
	t.false(html.includes('class="stream-tool-name"'));
});

test('a finished tool row shows its kind word once, dropping it when the title already has it', t => {
	const kept = render([
		{
			kind: 'tool',
			id: 'e',
			title: 'src/export.ts',
			status: 'completed',
			toolKind: 'read',
		},
	]);
	t.true(kept.includes('<span class="stream-tool-verb">read </span>'));
	const once = render([
		{
			kind: 'tool',
			id: 'f',
			title: 'read src/export.ts',
			status: 'completed',
			toolKind: 'read',
		},
	]);
	t.false(once.includes('<span class="stream-tool-verb">read </span>'));
	t.regex(
		once,
		/<code class="stream-tool-name" data-find-id="[^"]+">read src\/export\.ts<\/code>/,
	);
});

test('find marks each searchable field, and an active match in a closed disclosure opens it', t => {
	const items: TranscriptItem[] = [
		{kind: 'user', text: 'api question', messageId: 'u1'},
		{
			kind: 'tool',
			id: 'call-1',
			title: 'read src/api.ts',
			status: 'completed',
			details: {
				locations: [{path: 'src/api.ts', line: 12}],
				content: ['api line'],
			},
		},
	];
	const closed = render(items);
	t.true(closed.includes('data-row-key="user:u1:0"'));
	t.true(closed.includes('data-find-id="user:u1:0:user:0"'));
	t.true(closed.includes('data-find-id="tool:call-1:0:tool-title:0"'));
	t.true(closed.includes('data-find-id="tool:call-1:0:tool-location:0"'));
	t.true(closed.includes('data-find-id="tool:call-1:0:tool-content:0"'));
	t.false(closed.includes('<details open'));
	const found = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: {...emptyTranscript, items},
			running: false,
			find: {
				query: 'api',
				activeId: 'tool:call-1:0:tool-content:0:0',
				activeTarget: {
					rowKey: 'tool:call-1:0',
					itemIndex: 1,
					field: 'tool-content',
					fieldIndex: 0,
					folded: true,
				},
				revision: 1,
			},
		}),
	);
	t.true(found.includes('<details open=""'));
});

test('a delegated run title is findable through its progress line', t => {
	const html = render(
		[
			{
				kind: 'tool',
				id: 'd',
				title: 'delegate api work',
				status: 'in_progress',
				delegation: {history: false, task: 'api task'},
			},
		],
		true,
	);
	t.true(html.includes('data-find-id="tool:d:0:tool-title:0"'));
});

test('FILE-03 only main-annotated project locations and plan file URIs render as open buttons', t => {
	const html = renderToStaticMarkup(
		createElement(ConversationStream, {
			transcript: {
				...emptyTranscript,
				items: [
					{
						kind: 'tool',
						id: 't1',
						title: 'read',
						status: 'completed',
						details: {
							locations: [
								{
									path: '/project/src/app.ts',
									line: 14,
									projectFile: {path: 'src/app.ts', line: 14},
								},
								{
									path: '/outside/secret.txt',
									line: 2,
								},
							],
						},
					},
					{
						kind: 'plan',
						content: {
							kind: 'file',
							uri: 'file:///project/docs/plan.md#L7',
							projectFile: {path: 'docs/plan.md', line: 7},
						},
					},
					{
						kind: 'plan',
						content: {
							kind: 'file',
							uri: 'https://example.com/plan.md',
						},
					},
				],
			},
			running: false,
			onOpenFile() {},
		}),
	);
	t.true(
		html.includes(
			'aria-label="open src/app.ts at line 14">src/app.ts:14</button>',
		),
	);
	t.true(
		html.includes(
			'aria-label="open docs/plan.md at line 7">docs/plan.md:7</button>',
		),
	);
	t.false(html.includes('open /outside/secret.txt'));
	t.true(html.includes('>/outside/secret.txt:2</p>'));
	t.true(
		html.includes(
			'plan file not opened: <code>https://example.com/plan.md</code>',
		),
	);
});

test('the connected stream shows the transcript it reads from its store (CHAT-03, PERF-04)', t => {
	const html = renderToStaticMarkup(
		createElement(ConnectedConversationStream, {
			running: false,
			subscribeTranscript: () => () => {},
			getTranscript: () => ({
				...emptyTranscript,
				items: [{kind: 'user', text: 'question from the store'}],
			}),
		}),
	);
	t.true(html.includes('question from the store'));
});
