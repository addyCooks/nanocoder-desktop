import test from 'ava';
import {
	type ComposerStateService,
	createComposerStateService,
} from '@/main/composer/composer-state';
import {registerComposerHandlers} from '@/main/ipc/composer';
import {handleRequest, type Sender} from '@/main/ipc/handle-request';
import {APP_ORIGIN} from '@/main/security';
import {
	COMPOSER_CHANNELS,
	type ComposerThreadState,
	MAX_CITATION_COMMENT_LENGTH,
	MAX_CITATION_QUOTE_LENGTH,
	MAX_CITATIONS,
	MAX_FOLLOW_UP_LENGTH,
	MAX_STASH_LENGTH,
} from '@/shared/composer';
import type {IpcResult} from '@/shared/ipc';

const projectId = '11111111-1111-4111-8111-111111111111';
const threadId = '33333333-3333-4333-8333-333333333333';
const turnId = '44444444-4444-4444-8444-444444444444';
const sender: Sender = {url: `${APP_ORIGIN}/index.html`, isMainFrame: true};

type Channel = keyof typeof COMPOSER_CHANNELS;
type Handler = (
	payload: unknown,
	source?: Sender,
) => Promise<IpcResult<unknown>>;

function fixture(service?: ComposerStateService) {
	const handlers = new Map<string, Handler>();
	registerComposerHandlers(
		(channel, schema, handler, allowedOrigins) => {
			handlers.set(channel, (payload, source = sender) =>
				handleRequest({
					sender: source,
					payload,
					schema,
					handler,
					allowedOrigins,
				}),
			);
		},
		[APP_ORIGIN],
		service,
	);
	return {
		call: (channel: Channel, payload: unknown, source?: Sender) => {
			const handler = handlers.get(COMPOSER_CHANNELS[channel]);
			if (!handler) throw new Error('Missing composer handler');
			return handler(payload, source);
		},
		channels: () => [...handlers.keys()].sort(),
	};
}

// Records each call and answers with a fixed, empty state.
function recorder() {
	const calls: Array<{channel: Channel; request: unknown}> = [];
	const empty: ComposerThreadState = {
		followUp: null,
		stashes: [],
		citations: [],
	};
	const record = (channel: Channel, answer: unknown) => (request: unknown) => {
		calls.push({channel, request});
		return answer;
	};
	const service = {
		get: record('get', empty),
		queueFollowUp: record('queueFollowUp', empty),
		clearFollowUp: record('clearFollowUp', empty),
		claimFollowUp: record('claimFollowUp', {claimed: false, state: empty}),
		stashDraft: record('stashDraft', empty),
		claimStash: record('claimStash', {claimed: false, state: empty}),
		consumeStash: record('consumeStash', empty),
		setCitations: record('setCitations', empty),
	} as unknown as ComposerStateService;
	return {service, calls};
}

test('composer schemas refuse extra fields, bad IDs and unknown modes before the service runs', async t => {
	const recorded = recorder();
	const f = fixture(recorded.service);
	const refusals: Array<[Channel, unknown]> = [
		['setDraftPresence', {present: true, text: 'private draft'}],
		['setDraftPresence', {present: 'true'}],
		['get', {projectId, threadId, root: '/secret'}],
		['get', {projectId: 'not-a-project', threadId}],
		['get', {projectId}],
		['clearFollowUp', {projectId, threadId, shell: '/bin/sh'}],
		[
			'queueFollowUp',
			{projectId, threadId, turnId, text: 'next', mode: 'auto'},
		],
		['claimFollowUp', {projectId, threadId, mode: 'both'}],
		['claimFollowUp', {projectId, threadId}],
		['claimFollowUp', {projectId, threadId, mode: 'auto', text: 'smuggled'}],
	];
	for (const [channel, payload] of refusals) {
		const result = await f.call(channel, payload);
		t.false(result.ok);
		if (!result.ok) t.is(result.error.code, 'VALIDATION');
	}
	t.is(recorded.calls.length, 0);
});

test('queued text is trimmed, and blank or too long text is refused before the service runs', async t => {
	const recorded = recorder();
	const f = fixture(recorded.service);
	const tooLong = 'x'.repeat(MAX_FOLLOW_UP_LENGTH + 1);
	for (const text of ['', ' ', '\n\t  ', tooLong, ` ${tooLong}`]) {
		const result = await f.call('queueFollowUp', {
			projectId,
			threadId,
			turnId,
			text,
		});
		t.false(result.ok);
		if (!result.ok) t.is(result.error.code, 'VALIDATION');
	}
	t.is(recorded.calls.length, 0);

	const trimmed = await f.call('queueFollowUp', {
		projectId,
		threadId,
		turnId,
		text: '  next step\n',
	});
	t.true(trimmed.ok);
	t.deepEqual(recorded.calls[0]?.request, {
		projectId,
		threadId,
		turnId,
		text: 'next step',
	});

	const longest = `  ${'x'.repeat(MAX_FOLLOW_UP_LENGTH)}  `;
	t.true(
		(
			await f.call('queueFollowUp', {
				projectId,
				threadId,
				turnId,
				text: longest,
			})
		).ok,
	);
	const longRequest = recorded.calls[1]?.request as {text: string};
	t.is(longRequest.text.length, MAX_FOLLOW_UP_LENGTH);
});

test('every composer handler refuses foreign origins and child frames before reading the request', async t => {
	const recorded = recorder();
	const f = fixture(recorded.service);
	const sources: Sender[] = [
		{url: 'https://example.com/', isMainFrame: true},
		{url: `${APP_ORIGIN}/index.html`, isMainFrame: false},
	];
	const payload = {
		projectId,
		threadId,
		turnId,
		text: 'next step',
		mode: 'auto',
	};
	for (const channel of Object.keys(COMPOSER_CHANNELS) as Channel[]) {
		for (const source of sources) {
			const result = await f.call(channel, payload, source);
			t.false(result.ok);
			if (!result.ok) t.is(result.error.code, 'DENIED');
		}
	}
	t.is(recorded.calls.length, 0);
});

test('unexpected service errors return a generic failure with no message or log line', async t => {
	const service = {
		queueFollowUp: () => {
			throw new Error('draft text leaked');
		},
	} as unknown as ComposerStateService;
	const logged: unknown[][] = [];
	const originalError = console.error;
	console.error = (...args: unknown[]) => {
		logged.push(args);
	};
	const result = await fixture(service)
		.call('queueFollowUp', {projectId, threadId, turnId, text: 'next step'})
		.finally(() => {
			console.error = originalError;
		});
	t.false(result.ok);
	if (!result.ok) {
		t.is(result.error.code, 'UNAVAILABLE');
		t.is(result.error.message, 'The composer request could not finish');
		t.false(result.error.message.includes('leaked'));
	}
	t.deepEqual(logged, []);
});

test('queue, read, claim, hold and clear work through IPC with the real service', async t => {
	const running = new Set<string>();
	const service = createComposerStateService({
		hasThread: (project, thread) =>
			project === projectId && thread === threadId,
		isThreadMutable: () => true,
		activeTurnId: () => (running.has(threadId) ? turnId : null),
		isProjectBusy: (project, exclude) =>
			project === projectId && [...running].some(id => id !== exclude),
	});
	const f = fixture(service);
	const armed: ComposerThreadState = {
		followUp: {text: 'next step', status: 'armed'},
		stashes: [],
		citations: [],
	};
	running.add(threadId);
	t.deepEqual(
		await f.call('queueFollowUp', {
			projectId,
			threadId,
			turnId,
			text: ' next step ',
		}),
		{ok: true, value: armed},
	);
	t.deepEqual(await f.call('get', {projectId, threadId}), {
		ok: true,
		value: armed,
	});
	t.deepEqual(
		await f.call('claimFollowUp', {projectId, threadId, mode: 'auto'}),
		{ok: true, value: {claimed: false, state: armed}},
	);
	service.onTurnEndedNatural(projectId, threadId, turnId);
	running.delete(threadId);
	const claimed = await f.call('claimFollowUp', {
		projectId,
		threadId,
		mode: 'auto',
	});
	t.true(claimed.ok);
	if (claimed.ok) {
		const value = claimed.value as {
			claimed: boolean;
			text?: string;
			claimToken?: string;
			state: ComposerThreadState;
		};
		t.true(value.claimed);
		t.is(value.text, 'next step');
		t.truthy(value.claimToken);
		t.deepEqual(value.state, armed);
	}
	t.deepEqual(await f.call('holdFollowUp', {projectId, threadId}), {
		ok: true,
		value: {
			followUp: {text: 'next step', status: 'held'},
			stashes: [],
			citations: [],
		},
	});
	t.deepEqual(await f.call('clearFollowUp', {projectId, threadId}), {
		ok: true,
		value: {followUp: null, stashes: [], citations: []},
	});
});

test('stash schemas refuse extra fields and malformed IDs before the service runs', async t => {
	const recorded = recorder();
	const f = fixture(recorded.service);
	const stashId = '55555555-5555-4555-8555-555555555555';
	const claimToken = '66666666-6666-4666-8666-666666666666';
	const refusals: Array<[Channel, unknown]> = [
		['stashDraft', {projectId, threadId, text: 'draft', turnId}],
		['stashDraft', {projectId, threadId, text: 'draft', mode: 'auto'}],
		['stashDraft', {projectId: 'not-a-project', threadId, text: 'draft'}],
		['stashDraft', {projectId, threadId}],
		['claimStash', {projectId, threadId, stashId: 'not-a-stash'}],
		['claimStash', {projectId, threadId, text: 'smuggled'}],
		['consumeStash', {projectId, threadId, stashId, claimToken: 'no-token'}],
		['consumeStash', {projectId, threadId, stashId}],
		['consumeStash', {projectId, threadId, claimToken}],
		['consumeStash', {projectId, threadId, stashId, claimToken, text: 'x'}],
	];
	for (const [channel, payload] of refusals) {
		const result = await f.call(channel, payload);
		t.false(result.ok);
		if (!result.ok) t.is(result.error.code, 'VALIDATION');
	}
	t.is(recorded.calls.length, 0);
});

test('stashed text reaches the service exactly, and empty or too long text is refused', async t => {
	const recorded = recorder();
	const f = fixture(recorded.service);
	const tooLong = 'x'.repeat(MAX_STASH_LENGTH + 1);
	for (const text of ['', tooLong]) {
		const result = await f.call('stashDraft', {projectId, threadId, text});
		t.false(result.ok);
		if (!result.ok) t.is(result.error.code, 'VALIDATION');
	}
	t.is(recorded.calls.length, 0);
	const exact = '  \r\n\t  \n';
	t.true((await f.call('stashDraft', {projectId, threadId, text: exact})).ok);
	t.deepEqual(recorded.calls[0]?.request, {projectId, threadId, text: exact});
	const longest = 'x'.repeat(MAX_STASH_LENGTH);
	t.true((await f.call('stashDraft', {projectId, threadId, text: longest})).ok);
	t.is((recorded.calls[1]?.request as {text: string}).text, longest);
});

test('claim and consume reach the service with their IDs', async t => {
	const recorded = recorder();
	const f = fixture(recorded.service);
	const stashId = '55555555-5555-4555-8555-555555555555';
	const claimToken = '66666666-6666-4666-8666-666666666666';
	t.true((await f.call('claimStash', {projectId, threadId})).ok);
	t.true((await f.call('claimStash', {projectId, threadId, stashId})).ok);
	t.true(
		(await f.call('consumeStash', {projectId, threadId, stashId, claimToken}))
			.ok,
	);
	t.deepEqual(
		recorded.calls.map(call => call.channel),
		['claimStash', 'claimStash', 'consumeStash'],
	);
	t.deepEqual(recorded.calls[1]?.request, {projectId, threadId, stashId});
});

test('stash, claim and consume work through IPC with the real service', async t => {
	const service = createComposerStateService({
		hasThread: (project, thread) =>
			project === projectId && thread === threadId,
		isThreadMutable: () => true,
		activeTurnId: () => null,
		isProjectBusy: () => false,
	});
	const f = fixture(service);
	const text = '  exact draft \r\n';
	const stashed = await f.call('stashDraft', {projectId, threadId, text});
	t.true(stashed.ok);
	if (!stashed.ok) return;
	const [stash] = (stashed.value as ComposerThreadState).stashes;
	t.is(stash?.preview, 'exact draft');
	const claimed = await f.call('claimStash', {projectId, threadId});
	t.true(claimed.ok);
	if (!claimed.ok) return;
	const claim = claimed.value as {
		claimed: boolean;
		stashId?: string;
		claimToken?: string;
		text?: string;
	};
	t.true(claim.claimed);
	t.is(claim.stashId, stash?.id);
	t.is(claim.text, text);
	t.deepEqual(
		await f.call('consumeStash', {
			projectId,
			threadId,
			stashId: claim.stashId,
			claimToken: claim.claimToken,
		}),
		{ok: true, value: {followUp: null, stashes: [], citations: []}},
	);
});

const citationId = '55555555-5555-4555-8555-555555555555';
const aCitation = {id: citationId, quote: 'a passage', comment: 'why'};

test('citation schemas refuse bad shapes and over-long text before the service runs (#73)', async t => {
	const recorded = recorder();
	const f = fixture(recorded.service);
	const refusals: unknown[] = [
		{projectId, threadId},
		{projectId, threadId, citations: 'none'},
		{projectId, threadId, citations: [], extra: true},
		{projectId, threadId, citations: [{...aCitation, id: 'not-a-uuid'}]},
		{projectId, threadId, citations: [{...aCitation, quote: ''}]},
		{
			projectId,
			threadId,
			citations: [
				{...aCitation, quote: 'x'.repeat(MAX_CITATION_QUOTE_LENGTH + 1)},
			],
		},
		{
			projectId,
			threadId,
			citations: [
				{...aCitation, comment: 'x'.repeat(MAX_CITATION_COMMENT_LENGTH + 1)},
			],
		},
		{projectId, threadId, citations: [{...aCitation, secret: 'smuggled'}]},
		{
			projectId,
			threadId,
			citations: Array.from({length: MAX_CITATIONS + 1}, () => aCitation),
		},
	];
	for (const payload of refusals) {
		const result = await f.call('setCitations', payload);
		t.false(result.ok);
		if (!result.ok) t.is(result.error.code, 'VALIDATION');
	}
	t.is(recorded.calls.length, 0);
});

test('citations keep their exact text through IPC with the real service (#73)', async t => {
	const service = createComposerStateService({
		hasThread: (project, thread) =>
			project === projectId && thread === threadId,
		isThreadMutable: () => true,
		activeTurnId: () => null,
		isProjectBusy: () => false,
	});
	const f = fixture(service);
	const exact = {...aCitation, quote: '  line one\nline two \r\n', comment: ''};
	t.deepEqual(
		await f.call('setCitations', {projectId, threadId, citations: [exact]}),
		{ok: true, value: {followUp: null, stashes: [], citations: [exact]}},
	);
	t.deepEqual(await f.call('get', {projectId, threadId}), {
		ok: true,
		value: {followUp: null, stashes: [], citations: [exact]},
	});
	t.deepEqual(
		await f.call('setCitations', {projectId, threadId, citations: []}),
		{ok: true, value: {followUp: null, stashes: [], citations: []}},
	);
});
