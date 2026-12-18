import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {SessionUpdate} from '@agentclientprotocol/sdk';
import test from 'ava';
import {toTurnEvent} from '@/main/nanocoder/turn-events';

test('maps agent text', t => {
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'agent_message_chunk',
			content: {type: 'text', text: 'Hello'},
		}),
		{type: 'text', text: 'Hello'},
	);
});

test('maps a user message only when building history', t => {
	const chunk = {
		sessionUpdate: 'user_message_chunk' as const,
		content: {type: 'text' as const, text: 'Earlier question'},
	};
	t.deepEqual(toTurnEvent(chunk, {history: true}), {
		type: 'user',
		text: 'Earlier question',
	});
	// A live echo would show the message twice, because the UI adds it when it is sent.
	t.is(toTurnEvent(chunk), undefined);
	t.is(toTurnEvent(chunk, {history: false}), undefined);
	t.deepEqual(
		toTurnEvent(
			{
				sessionUpdate: 'user_message_chunk',
				content: {type: 'image', data: 'AA==', mimeType: 'image/png'},
			},
			{history: true},
		),
		{
			type: 'user',
			text: '[image not displayed]',
			displayText: '',
			attachmentSummary: [{name: 'Attached image', mimeType: 'image/png'}],
		},
	);
});

test('CHAT-05 structured file replay projects only a leaf name and media type', t => {
	const replay = (
		content: Extract<
			SessionUpdate,
			{sessionUpdate: 'user_message_chunk'}
		>['content'],
	) =>
		toTurnEvent(
			{sessionUpdate: 'user_message_chunk', content},
			{history: true},
		);
	t.like(
		replay({
			type: 'resource_link',
			uri: 'file:///private/dir/test.pdf',
			name: 'dir/test.pdf',
			mimeType: 'application/pdf',
		}),
		{
			displayText: '',
			attachmentSummary: [{name: 'test.pdf', mimeType: 'application/pdf'}],
		},
	);
	const embedded = replay({
		type: 'resource',
		resource: {uri: 'file:///private/dir/a%20b.txt', text: 'private text'},
	});
	t.deepEqual(embedded, {
		type: 'user',
		text: '[embedded resource not displayed]',
		displayText: '',
		attachmentSummary: [{name: 'a b.txt'}],
	});
	t.deepEqual(
		replay({
			type: 'resource_link',
			uri: 'https://example.invalid/private.pdf',
			name: 'external link',
		}),
		{type: 'user', text: '[resource: external link (not opened)]'},
	);
});

test('drops an empty text chunk, which only carries metadata', t => {
	for (const sessionUpdate of [
		'agent_message_chunk',
		'user_message_chunk',
	] as const) {
		t.is(
			toTurnEvent(
				{sessionUpdate, content: {type: 'text', text: ''}},
				{history: true},
			),
			undefined,
		);
	}
});

test('represents unsupported media without forwarding resource data (CHAT-05)', t => {
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'agent_message_chunk',
			content: {type: 'image', data: 'AA==', mimeType: 'image/png'},
		}),
		{type: 'text', text: '[image not displayed]'},
	);
});

const updates: {update: SessionUpdate; expected: unknown}[] = [
	{
		update: {
			sessionUpdate: 'plan',
			entries: [{content: 'test first', priority: 'high', status: 'pending'}],
		},
		expected: {
			type: 'plan',
			id: null,
			content: {
				kind: 'items',
				entries: [{content: 'test first', priority: 'high', status: 'pending'}],
			},
		},
	},
	{
		update: {
			sessionUpdate: 'plan_update',
			plan: {type: 'markdown', planId: 'p', content: '# plan'},
		},
		expected: {
			type: 'plan',
			id: 'p',
			content: {kind: 'markdown', text: '# plan'},
		},
	},
	{
		update: {
			sessionUpdate: 'plan_update',
			plan: {type: 'file', planId: 'p', uri: 'file:///fixture/plan.md'},
		},
		expected: {
			type: 'plan',
			id: 'p',
			content: {kind: 'file', uri: 'file:///fixture/plan.md'},
		},
	},
	{
		update: {sessionUpdate: 'plan_removed', planId: 'p'},
		expected: {type: 'plan', id: 'p', content: null},
	},
	{
		update: {sessionUpdate: 'current_mode_update', currentModeId: 'plan'},
		expected: {type: 'mode', id: 'plan'},
	},
	{
		update: {
			sessionUpdate: 'config_option_update',
			configOptions: [
				{id: 'thinking', name: 'thinking', type: 'boolean', currentValue: true},
			],
		},
		expected: {
			type: 'config',
			options: [{id: 'thinking', name: 'thinking', value: true}],
		},
	},
	{
		update: {
			sessionUpdate: 'session_info_update',
			title: 'owned by thread service',
			updatedAt: '2026-10-27T12:00:00Z',
		},
		expected: undefined,
	},
	{
		update: {
			sessionUpdate: 'usage_update',
			used: 12,
			size: 100,
			cost: {amount: 0.5, currency: 'USD'},
		},
		expected: {
			type: 'context',
			used: 12,
			size: 100,
			cost: {amount: 0.5, currency: 'USD'},
		},
	},
	{
		update: {
			sessionUpdate: 'notice',
			severity: 'warning',
			title: 'fixture warning',
			description: 'plain detail',
		},
		expected: {
			type: 'notice',
			severity: 'warning',
			title: 'fixture warning',
			description: 'plain detail',
		},
	},
	{
		update: {
			sessionUpdate: 'compaction_update',
			compactionId: 'c',
			status: 'completed',
			summary: [{type: 'text', text: 'shorter context'}],
			error: null,
		},
		expected: {
			type: 'compaction',
			id: 'c',
			status: 'completed',
			summary: 'shorter context',
			error: null,
		},
	},
	{
		update: {
			sessionUpdate: 'compaction_summary_chunk',
			compactionId: 'c',
			content: {type: 'text', text: 'next'},
		},
		expected: {type: 'compaction-chunk', id: 'c', text: 'next'},
	},
	{
		update: {
			sessionUpdate: 'subagent_update',
			sessionId: 'child',
			title: 'investigate',
			state: {state: 'running'},
			capabilities: {cancel: {}},
		},
		expected: {
			type: 'subagent',
			id: 'child',
			title: 'investigate',
			state: 'running',
		},
	},
	{
		update: {
			sessionUpdate: 'session_message',
			messageId: 'm',
			senderSessionId: 'child',
			content: [{type: 'text', text: 'message'}],
		},
		expected: {
			type: 'session-message',
			id: 'm',
			sender: 'child',
			text: 'message',
			append: false,
		},
	},
	{
		update: {
			sessionUpdate: 'session_message_chunk',
			messageId: 'm',
			recipientSessionId: 'child',
			content: {type: 'text', text: 'next'},
		},
		expected: {
			type: 'session-message',
			id: 'm',
			recipient: 'child',
			text: 'next',
			append: true,
		},
	},
];

for (const [index, {update, expected}] of updates.entries()) {
	test(`maps SDK update ${index}: ${update.sessionUpdate} (ACP-12 CHAT-05)`, t => {
		t.deepEqual(toTurnEvent(update), expected);
	});
}

test('preserves message IDs to keep distinct agent messages distinct (CHAT-05)', t => {
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'agent_message_chunk',
			messageId: 'answer-2',
			content: {type: 'text', text: 'answer'},
		}),
		{type: 'text', text: 'answer', messageId: 'answer-2'},
	);
});

test('tool details are bounded text and content arrays replace rather than append (CHAT-05)', t => {
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'tool_call_update',
			toolCallId: 'tool',
			content: [
				{type: 'diff', path: '/fixture/a', oldText: 'old', newText: 'new'},
			],
			rawOutput: {result: 'fixture'},
			locations: [{path: '/fixture/a', line: 3}],
		}),
		{
			type: 'tool',
			id: 'tool',
			title: undefined,
			status: undefined,
			details: {
				content: ['diff /fixture/a\n---\nold\n+++\nnew'],
				output: '{"result":"fixture"}',
				locations: [{path: '/fixture/a', line: 3}],
			},
		},
	);
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'tool_call_update',
			toolCallId: 'tool',
			content: [],
		}),
		{
			type: 'tool',
			id: 'tool',
			title: undefined,
			status: undefined,
			details: {content: []},
		},
	);
});

test('maps a tool call and its updates', t => {
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'tool_call',
			toolCallId: 'c1',
			title: 'execute_bash: ls',
		}),
		{type: 'tool', id: 'c1', title: 'execute_bash: ls', status: 'pending'},
	);
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'tool_call',
			toolCallId: 'c1',
			title: 'execute_bash: ls',
			status: 'in_progress',
		}),
		{type: 'tool', id: 'c1', title: 'execute_bash: ls', status: 'in_progress'},
	);
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'tool_call_update',
			toolCallId: 'c1',
			status: 'completed',
		}),
		{type: 'tool', id: 'c1', title: undefined, status: 'completed'},
	);
});

test('maps reasoning without treating it as an agent answer (CHAT-05)', t => {
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'agent_thought_chunk',
			content: {type: 'text', text: 'hmm'},
		}),
		{type: 'thought', text: 'hmm'},
	);
});

test('maps advertised commands and input hints without inventing desktop help (CHAT-20)', t => {
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'available_commands_update',
			availableCommands: [
				{name: 'review', description: 'Review a change', input: {hint: 'path'}},
			],
		}),
		{
			type: 'commands',
			commands: [
				{name: 'review', description: 'Review a change', inputHint: 'path'},
			],
		},
	);
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'available_commands_update',
			availableCommands: [],
		}),
		{type: 'commands', commands: []},
	);
});

test('preserves replay usage duration and outcome on an empty chunk (ACP-12 CHAT-19)', t => {
	t.deepEqual(
		toTurnEvent(
			{
				sessionUpdate: 'agent_message_chunk',
				content: {type: 'text', text: ''},
				_meta: {
					'nanocoder/response-usage': {
						inputTokens: 12,
						outputTokens: 8,
						totalTokens: 20,
						cost: 0.01,
					},
					'nanocoder/durationMs': 42,
					'nanocoder/outcome': 'completed',
					'nanocoder/artifacts': [{kind: 'task', path: '/fixture/task.md'}],
				},
			},
			{history: true},
		),
		{
			type: 'metadata',
			metadata: {
				usage: {inputTokens: 12, outputTokens: 8, totalTokens: 20, cost: 0.01},
				durationMs: 42,
				outcome: 'completed',
				artifacts: [{kind: 'task', path: '/fixture/task.md'}],
			},
		},
	);
});

test('projects known vendor fields without copying unknown payloads (ACP-12)', t => {
	t.deepEqual(
		toTurnEvent({
			sessionUpdate: 'agent_message_chunk',
			content: {type: 'text', text: 'answer'},
			_meta: {
				'nanocoder/usage': {cost: 0.01, privatePayload: 'synthetic-private'},
				unknown: {privatePayload: 'synthetic-private'},
			},
		}),
		{type: 'text', text: 'answer', metadata: {usage: {cost: 0.01}}},
	);
});

test('malformed vendor fields report fixed names without copying payloads (ACP-12)', t => {
	const fields: string[] = [];
	const event = toTurnEvent(
		{
			sessionUpdate: 'agent_message_chunk',
			content: {type: 'text', text: 'answer'},
			_meta: {
				'nanocoder/usage': {cost: -1},
				'nanocoder/response-usage': {totalTokens: 'synthetic-private'},
				'nanocoder/durationMs': Number.POSITIVE_INFINITY,
				'nanocoder/outcome': 'synthetic-private',
				'nanocoder/artifacts': [{kind: 'task', path: 42}],
			},
		},
		{onMalformed: field => fields.push(field)},
	);
	t.deepEqual(event, {type: 'text', text: 'answer'});
	t.deepEqual(fields, [
		'nanocoder/usage',
		'nanocoder/response-usage',
		'nanocoder/durationMs',
		'nanocoder/outcome',
		'nanocoder/artifacts',
	]);
	t.false(JSON.stringify({event, fields}).includes('synthetic-private'));
});

const map = (update: unknown, history = false) =>
	toTurnEvent(update as SessionUpdate, {history});

test('media, terminal content and unserialisable tool values are named, never forwarded (CHAT-05)', t => {
	t.deepEqual(
		map({
			sessionUpdate: 'agent_message_chunk',
			content: {type: 'audio', data: 'AA==', mimeType: 'audio/wav'},
		}),
		{type: 'text', text: '[audio not played]'},
	);
	const tool = map({
		sessionUpdate: 'tool_call_update',
		toolCallId: 'call',
		content: [
			{type: 'terminal', terminalId: 'secret-terminal'},
			{
				type: 'content',
				content: {
					type: 'resource',
					resource: {uri: 'file:///secret', text: 'secret'},
				},
			},
			{
				type: 'content',
				content: {type: 'resource_link', name: 'notes', uri: 'file:///x'},
			},
		],
		rawInput: 'plain input',
		rawOutput: {big: 1n},
	}) as {details?: Record<string, unknown>};
	t.deepEqual(tool.details?.content, [
		'[agent terminal output unavailable]',
		'[embedded resource not displayed]',
		'[resource: notes (not opened)]',
	]);
	t.is(tool.details?.input, 'plain input');
	t.is(tool.details?.output, '[unavailable]');
	t.false(JSON.stringify(tool).includes('secret'));
});

test('notices are live only; compaction, subagent and session messages keep nulls distinct (CHAT-05 SUB-01)', t => {
	const notice = {
		sessionUpdate: 'notice',
		severity: 'warning',
		title: 'Heads up',
		description: 'Details',
	};
	t.deepEqual(map(notice), {
		type: 'notice',
		severity: 'warning',
		title: 'Heads up',
		description: 'Details',
	});
	t.is(map(notice, true), undefined);
	t.deepEqual(
		map({
			sessionUpdate: 'compaction_update',
			compactionId: 'c',
			status: 'failed',
			summary: null,
			error: 'too long',
		}),
		{
			type: 'compaction',
			id: 'c',
			status: 'failed',
			summary: null,
			error: 'too long',
		},
	);
	t.deepEqual(
		map({
			sessionUpdate: 'compaction_update',
			compactionId: 'c',
			status: 'done',
			summary: [{type: 'text', text: 'short'}],
			error: null,
		}),
		{
			type: 'compaction',
			id: 'c',
			status: 'done',
			summary: 'short',
			error: null,
		},
	);
	t.deepEqual(
		map({
			sessionUpdate: 'subagent_update',
			sessionId: 's',
			title: null,
			description: 'Reviewing',
			state: {state: 'invented'},
		}),
		{
			type: 'subagent',
			id: 's',
			title: null,
			description: 'Reviewing',
			state: 'unknown',
		},
	);
	t.deepEqual(
		map({
			sessionUpdate: 'subagent_update',
			sessionId: 's',
			title: 'Reviewer',
			description: null,
			state: null,
		}),
		{
			type: 'subagent',
			id: 's',
			title: 'Reviewer',
			description: null,
			state: null,
		},
	);
	t.deepEqual(
		map({
			sessionUpdate: 'session_message_chunk',
			messageId: 'm',
			senderSessionId: 'a',
			recipientSessionId: 'b',
			content: {type: 'text', text: 'hello'},
		}),
		{
			type: 'session-message',
			id: 'm',
			sender: 'a',
			recipient: 'b',
			text: 'hello',
			append: true,
		},
	);
	t.deepEqual(
		map({sessionUpdate: 'session_message', messageId: 'm', content: null}),
		{type: 'session-message', id: 'm', text: '', append: false},
	);
	t.deepEqual(
		map({
			sessionUpdate: 'session_message',
			messageId: 'm',
			content: [
				{type: 'text', text: 'one'},
				{type: 'text', text: 'two'},
			],
		}),
		{type: 'session-message', id: 'm', text: 'one\ntwo', append: false},
	);
	t.is(map({sessionUpdate: 'invented_update'}), undefined);
});

test('optional fields stay absent and bounded plans and usage keep only safe values (CHAT-05 ACP-12)', t => {
	t.deepEqual(
		map({
			sessionUpdate: 'plan_update',
			plan: {
				type: 'items',
				planId: 'p',
				entries: [{content: 'step', priority: 'high', status: 'pending'}],
			},
		}),
		{
			type: 'plan',
			id: 'p',
			content: {
				kind: 'items',
				entries: [{content: 'step', priority: 'high', status: 'pending'}],
			},
		},
	);
	t.deepEqual(
		map({
			sessionUpdate: 'usage_update',
			used: 10,
			size: 100,
			cost: {amount: -1, currency: 'GBP'},
		}),
		{type: 'context', used: 10, size: 100},
	);
	t.deepEqual(
		map({sessionUpdate: 'notice', severity: 'info', title: 'Only a title'}),
		{type: 'notice', severity: 'info', title: 'Only a title'},
	);
	t.deepEqual(
		map({
			sessionUpdate: 'compaction_update',
			compactionId: 'c',
			status: 'started',
		}),
		{type: 'compaction', id: 'c', status: 'started'},
	);
	t.deepEqual(map({sessionUpdate: 'subagent_update', sessionId: 's'}), {
		type: 'subagent',
		id: 's',
	});
	t.deepEqual(map({sessionUpdate: 'session_message', messageId: 'm'}), {
		type: 'session-message',
		id: 'm',
		append: false,
	});
});

test('annotates recognised in-project tool locations and keeps every refused class plain (SEC-03)', t => {
	const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'nd-loc-')));
	t.teardown(() => rmSync(base, {recursive: true, force: true}));
	const root = path.join(base, 'project');
	const outside = path.join(base, 'outside');
	mkdirSync(path.join(root, 'src'), {recursive: true});
	mkdirSync(path.join(root, '.git'), {recursive: true});
	mkdirSync(outside, {recursive: true});
	const target = path.join(root, 'src', 'index.ts');
	writeFileSync(target, 'export const ok = 1;\n');
	writeFileSync(path.join(root, '.git', 'config'), '[core]\n');
	writeFileSync(path.join(outside, 'secret.txt'), 'nope\n');
	let hasLinks = true;
	try {
		symlinkSync(target, path.join(root, 'alias.ts'));
		symlinkSync(
			path.join(outside, 'secret.txt'),
			path.join(root, 'escape.txt'),
		);
		symlinkSync(
			path.join(root, '.git', 'config'),
			path.join(root, 'git-link.txt'),
		);
	} catch {
		hasLinks = false;
	}

	const event = toTurnEvent(
		{
			sessionUpdate: 'tool_call_update',
			toolCallId: 't1',
			locations: [
				{path: target, line: 12},
				{path: 'src/index.ts'},
				{path: target, line: 0},
				{path: target, line: -4},
				{path: target, line: 1.5},
				{path: target, line: 99_999_999},
				{path: path.join(outside, 'secret.txt'), line: 1},
				{path: '../outside/secret.txt', line: 1},
				{path: path.join(root, 'src')},
				{path: root},
				{path: ''},
				{path: path.join(root, '.git', 'config')},
				{path: '.git/config'},
				{path: 'src/missing.ts'},
				{path: 'src/index.ts\u0000'},
				{path: 'src/../src/index.ts'},
				...(hasLinks
					? [
							{path: path.join(root, 'alias.ts'), line: 3},
							{path: path.join(root, 'escape.txt'), line: 1},
							{path: path.join(root, 'git-link.txt'), line: 1},
						]
					: []),
			],
		},
		{projectRoot: root},
	);
	t.is(event?.type, 'tool');
	if (event?.type !== 'tool') return;
	const locations = event.details?.locations ?? [];
	t.deepEqual(locations[0].projectFile, {path: 'src/index.ts', line: 12});
	t.deepEqual(locations[1].projectFile, {path: 'src/index.ts'});
	// Invalid lines never attach a line number.
	t.deepEqual(locations[2].projectFile, {path: 'src/index.ts'});
	t.deepEqual(locations[3].projectFile, {path: 'src/index.ts'});
	t.deepEqual(locations[4].projectFile, {path: 'src/index.ts'});
	t.deepEqual(locations[5].projectFile, {path: 'src/index.ts'});
	// Outside-root, traversal, directories, root, .git, missing and malformed stay plain.
	for (let index = 6; index <= 15; index++) {
		t.is(locations[index].projectFile, undefined, `location ${index}`);
	}
	if (hasLinks) {
		t.deepEqual(locations[16].projectFile, {path: 'src/index.ts', line: 3});
		t.is(locations[17].projectFile, undefined);
		t.is(locations[18].projectFile, undefined);
	}

	// Non-regular files (such as FIFOs or devices) stay plain text.
	const nonFile = toTurnEvent(
		{
			sessionUpdate: 'tool_call_update',
			toolCallId: 't2',
			locations: [{path: target, line: 1}],
		},
		{projectRoot: root, locationOptions: {isRegularFile: () => false}},
	);
	t.is(
		nonFile?.type === 'tool'
			? nonFile.details?.locations?.[0].projectFile
			: 'wrong',
		undefined,
	);
});

test('annotates recognised file:// plan URIs inside the project and refuses all other URIs (SEC-03)', t => {
	const base = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-plan-')),
	);
	t.teardown(() => rmSync(base, {recursive: true, force: true}));
	const root = path.join(base, 'project');
	const outside = path.join(base, 'outside');
	mkdirSync(path.join(root, 'docs'), {recursive: true});
	mkdirSync(path.join(root, '.git'), {recursive: true});
	mkdirSync(outside, {recursive: true});
	const planFile = path.join(root, 'docs', 'plan.md');
	writeFileSync(planFile, '# plan\n');
	writeFileSync(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
	writeFileSync(path.join(outside, 'plan.md'), '# outside\n');
	let hasLinks = true;
	try {
		symlinkSync(
			path.join(outside, 'plan.md'),
			path.join(root, 'docs', 'escape.md'),
		);
	} catch {
		hasLinks = false;
	}

	const mapPlan = (uri: string) =>
		toTurnEvent(
			{
				sessionUpdate: 'plan_update',
				plan: {type: 'file', planId: 'p1', uri},
			},
			{projectRoot: root},
		);

	const okUri = pathToFileURL(planFile).href;
	const plain = mapPlan(okUri);
	t.deepEqual(
		plain?.type === 'plan' && plain.content?.kind === 'file'
			? plain.content.projectFile
			: null,
		{path: 'docs/plan.md'},
	);

	const withLine = mapPlan(`${okUri}#L7`);
	t.deepEqual(
		withLine?.type === 'plan' && withLine.content?.kind === 'file'
			? withLine.content.projectFile
			: null,
		{path: 'docs/plan.md', line: 7},
	);

	const localhostUrl = new URL(okUri);
	localhostUrl.hostname = 'localhost';
	const localhostPlan = mapPlan(localhostUrl.href);
	t.deepEqual(
		localhostPlan?.type === 'plan' && localhostPlan.content?.kind === 'file'
			? localhostPlan.content.projectFile
			: null,
		{path: 'docs/plan.md'},
	);

	const refused = [
		'https://example.com/plan.md',
		'http://127.0.0.1:3000/plan.md',
		'javascript:alert(1)',
		'data:text/plain,hello',
		`file:${planFile}`,
		`${okUri.replace('/docs/plan.md', '/docs/../docs/plan.md')}`,
		`${okUri.replace('/docs/plan.md', '/docs/%2e%2e/docs/plan.md')}`,
		`${okUri.replace('/docs/plan.md', '/docs\\..\\docs/plan.md')}`,
		`${okUri.replace('/docs/plan.md', '/docs/%5c../docs/plan.md')}`,
		`${okUri.replace('/docs/plan.md', '/docs/.\t./docs/plan.md')}`,
		`${okUri.replace('/docs/plan.md', '/docs/.\n./docs/plan.md')}`,
		`${okUri.replace('/docs/plan.md', '/docs/.\r./docs/plan.md')}`,
		`${okUri.replace('/docs/plan.md', '/docs%2fplan.md')}`,
		'file://evil.example/share/plan.md',
		'file://user@localhost/plan.md',
		`${okUri}?raw=1`,
		'file:///%ZZ',
		'docs/plan.md',
		pathToFileURL(path.join(outside, 'plan.md')).href,
		pathToFileURL(path.join(root, 'docs')).href,
		pathToFileURL(path.join(root, '.git', 'HEAD')).href,
		pathToFileURL(path.join(root, 'docs', 'missing.md')).href,
		...(hasLinks
			? [pathToFileURL(path.join(root, 'docs', 'escape.md')).href]
			: []),
	];
	// Absolute tool locations with dot segments are refused before normalization.
	const dotAbsolute = toTurnEvent(
		{
			sessionUpdate: 'tool_call',
			toolCallId: 'dot-abs',
			title: 'read',
			locations: [{path: `${root}/docs/../docs/plan.md`, line: 1}],
		},
		{projectRoot: root},
	);
	t.is(
		dotAbsolute?.type === 'tool'
			? dotAbsolute.details?.locations?.[0]?.projectFile
			: 'wrong',
		undefined,
	);
	for (const uri of refused) {
		const mapped = mapPlan(uri);
		t.is(mapped?.type, 'plan', uri);
		if (mapped?.type === 'plan' && mapped.content?.kind === 'file') {
			t.is(mapped.content.projectFile, undefined, uri);
		}
	}
});
