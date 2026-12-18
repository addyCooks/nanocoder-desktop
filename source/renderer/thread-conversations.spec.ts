import test from 'ava';
import {
	createThreadConversations,
	type ThreadConversationState,
} from '@/renderer/thread-conversations';
import {transcriptRowId} from '@/renderer/transcript';
import type {
	IpcResult,
	ProjectEvent,
	ThreadSnapshot,
	TurnEvent,
	TurnResult,
} from '@/shared/ipc';

const snapshot = (
	id: string,
	events: TurnEvent[] = [],
	projectId = 'project-a',
): ThreadSnapshot => ({
	thread: {
		id,
		projectId,
		title: id,
		nanocoderSessionId: null,
		mode: 'normal',
		sessionCwd: '/fixture',
		archiveState: 'active',
		runState: 'new',
		viewOnlyReason: null,
		lastActivityAt: '2026-10-30T14:00:00.000Z',
	},
	sequence: events.length ? 1 : 0,
	replaying: false,
	events,
});
const turn = (
	events: TurnEvent[],
	threadId = 'a',
	projectId = 'project-a',
): Extract<ProjectEvent, {type: 'turn'}> => ({
	type: 'turn',
	projectId,
	threadId,
	sequence: 2,
	events,
});

function fixture(
	onChange?: (state: ThreadConversationState) => void,
	now?: () => number,
	maxViews?: number,
) {
	const changes: ThreadConversationState[] = [];
	const timers: {callback(): void; delayMs: number; cancelled: boolean}[] = [];
	const conversations = createThreadConversations({
		onChange: state => {
			changes.push(state);
			onChange?.(state);
		},
		clock: {
			schedule(callback, delayMs) {
				const timer = {callback, delayMs, cancelled: false};
				timers.push(timer);
				return () => {
					timer.cancelled = true;
				};
			},
		},
		...(now && {now}),
		...(maxViews !== undefined && {maxViews}),
	});
	conversations.selectProject('project-a');
	conversations.selectThread('a');
	return {conversations, changes, timers};
}

test('CHAT-22 draft presence includes unselected threads until the last draft is cleared or removed', t => {
	const {conversations} = fixture();
	t.false(conversations.hasDraft());
	conversations.setDraft('first');
	conversations.selectProject('project-b');
	conversations.selectThread('b');
	t.true(conversations.hasDraft());
	conversations.setDraft('second');
	conversations.setDraft('');
	t.true(conversations.hasDraft());
	conversations.selectProject('project-a');
	conversations.remove('a');
	t.false(conversations.hasDraft());
});

test('CHAT-08 snapshots retain matching live row identities despite different chunk boundaries', t => {
	const {conversations, timers} = fixture();
	conversations.receive(
		turn([
			{type: 'user', text: 'fixture'},
			{type: 'text', text: 'first '},
			{type: 'text', text: 'answer'},
		]),
	);
	timers
		.filter(timer => !timer.cancelled)
		.at(-1)
		?.callback();
	const previous = conversations
		.getState()
		.transcript.items.map(transcriptRowId);
	conversations.snapshot(
		snapshot('a', [
			{type: 'user', text: 'fixture'},
			{type: 'text', text: 'first answer'},
		]),
	);
	t.deepEqual(
		conversations.getState().transcript.items.map(transcriptRowId),
		previous,
	);
});

test('drafts and completed outcomes are thread-owned and a pending draft never becomes an optimistic or queued prompt (CHAT-03, CHAT-04, DATA-10)', t => {
	const {conversations} = fixture();
	t.is(conversations.getState().projectId, 'project-a');
	conversations.snapshot(
		snapshot('a', [
			{type: 'user', text: 'earlier'},
			{type: 'text', text: 'settled'},
		]),
	);
	const before = conversations.getState().transcript;
	conversations.setDraft(' first ');
	const ticket = conversations.beginTurn('a');
	if (!ticket) {
		t.fail('the selected draft should begin a turn');
		return;
	}
	t.is(ticket.text, 'first');
	t.is(conversations.getState().draft, '');
	t.is(conversations.getState().transcript, before);
	conversations.setDraft('next draft');
	t.is(conversations.beginTurn('a'), null);
	t.true(
		conversations.finishTurn(ticket, {
			ok: true,
			value: {stopReason: 'end_turn'},
		}),
	);
	t.is(conversations.getState().draft, 'next draft');
	t.is(conversations.getState().transcript, before);
	conversations.selectThread('b');
	t.is(conversations.getState().draft, '');
	conversations.setDraft('other thread');
	conversations.selectThread('a');
	t.is(conversations.getState().draft, 'next draft');
	t.deepEqual(conversations.getState().turn, {
		ok: true,
		value: {stopReason: 'end_turn'},
	});
});

test('same-id foreign projects cannot expose content or finish old turn tickets, while each memory-only draft stays scoped (CHAT-03, DATA-10)', t => {
	const {conversations, timers} = fixture();
	conversations.setDraft('first project');
	const ticket = conversations.beginTurn('a');
	if (!ticket) {
		t.fail('the selected draft should begin a turn');
		return;
	}
	conversations.setDraft('retained draft');
	conversations.snapshot(
		snapshot('a', [{type: 'text', text: 'project-a content'}]),
	);
	conversations.selectProject('project-b');
	conversations.selectThread('a');
	t.is(conversations.getState().draft, '');
	t.deepEqual(conversations.getState().transcript.items, []);
	t.false(
		conversations.snapshot(snapshot('a', [{type: 'text', text: 'foreign'}])),
	);
	conversations.receive(turn([{type: 'text', text: 'foreign live'}]));
	t.is(timers.length, 0);
	conversations.setDraft('project-b draft');
	t.false(
		conversations.finishTurn(ticket, {
			ok: true,
			value: {stopReason: 'end_turn'},
		}),
	);
	t.false(
		conversations.setCancellation('project-a', 'a', {ok: true, value: null}),
	);
	t.is(conversations.getState().draft, 'project-b draft');
	conversations.selectProject('project-a');
	conversations.selectThread('a');
	t.is(conversations.getState().draft, 'retained draft');
	t.is(conversations.getState().transcript.items[0]?.text, 'project-a content');
});

test('live content batches for 16ms without changing a settled row identity (PERF-04, CHAT-05)', t => {
	const {conversations, timers, changes} = fixture();
	t.true(
		conversations.snapshot(
			snapshot('a', [
				{type: 'user', text: 'earlier'},
				{type: 'text', text: 'settled'},
				{type: 'user', text: 'next'},
			]),
		),
	);
	const settled = conversations.getState().transcript.items[1];
	const before = changes.length;
	for (let i = 0; i < 100; i++)
		conversations.receive(turn([{type: 'text', text: `${i},`}]));
	t.is(changes.length, before);
	t.is(timers.length, 1);
	t.is(timers[0].delayMs, 16);
	t.is(conversations.getState().transcript.items.length, 3);
	timers[0].callback();
	t.is(conversations.getState().transcript.items[1], settled);
	t.is(
		conversations.getState().transcript.items[3]?.text,
		Array.from({length: 100}, (_, i) => `${i},`).join(''),
	);
});

test('approval display and closure flush all preceding content immediately and cancel old frame callbacks (CHAT-05, ACP-10)', t => {
	const {conversations, changes, timers} = fixture();
	const request = {
		id: 'request-a',
		title: 'offered action',
		options: [{id: 'deny', name: 'deny', kind: 'reject_once' as const}],
	};
	conversations.receive(turn([{type: 'text', text: 'before approval'}]));
	conversations.receive(turn([{type: 'permission', request}]));
	t.deepEqual(conversations.getState().transcript.permissions, [request]);
	t.is(conversations.getState().transcript.items[0]?.text, 'before approval');
	const first = changes.find(state => state.transcript.permissions.length);
	t.is(first?.transcript.items[0]?.text, 'before approval');
	conversations.receive(turn([{type: 'permission-closed', id: request.id}]));
	t.deepEqual(conversations.getState().transcript.permissions, []);
	const before = changes.length;
	for (const timer of timers) {
		t.true(timer.cancelled);
		timer.callback();
	}
	t.is(changes.length, before);
});

test('replay replaces a flushed prefix without duplicate old chunks and retains the failed-turn notice (CHAT-04, CHAT-05)', t => {
	const {conversations, timers} = fixture();
	conversations.setDraft('failed');
	const ticket = conversations.beginTurn('a');
	if (!ticket) {
		t.fail('the selected draft should begin a turn');
		return;
	}
	conversations.receive(
		turn([
			{type: 'user', text: 'failed'},
			{type: 'text', text: 'old partial'},
		]),
	);
	t.true(
		conversations.finishTurn(ticket, {
			ok: false,
			error: {
				code: 'AGENT_UNAVAILABLE',
				message: 'failed turn',
				retryable: true,
			},
		}),
	);
	conversations.receive(turn([{type: 'text', text: 'obsolete suffix'}]));
	t.true(
		conversations.snapshot(
			snapshot('a', [
				{type: 'user', text: 'earlier'},
				{type: 'text', text: 'history from main'},
			]),
		),
	);
	t.like(conversations.getState().transcript.items, [
		{kind: 'user', text: 'earlier'},
		{kind: 'agent', text: 'history from main'},
		{kind: 'failure', text: 'failed turn'},
	]);
	for (const timer of timers) timer.callback();
	t.is(conversations.getState().transcript.items.length, 3);
});

test('terminal results flush owned content before the failure notice and preserve the editable next draft (CHAT-05, DATA-10)', t => {
	const {conversations, timers} = fixture();
	conversations.setDraft('sent');
	const ticket = conversations.beginTurn('a');
	if (!ticket) {
		t.fail('the selected draft should begin a turn');
		return;
	}
	conversations.receive(
		turn([
			{type: 'user', text: 'sent'},
			{type: 'text', text: 'partial'},
		]),
	);
	conversations.setDraft('next draft');
	const failed = {
		ok: false as const,
		error: {
			code: 'AGENT_UNAVAILABLE' as const,
			message: 'turn failed',
			retryable: true,
		},
	};
	t.true(conversations.finishTurn(ticket, failed));
	t.deepEqual(
		conversations.getState().transcript.items.map(item => item.kind),
		['user', 'agent', 'failure'],
	);
	t.is(conversations.getState().draft, 'next draft');
	t.true(timers[0].cancelled);
	t.false(conversations.finishTurn(ticket, failed));
	t.is(conversations.getState().transcript.items.length, 3);
});

test('cancelled preparation restores an unsent draft but never overwrites a new draft or resends displayed input (CHAT-06, DATA-10)', t => {
	const {conversations} = fixture();
	const cancelled = {
		ok: true as const,
		value: {stopReason: 'cancelled' as const},
	};
	conversations.setDraft(' original \n draft ');
	const first = conversations.beginTurn('a');
	if (!first) {
		t.fail('the selected draft should begin a turn');
		return;
	}
	t.true(conversations.finishTurn(first, cancelled));
	t.is(conversations.getState().draft, ' original \n draft ');
	t.deepEqual(conversations.getState().transcript.items, []);
	conversations.setDraft('sent');
	const second = conversations.beginTurn('a');
	if (!second) {
		t.fail('the selected draft should begin a turn');
		return;
	}
	conversations.receive(turn([{type: 'user', text: 'sent'}]));
	t.true(conversations.finishTurn(second, cancelled));
	t.is(conversations.getState().draft, '');
	conversations.setDraft('old');
	const third = conversations.beginTurn('a');
	if (!third) {
		t.fail('the selected draft should begin a turn');
		return;
	}
	conversations.setDraft('new draft');
	t.true(conversations.finishTurn(third, cancelled));
	t.is(conversations.getState().draft, 'new draft');
});

test('switch remove and disposal flush or discard only owned queues and refuse every stale completion (CHAT-03, CHAT-14)', t => {
	const {conversations, timers, changes} = fixture();
	conversations.receive(turn([{type: 'text', text: 'before switch'}]));
	conversations.selectThread('b');
	t.deepEqual(conversations.getState().transcript.items, []);
	t.true(timers[0].cancelled);
	conversations.selectThread('a');
	t.is(conversations.getState().transcript.items[0]?.text, 'before switch');
	conversations.setDraft('sent');
	const ticket = conversations.beginTurn('a');
	if (!ticket) {
		t.fail('the selected draft should begin a turn');
		return;
	}
	conversations.receive(turn([{type: 'text', text: 'discarded'}]));
	conversations.remove('a');
	t.is(conversations.getState().activeThreadId, null);
	t.false(
		conversations.finishTurn(ticket, {
			ok: true,
			value: {stopReason: 'end_turn'},
		}),
	);
	t.false(
		conversations.snapshot(snapshot('a', [{type: 'text', text: 'removed'}])),
	);
	conversations.receive(turn([{type: 'text', text: 'removed live'}]));
	const before = changes.length;
	conversations.dispose();
	conversations.selectProject('project-b');
	conversations.selectThread('a');
	conversations.setDraft('too late');
	t.false(conversations.snapshot(snapshot('a', [], 'project-b')));
	for (const timer of timers) timer.callback();
	t.is(changes.length, before);
	t.is(conversations.getState().projectId, null);
	t.deepEqual(conversations.getState().transcript.items, []);
});

for (const outcome of ['completed', 'failed', 'cancelled'] as const) {
	for (const delivery of ['live', 'snapshot'] as const) {
		test(`an authoritative ${delivery} ${outcome} result survives a project round trip and settles only its owning fallback card (CHAT-03, SUB-04)`, t => {
			const {conversations, timers} = fixture();
			conversations.setDraft('sent');
			const stale = conversations.beginTurn('a');
			if (!stale) return t.fail('expected a turn ticket');
			conversations.selectProject('project-b');
			conversations.selectThread('a');
			conversations.setDraft('unrelated project draft');
			conversations.selectProject('project-a');
			conversations.selectThread('a');
			conversations.setDraft('next draft');
			const events: TurnEvent[] = [
				{type: 'user', text: 'sent'},
				{
					type: 'tool',
					id: 'opaque fallback',
					status: 'in_progress',
					delegation: {history: false},
				},
			];
			const result: IpcResult<TurnResult> =
				outcome === 'failed'
					? {
							ok: false,
							error: {
								code: 'AGENT_UNAVAILABLE',
								message: 'safe turn failure',
								retryable: false,
							},
						}
					: {
							ok: true,
							value: {
								stopReason: outcome === 'cancelled' ? 'cancelled' : 'end_turn',
							},
						};
			if (delivery === 'snapshot') {
				const prefix = {...snapshot('a', events), result};
				conversations.snapshot(prefix);
			} else {
				conversations.receive(turn(events));
				const terminal = {...turn([]), result};
				conversations.receive(terminal);
				t.true(timers[0].cancelled);
			}
			t.deepEqual(conversations.getState().turn, result);
			const tool = conversations.getState().transcript.items[1];
			t.is(tool.kind, 'tool');
			if (tool.kind === 'tool') t.is(tool.turnOutcome, outcome);
			t.is(conversations.getState().draft, 'next draft');
			t.false(conversations.finishTurn(stale, null));
			t.deepEqual(conversations.getState().turn, result);
			conversations.selectProject('project-b');
			conversations.selectThread('a');
			t.is(conversations.getState().turn, null);
			t.is(conversations.getState().draft, 'unrelated project draft');
		});
	}
	test(`a mapped ${outcome} terminal settles only its flushed current subagent cards and cannot revert on the next turn (SUB-04, CHAT-05)`, t => {
		const {conversations, timers} = fixture();
		conversations.snapshot(
			snapshot('a', [
				{type: 'user', text: 'earlier'},
				{
					type: 'tool',
					id: 'subagent:opaque',
					status: 'in_progress',
					delegation: {history: true},
				},
			]),
		);
		const earlier = conversations.getState().transcript.items[1];
		conversations.setDraft('sent');
		const ticket = conversations.beginTurn('a');
		if (!ticket) return t.fail('the selected draft should begin a turn');
		conversations.receive(
			turn([
				{type: 'user', text: 'sent'},
				{
					type: 'tool',
					id: 'subagent:opaque',
					status: 'in_progress',
					delegation: {history: false},
				},
			]),
		);
		conversations.setDraft('next draft');
		const result: IpcResult<TurnResult> =
			outcome === 'failed'
				? {
						ok: false,
						error: {
							code: 'AGENT_UNAVAILABLE',
							message: 'turn failed',
							retryable: true,
						},
					}
				: {
						ok: true,
						value: {
							stopReason: outcome === 'cancelled' ? 'cancelled' : 'end_turn',
						},
					};
		t.true(conversations.finishTurn(ticket, result));
		const items = conversations.getState().transcript.items;
		const settled = items[3];
		t.is(settled.kind, 'tool');
		if (settled.kind !== 'tool') return;
		t.is(settled.turnOutcome, outcome);
		t.is(items[1], earlier);
		t.true(timers[0].cancelled);
		t.is(conversations.getState().draft, 'next draft');
		t.truthy(conversations.beginTurn('a'));
		conversations.receive(
			turn([
				{type: 'user', text: 'next draft'},
				{
					type: 'tool',
					id: 'subagent:opaque',
					status: 'pending',
					delegation: {history: false},
				},
			]),
		);
		conversations.flush('a');
		t.is(conversations.getState().transcript.items[3], settled);
		const next = conversations.getState().transcript.items.at(-1);
		t.is(next?.kind, 'tool');
		if (next?.kind === 'tool') t.is(next.turnOutcome, undefined);
	});
}

test('a refused repeated prompt restores only its unsent draft and never settles an earlier cached subagent (CHAT-04, CHAT-07, SUB-04)', t => {
	const {conversations} = fixture();
	conversations.snapshot(
		snapshot('a', [
			{type: 'user', text: 'same prompt'},
			{
				type: 'tool',
				id: 'subagent:opaque',
				status: 'in_progress',
				delegation: {history: false},
			},
		]),
	);
	const before = conversations.getState().transcript.items[1];
	conversations.setDraft(' same prompt ');
	const ticket = conversations.beginTurn('a');
	if (!ticket) return t.fail('the selected draft should begin a turn');
	t.true(
		conversations.finishTurn(ticket, {
			ok: true,
			value: {stopReason: 'cancelled'},
		}),
	);
	t.is(conversations.getState().draft, ' same prompt ');
	t.is(conversations.getState().transcript.items[1], before);
});

test('an old terminal cannot flush or settle a same-id subagent in a replacement project (SUB-04, CHAT-03)', t => {
	const {conversations, timers} = fixture();
	conversations.setDraft('old');
	const old = conversations.beginTurn('a');
	if (!old) return t.fail('the selected draft should begin a turn');
	conversations.selectProject('project-b');
	conversations.selectThread('a');
	conversations.setDraft('new');
	t.truthy(conversations.beginTurn('a'));
	conversations.receive(
		turn(
			[
				{type: 'user', text: 'new'},
				{
					type: 'tool',
					id: 'subagent:opaque',
					status: 'in_progress',
					delegation: {history: false},
				},
			],
			'a',
			'project-b',
		),
	);
	const before = conversations.getState();
	t.false(
		conversations.finishTurn(old, {
			ok: true,
			value: {stopReason: 'cancelled'},
		}),
	);
	t.is(conversations.getState().transcript, before.transcript);
	t.false(timers[0].cancelled);
	timers[0].callback();
	const tool = conversations.getState().transcript.items[1];
	t.is(tool.kind, 'tool');
	if (tool.kind === 'tool') t.is(tool.turnOutcome, undefined);
});

test('terminal settlement rechecks the owning ticket after a flush callback changes the project (SUB-04, CHAT-03)', t => {
	let replace = false;
	const {conversations} = fixture(() => {
		if (!replace) return;
		replace = false;
		conversations.selectProject('project-b');
		conversations.selectThread('a');
		conversations.snapshot(
			snapshot(
				'a',
				[
					{type: 'user', text: 'new'},
					{
						type: 'tool',
						id: 'subagent:opaque',
						status: 'in_progress',
						delegation: {history: false},
					},
				],
				'project-b',
			),
		);
		conversations.setDraft('new turn');
		t.truthy(conversations.beginTurn('a'));
		conversations.setDraft('replacement draft');
	});
	conversations.setDraft('old');
	const old = conversations.beginTurn('a');
	if (!old) return t.fail('the selected draft should begin a turn');
	conversations.receive(turn([{type: 'user', text: 'old'}]));
	replace = true;
	t.false(
		conversations.finishTurn(old, {
			ok: true,
			value: {stopReason: 'cancelled'},
		}),
	);
	t.is(conversations.getState().projectId, 'project-b');
	t.is(conversations.getState().turn, null);
	t.is(conversations.getState().draft, 'replacement draft');
	t.is(conversations.beginTurn('a'), null);
	const tool = conversations.getState().transcript.items[1];
	t.is(tool.kind, 'tool');
	if (tool.kind === 'tool') t.is(tool.turnOutcome, undefined);
});

for (const delivery of ['live', 'snapshot'] as const) {
	test(`a stale ${delivery} terminal cannot settle a replacement generation even after returning to the same project and thread (CHAT-03, SUB-04)`, t => {
		let replace = false;
		const {conversations} = fixture(() => {
			if (!replace) return;
			replace = false;
			conversations.selectProject('project-b');
			conversations.selectProject('project-a');
			conversations.selectThread('a');
			conversations.snapshot(
				snapshot('a', [
					{type: 'user', text: 'replacement user'},
					{
						type: 'tool',
						id: 'replacement fallback',
						status: 'in_progress',
						delegation: {history: false},
					},
				]),
			);
			conversations.setDraft('replacement draft');
		});
		conversations.receive(turn([{type: 'user', text: 'old user'}]));
		replace = true;
		const result: IpcResult<TurnResult> = {
			ok: true,
			value: {stopReason: 'cancelled'},
		};
		if (delivery === 'snapshot')
			conversations.snapshot({...snapshot('a'), result});
		else conversations.receive({...turn([]), result});
		t.is(conversations.getState().turn, null);
		t.is(conversations.getState().draft, 'replacement draft');
		const tool = conversations.getState().transcript.items[1];
		t.is(tool?.kind, 'tool');
		if (tool?.kind === 'tool') {
			t.is(tool.id, 'replacement fallback');
			t.is(tool.turnOutcome, undefined);
		}
	});
}

test('replay without a terminal clears the old result but keeps its failure notice and never duplicates a native failure in the old command reply (CHAT-04)', t => {
	const {conversations} = fixture();
	conversations.setDraft('sent');
	const ticket = conversations.beginTurn('a');
	if (!ticket) return t.fail('expected a turn ticket');
	conversations.receive(turn([{type: 'user', text: 'sent'}]));
	const result: IpcResult<TurnResult> = {
		ok: false,
		error: {
			code: 'AGENT_UNAVAILABLE',
			message: 'safe failure',
			retryable: false,
		},
	};
	conversations.receive({...turn([]), result});
	conversations.finishTurn(ticket, result);
	t.is(
		conversations
			.getState()
			.transcript.items.filter(item => item.kind === 'failure').length,
		1,
	);
	conversations.snapshot(snapshot('a', [{type: 'user', text: 'restored'}]));
	t.is(conversations.getState().turn, null);
	t.is(
		conversations
			.getState()
			.transcript.items.filter(item => item.kind === 'failure').length,
		1,
	);
});

test('a failed turn stays beside its turn after a snapshot rebuilds the history (CHAT-04)', t => {
	const {conversations} = fixture();
	const history: TurnEvent[] = [
		{type: 'user', text: 'one'},
		{type: 'text', text: 'answer one'},
		{type: 'user', text: 'two'},
		{type: 'user', text: 'three'},
		{type: 'text', text: 'reply three'},
	];
	const kinds = ['user', 'agent', 'user', 'failure', 'user', 'agent'];
	conversations.snapshot(snapshot('a', history.slice(0, 2)));
	conversations.setDraft('two');
	const failed = conversations.beginTurn('a');
	if (!failed) return t.fail('the selected draft should begin a turn');
	conversations.receive(turn([{type: 'user', text: 'two'}]));
	t.true(
		conversations.finishTurn(failed, {
			ok: false,
			error: {
				code: 'AGENT_UNAVAILABLE',
				message: 'boom',
				retryable: true,
			},
		}),
	);
	conversations.setDraft('three');
	const next = conversations.beginTurn('a');
	if (!next) return t.fail('the selected draft should begin a turn');
	conversations.receive(
		turn([
			{type: 'user', text: 'three'},
			{type: 'text', text: 'reply three'},
		]),
	);
	t.true(
		conversations.finishTurn(next, {
			ok: true,
			value: {stopReason: 'end_turn'},
		}),
	);
	const before = conversations.getState().transcript.items;
	t.deepEqual(
		before.map(item => item.kind),
		kinds,
	);
	const failureKey = transcriptRowId(before[3], 3);
	conversations.snapshot(snapshot('a', history));
	const after = conversations.getState().transcript.items;
	t.deepEqual(
		after.map(item => item.kind),
		kinds,
	);
	t.like(after[3], {kind: 'failure', text: 'boom'});
	t.is(transcriptRowId(after[3], 3), failureKey);
	conversations.snapshot(snapshot('a', history));
	t.deepEqual(
		conversations.getState().transcript.items.map(item => item.kind),
		kinds,
	);
});

test('a prompt reply before its live echo records only one failure and clears the restored draft', t => {
	const {conversations} = fixture();
	const result: IpcResult<TurnResult> = {
		ok: false,
		error: {
			code: 'AGENT_UNAVAILABLE',
			message: 'provider failed',
			retryable: true,
		},
	};
	conversations.receive({...turn([{type: 'user', text: 'first'}]), result});
	conversations.setDraft('second');
	const ticket = conversations.beginTurn('a');
	if (!ticket) return t.fail('expected a turn ticket');
	conversations.finishTurn(ticket, result);
	t.is(conversations.getState().draft, 'second');

	conversations.receive(turn([{type: 'user', text: 'second'}]));
	conversations.flush();
	const state = conversations.getState();
	t.is(state.draft, '');
	t.deepEqual(
		state.transcript.items.map(item => item.kind),
		['user', 'failure', 'user', 'failure'],
	);
	conversations.receive(turn([{type: 'text', text: 'partial output'}]));
	conversations.receive({...turn([]), result});
	t.deepEqual(
		conversations.getState().transcript.items.map(item => item.kind),
		['user', 'failure', 'user', 'agent', 'failure'],
	);
});

test('a snapshot carrying the late echo keeps the latest user-authored draft and one failure', t => {
	const {conversations} = fixture();
	const result: IpcResult<TurnResult> = {
		ok: false,
		error: {
			code: 'AGENT_UNAVAILABLE',
			message: 'provider failed',
			retryable: true,
		},
	};
	conversations.setDraft('sent');
	const ticket = conversations.beginTurn('a');
	if (!ticket) return t.fail('expected a turn ticket');
	conversations.finishTurn(ticket, result);
	conversations.setDraft('revised draft');
	conversations.snapshot({
		...snapshot('a', [{type: 'user', text: 'sent'}]),
		result,
	});
	const state = conversations.getState();
	t.is(state.draft, 'revised draft');
	t.deepEqual(
		state.transcript.items.map(item => item.kind),
		['user', 'failure'],
	);
});

test('a late prompt echo keeps a draft restored from the stash (#73)', t => {
	const {conversations} = fixture();
	const result: IpcResult<TurnResult> = {
		ok: false,
		error: {
			code: 'AGENT_UNAVAILABLE',
			message: 'provider failed',
			retryable: true,
		},
	};
	conversations.setDraft('sent');
	const ticket = conversations.beginTurn('a');
	if (!ticket) return t.fail('expected a turn ticket');
	conversations.finishTurn(ticket, result);
	const {revision} = conversations.readDraft('project-a', 'a');
	t.true(conversations.clearDraftIfMatch('project-a', 'a', revision));
	const empty = conversations.readDraft('project-a', 'a');
	t.true(
		conversations.setDraftIfMatch(
			'project-a',
			'a',
			empty.revision,
			'restored draft',
		),
	);
	conversations.snapshot({
		...snapshot('a', [{type: 'user', text: 'sent'}]),
		result,
	});
	t.is(conversations.getState().draft, 'restored draft');
});

test('pre-dispatch results roll back direct and queued echoes without clobbering drafts', t => {
	const failure = {
		ok: false,
		error: {
			code: 'AGENT_UNAVAILABLE',
			message: 'Nanocoder refused before dispatch',
			retryable: true,
			preDispatch: true,
		},
	} as IpcResult<TurnResult>;

	// A direct prompt restores its submitted draft and removes the optimistic user row.
	{
		const {conversations} = fixture();
		conversations.setDraft('direct prompt');
		const ticket = conversations.beginTurn('a');
		if (!ticket) return t.fail('expected direct turn ticket');
		conversations.receive(turn([{type: 'user', text: 'direct prompt'}]));
		t.true(conversations.finishTurn(ticket, failure));
		t.is(conversations.getState().draft, 'direct prompt');
		t.deepEqual(
			conversations.getState().transcript.items.map(item => item.kind),
			['failure'],
		);
	}

	// A queued prompt has no submitted draft to restore; newer typing survives its rollback.
	{
		const {conversations} = fixture();
		conversations.setDraft('separate draft');
		const ticket = conversations.beginTurn('a', 'queued prompt');
		if (!ticket) return t.fail('expected queued turn ticket');
		conversations.setDraft('newer separate draft');
		conversations.receive(turn([{type: 'user', text: 'queued prompt'}]));
		conversations.receive({...turn([]), result: failure});
		t.true(conversations.finishTurn(ticket, failure));
		t.is(conversations.getState().draft, 'newer separate draft');
		t.deepEqual(
			conversations.getState().transcript.items.map(item => item.kind),
			['failure'],
		);
	}
});

test('a queued draft acknowledgement clears only its original thread revision', t => {
	const {conversations} = fixture();
	conversations.setDraft('queued text');
	const original = conversations.readDraft('project-a', 'a');

	conversations.selectThread('b');
	conversations.setDraft('draft for B');
	t.true(conversations.clearDraftIfMatch('project-a', 'a', original.revision));
	t.is(conversations.getState().draft, 'draft for B');
	conversations.selectThread('a');
	t.is(conversations.getState().draft, '');

	conversations.setDraft('same text after an edit');
	const stale = conversations.readDraft('project-a', 'a');
	conversations.setDraft('temporary edit');
	conversations.setDraft('same text after an edit');
	t.false(conversations.clearDraftIfMatch('project-a', 'a', stale.revision));
	t.is(conversations.getState().draft, 'same text after an edit');
});

test('a restored stash writes only into the draft revision it read (#73)', t => {
	const {conversations} = fixture();
	const read = conversations.readDraft('project-a', 'a');
	conversations.setDraft('typed while the stash was claimed');
	t.false(
		conversations.setDraftIfMatch(
			'project-a',
			'a',
			read.revision,
			'stashed text',
		),
	);
	t.is(conversations.getState().draft, 'typed while the stash was claimed');

	const current = conversations.readDraft('project-a', 'a');
	t.true(
		conversations.setDraftIfMatch(
			'project-a',
			'a',
			current.revision,
			'stashed text',
		),
	);
	t.is(conversations.getState().draft, 'stashed text');
});

test('restoring the text a draft already holds keeps its revision (#73)', t => {
	const {conversations} = fixture();
	conversations.setDraft('same text');
	const before = conversations.readDraft('project-a', 'a');
	t.true(
		conversations.setDraftIfMatch(
			'project-a',
			'a',
			before.revision,
			'same text',
		),
	);
	t.is(conversations.readDraft('project-a', 'a').revision, before.revision);
});

test('a restore writes only to the thread it names (#73)', t => {
	const {conversations} = fixture();
	conversations.setDraft('draft for a');
	conversations.selectThread('b');
	conversations.setDraft('draft for b');
	const {revision} = conversations.readDraft('project-a', 'a');
	t.true(
		conversations.setDraftIfMatch('project-a', 'a', revision, 'restored for a'),
	);
	t.is(conversations.getState().draft, 'draft for b');
	conversations.selectThread('a');
	t.is(conversations.getState().draft, 'restored for a');
});

test('a restore into a removed thread is refused (#73)', t => {
	const {conversations} = fixture();
	const read = conversations.readDraft('project-a', 'a');
	conversations.remove('a');
	t.false(
		conversations.setDraftIfMatch(
			'project-a',
			'a',
			read.revision,
			'stashed text',
		),
	);
});

test('the view cache keeps the open thread, unsent drafts and live turns, and drops the least recently written idle thread (PERF-04)', t => {
	const conversations = createThreadConversations({
		onChange() {},
		clock: {schedule: () => () => {}},
		maxViews: 2,
	});
	conversations.selectProject('project-a');
	conversations.selectThread('a');
	conversations.setDraft('unsent');
	conversations.selectThread('b');
	conversations.receive(turn([{type: 'text', text: 'b reply'}], 'b'));
	conversations.flush();
	conversations.selectThread('c');
	conversations.receive({
		...turn([{type: 'text', text: 'c reply'}], 'c'),
		result: {ok: true, value: {stopReason: 'end_turn'}},
	});
	conversations.selectThread('d');
	conversations.receive({
		...turn([{type: 'text', text: 'd reply'}], 'd'),
		result: {ok: true, value: {stopReason: 'end_turn'}},
	});
	t.is(conversations.getState().transcript.items[0]?.kind, 'agent');
	conversations.selectThread('a');
	t.is(conversations.getState().draft, 'unsent');
	conversations.selectThread('b');
	t.is(conversations.getState().transcript.items[0]?.text, 'b reply');
	conversations.selectThread('c');
	t.deepEqual(conversations.getState().transcript.items, []);
});

test('a view that waits for an approval is kept when the cache is full (PERF-04)', t => {
	const conversations = createThreadConversations({
		onChange() {},
		clock: {schedule: () => () => {}},
		maxViews: 1,
	});
	const request = {
		id: 'request-a',
		title: 'offered action',
		options: [{id: 'deny', name: 'deny', kind: 'reject_once' as const}],
	};
	conversations.selectProject('project-a');
	conversations.selectThread('a');
	conversations.snapshot(snapshot('a', [{type: 'permission', request}]));
	conversations.selectThread('b');
	conversations.receive({
		...turn([{type: 'text', text: 'b reply'}], 'b'),
		result: {ok: true, value: {stopReason: 'end_turn'}},
	});
	conversations.selectThread('a');
	t.is(conversations.getState().transcript.permissions.length, 1);
});

test('opening a thread with snapshot before selectThread keeps its history even when other views are protected (PERF-04)', t => {
	const conversations = createThreadConversations({
		onChange() {},
		clock: {schedule: () => () => {}},
		maxViews: 2,
	});
	conversations.selectProject('project-a');
	// One protected draft view plus one currently active idle view fill maxViews=2.
	conversations.selectThread('draft-1');
	conversations.setDraft('unsent draft');
	conversations.selectThread('outgoing');
	conversations.snapshot(snapshot('outgoing', [{type: 'text', text: 'old'}]));
	// Production open order: snapshot arrives before selectThread switches activeThreadId.
	conversations.snapshot(
		snapshot('incoming', [{type: 'text', text: 'loaded history'}]),
	);
	conversations.selectThread('incoming');
	t.deepEqual(
		conversations
			.getState()
			.transcript.items.map(item => (item.kind === 'agent' ? item.text : '')),
		['loaded history'],
	);
	// After switching, the outgoing idle view was trimmed while the draft stayed.
	conversations.selectThread('outgoing');
	t.deepEqual(conversations.getState().transcript.items, []);
	conversations.selectThread('draft-1');
	t.is(conversations.getState().draft, 'unsent draft');
});

test('evicted failed-turn rows stay anchored beside their turns after reopening from a snapshot', t => {
	const conversations = createThreadConversations({
		onChange() {},
		clock: {schedule: () => () => {}},
		maxViews: 1,
	});
	const history: TurnEvent[] = [
		{type: 'user', text: 'turn one'},
		{type: 'user', text: 'turn two'},
	];
	conversations.selectProject('project-a');
	conversations.selectThread('failed');
	conversations.receive({
		...turn([{type: 'user', text: 'turn one'}], 'failed'),
		result: {ok: false, error: {code: 'UNAVAILABLE', message: 'first boom'}},
	});
	conversations.receive({
		...turn([{type: 'user', text: 'turn two'}], 'failed'),
		result: {ok: false, error: {code: 'UNAVAILABLE', message: 'second boom'}},
	});
	// Visit another thread so the idle failed view is evicted from the cache.
	conversations.selectThread('other');
	conversations.snapshot(snapshot('other', [{type: 'text', text: 'idle'}]));
	// Reopen via snapshot (carrying only the latest terminal result, as main does).
	conversations.snapshot({
		...snapshot('failed', history),
		result: {ok: false, error: {code: 'UNAVAILABLE', message: 'second boom'}},
	});
	conversations.selectThread('failed');
	t.deepEqual(
		conversations
			.getState()
			.transcript.items.map(item =>
				item.kind === 'failure'
					? `failure:${item.text}`
					: item.kind === 'user'
						? `user:${item.text}`
						: item.kind,
			),
		[
			'user:turn one',
			'failure:first boom',
			'user:turn two',
			'failure:second boom',
		],
	);
});

const epoch = '00000000-0000-4000-8000-000000000001';
const marker = (phase: 'begin' | 'complete' | 'failed', threadId = 'a') => ({
	...turn([], threadId),
	replay: {epoch, phase},
});
const times = (state: ThreadConversationState) =>
	state.transcript.items.map(item =>
		Object.hasOwn(item, 'at') ? Reflect.get(item, 'at') : 'none',
	);

test('live user and first agent chunks take the injected clock time when applied and joins keep it', t => {
	let clock = 1000;
	const {conversations, timers} = fixture(undefined, () => clock);
	conversations.receive(
		turn([
			{type: 'user', text: 'sent'},
			{type: 'thought', text: 'thinking'},
			{type: 'text', text: 'first'},
		]),
	);
	clock = 2000;
	timers[0].callback();
	t.deepEqual(times(conversations.getState()), [2000, 'none', 2000]);
	clock = 3000;
	conversations.receive(turn([{type: 'text', text: ' more'}]));
	conversations.flush('a');
	t.is(conversations.getState().transcript.items[2]?.text, 'first more');
	clock = 4000;
	conversations.receive(
		turn([
			{type: 'tool', id: 'tool', status: 'completed'},
			{type: 'notice', severity: 'info', title: 'notice'},
			{type: 'text', text: 'after tool'},
		]),
	);
	conversations.flush('a');
	t.deepEqual(times(conversations.getState()), [
		2000,
		'none',
		2000,
		'none',
		'none',
		4000,
	]);
});

test('replay markers flush live content first and keep replayed messages unstamped until replay completes', t => {
	const {conversations} = fixture(undefined, () => 5);
	conversations.receive(turn([{type: 'user', text: 'live before'}]));
	conversations.receive(marker('begin'));
	t.deepEqual(times(conversations.getState()), [5]);
	conversations.receive(
		turn([
			{type: 'user', text: 'replayed'},
			{type: 'text', text: 'replayed answer'},
		]),
	);
	conversations.receive(marker('complete'));
	t.deepEqual(times(conversations.getState()), [5, 'none', 'none']);
	conversations.receive(turn([{type: 'user', text: 'after'}]));
	conversations.flush('a');
	t.deepEqual(times(conversations.getState()), [5, 'none', 'none', 5]);
});

test('a replaying snapshot marks later unmarked events as replay for its thread only until replay fails', t => {
	const {conversations} = fixture(undefined, () => 7);
	t.true(
		conversations.snapshot({
			...snapshot('a', [{type: 'user', text: 'saved'}]),
			replaying: true,
		}),
	);
	conversations.receive(turn([{type: 'text', text: 'saved answer'}]));
	conversations.receive(turn([{type: 'user', text: 'other live'}], 'b'));
	conversations.flush();
	t.deepEqual(times(conversations.getState()), ['none', 'none']);
	conversations.receive(marker('failed'));
	conversations.receive(turn([{type: 'user', text: 'retry live'}]));
	conversations.flush();
	t.deepEqual(times(conversations.getState()), ['none', 'none', 7]);
	conversations.selectThread('b');
	t.deepEqual(times(conversations.getState()), [7]);
});

test('a settled snapshot ends replay and carries live times only to matching messages', t => {
	let clock = 100;
	const {conversations} = fixture(undefined, () => clock);
	const saved: TurnEvent[] = [
		{type: 'user', text: 'saved'},
		{type: 'text', text: 'saved answer'},
	];
	conversations.receive(marker('begin'));
	t.true(conversations.snapshot(snapshot('a', saved)));
	conversations.receive(
		turn([
			{type: 'user', text: 'live'},
			{type: 'text', text: 'partial'},
		]),
	);
	conversations.flush('a');
	t.deepEqual(times(conversations.getState()), ['none', 'none', 100, 100]);
	clock = 200;
	t.true(
		conversations.snapshot(
			snapshot('a', [
				...saved,
				{type: 'user', text: 'live'},
				{type: 'text', text: 'partial and more'},
			]),
		),
	);
	t.deepEqual(times(conversations.getState()), ['none', 'none', 100, 'none']);
	t.true(
		conversations.snapshot(
			snapshot('a', [
				...saved,
				{type: 'user', text: 'edited'},
				{type: 'text', text: 'different'},
			]),
		),
	);
	t.deepEqual(times(conversations.getState()), [
		'none',
		'none',
		'none',
		'none',
	]);
});

test('a rejected send that never echoed its user row stays unanchored after a snapshot (CHAT-04)', t => {
	const {conversations} = fixture();
	conversations.snapshot(
		snapshot('a', [
			{type: 'user', text: 'earlier'},
			{type: 'text', text: 'done'},
		]),
	);
	conversations.setDraft('rejected prompt');
	const ticket = conversations.beginTurn('a');
	if (!ticket) {
		t.fail('expected a turn ticket');
		return;
	}
	conversations.finishTurn(ticket, {
		ok: false,
		error: {code: 'AGENT_UNAVAILABLE', message: 'send failed', retryable: true},
	});
	conversations.snapshot(
		snapshot('a', [
			{type: 'user', text: 'earlier'},
			{type: 'text', text: 'done'},
			{type: 'user', text: 'next turn'},
			{type: 'text', text: 'reply'},
		]),
	);
	t.deepEqual(
		conversations.getState().transcript.items.map(item => item.kind),
		['user', 'agent', 'user', 'agent', 'failure'],
	);
});

test('an evicted idle thread restores its live timestamps and anchored failures when reopened (PERF-04)', t => {
	const {conversations} = fixture(undefined, () => 900, 2);
	conversations.selectThread('t0');
	conversations.receive(
		turn(
			[
				{type: 'user', text: 'first'},
				{type: 'text', text: 'answer'},
			],
			't0',
		),
	);
	conversations.flush('t0');
	conversations.receive({
		...turn([], 't0'),
		result: {
			ok: false,
			error: {
				code: 'AGENT_UNAVAILABLE',
				message: 'failed on first',
				retryable: true,
			},
		},
	});
	// Visit enough other threads to evict t0.
	for (const id of ['t1', 't2', 't3']) {
		conversations.selectThread(id);
		conversations.receive(turn([{type: 'user', text: id}], id));
		conversations.flush(id);
	}
	conversations.selectThread('t0');
	t.deepEqual(conversations.getState().transcript.items, []);
	conversations.snapshot(
		snapshot('t0', [
			{type: 'user', text: 'first'},
			{type: 'text', text: 'answer'},
			{type: 'user', text: 'second'},
		]),
	);
	t.deepEqual(
		conversations.getState().transcript.items.map(item => item.kind),
		['user', 'agent', 'failure', 'user'],
	);
	t.deepEqual(times(conversations.getState()), [900, 900, 'none', 'none']);
});

test('beginTurn with explicit follow-up text sends it without clearing a separate composer draft (#70)', t => {
	const {conversations} = fixture();
	conversations.setDraft('unrelated draft');
	const ticket = conversations.beginTurn('a', '  queued follow-up  ');
	if (!ticket) {
		t.fail('explicit follow-up text should start a turn');
		return;
	}
	t.is(ticket.text, 'queued follow-up');
	t.is(conversations.getState().draft, 'unrelated draft');
	t.true(
		conversations.finishTurn(ticket, {
			ok: true,
			value: {stopReason: 'end_turn'},
		}),
	);
	t.is(conversations.getState().draft, 'unrelated draft');
});

test('a refused queued send leaves the empty draft empty (#70)', t => {
	const {conversations} = fixture();
	const ticket = conversations.beginTurn('a', 'held in the queue');
	if (!ticket) return t.fail('Expected a follow-up send ticket');
	conversations.finishTurn(ticket, {
		ok: false,
		error: {code: 'NOT_FOUND', message: 'The claim expired', retryable: false},
	});
	t.is(conversations.getState().draft, '');
	t.false(
		conversations
			.getState()
			.transcript.items.some(item => item.kind === 'user'),
	);
});

test('CHAT-03 a keystroke reaches draft subscribers without publishing a new state, while other changes still do', t => {
	const {conversations, changes} = fixture();
	let heard = 0;
	const stop = conversations.subscribeDraft(() => heard++);
	const published = changes.length;
	conversations.setDraft('h');
	conversations.setDraft('hi');
	t.is(conversations.getDraft(), 'hi');
	t.is(heard, 2);
	t.is(changes.length, published);
	// A thread switch changes the shared state and the draft it shows.
	conversations.selectThread('b');
	t.true(changes.length > published);
	t.is(heard, 3);
	t.is(conversations.getDraft(), '');
	conversations.setDraft('other');
	t.is(conversations.getDraft(), 'other');
	stop();
	conversations.setDraft('later');
	t.is(heard, 4);
});

test('CHAT-03 PERF-04 transcript subscribers hear every streamed update and read the live transcript', t => {
	const {conversations, timers} = fixture();
	let heard = 0;
	const stop = conversations.subscribeTranscript(() => heard++);
	t.is(conversations.getTranscript().items.length, 0);
	conversations.receive(turn([{type: 'text', text: 'first '}]));
	timers[0].callback();
	t.is(heard, 1);
	t.is(conversations.getTranscript(), conversations.getState().transcript);
	conversations.receive(turn([{type: 'text', text: 'answer'}]));
	timers.at(-1)?.callback();
	t.is(heard, 2);
	t.is(conversations.getTranscript().items.length, 1);
	// A thread switch shows another transcript.
	conversations.selectThread('b');
	t.is(heard, 3);
	t.is(conversations.getTranscript().items.length, 0);
	stop();
	conversations.selectThread('a');
	t.is(heard, 3);
});
