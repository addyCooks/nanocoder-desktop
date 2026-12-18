import test, {type ExecutionContext} from 'ava';
import {
	type ComposerStateOptions,
	createComposerStateService,
} from '@/main/composer/composer-state';
import {IpcFailure} from '@/main/ipc/handle-request';
import {
	type ClaimFollowUpResult,
	type ComposerThreadState,
	MAX_CITATION_COMMENT_LENGTH,
	MAX_CITATION_QUOTE_LENGTH,
	MAX_CITATIONS,
	MAX_COMPOSER_BYTES,
	MAX_COMPOSER_THREADS,
	MAX_FOLLOW_UP_LENGTH,
	MAX_STASH_LENGTH,
	MAX_STASH_PREVIEW_LENGTH,
	MAX_STASHES_PER_THREAD,
} from '@/shared/composer';
import {MAX_PROMPT_LENGTH} from '@/shared/ipc';

const projectA = '11111111-1111-4111-8111-111111111111';
const projectB = '22222222-2222-4222-8222-222222222222';
const threadA = '33333333-3333-4333-8333-333333333333';
const threadB = '44444444-4444-4444-8444-444444444444';
const threadC = '55555555-5555-4555-8555-555555555555';
const ref = {projectId: projectA, threadId: threadA};
// Four UTF-8 bytes and two UTF-16 units per emoji.
const emoji = '😀'.repeat(MAX_FOLLOW_UP_LENGTH / 2);

interface Run {
	projectId: string;
	threadId: string;
	turnId: string;
}

function keyOf(projectId: string, threadId: string): string {
	return `${projectId}:${threadId}`;
}

// Fake thread store: which threads exist, take follow-ups and run turns.
function fixture(
	threads: Array<[string, string]> = [
		[projectA, threadA],
		[projectA, threadB],
		[projectB, threadC],
	],
) {
	const known = new Set(
		threads.map(([projectId, threadId]) => keyOf(projectId, threadId)),
	);
	const viewOnly = new Set<string>();
	const runs = new Map<string, Run>();
	const options: ComposerStateOptions = {
		hasThread: (projectId, threadId) => known.has(keyOf(projectId, threadId)),
		isThreadMutable: (projectId, threadId) =>
			!viewOnly.has(keyOf(projectId, threadId)),
		activeTurnId: (projectId, threadId) =>
			runs.get(keyOf(projectId, threadId))?.turnId ?? null,
		isProjectBusy: (projectId, excludeThreadId) =>
			[...runs.values()].some(
				run => run.projectId === projectId && run.threadId !== excludeThreadId,
			),
	};
	const state = createComposerStateService(options);
	const consumeClaim = (
		...args: Parameters<typeof state.reserveFollowUpClaim>
	) => {
		const reserved = state.reserveFollowUpClaim(...args);
		if (!reserved) return false;
		state.commitFollowUpReservation(reserved.reservation);
		return true;
	};
	return {
		service: {
			...state,
			queueFollowUp(request: {
				projectId: string;
				threadId: string;
				text: string;
				turnId?: string;
			}) {
				const {projectId, threadId} = request;
				return state.queueFollowUp({
					...request,
					turnId:
						request.turnId ??
						options.activeTurnId(projectId, threadId) ??
						'last-turn',
				});
			},
		},
		consumeClaim,
		start(projectId: string, threadId: string, turnId: string) {
			runs.set(keyOf(projectId, threadId), {projectId, threadId, turnId});
		},
		end(projectId: string, threadId: string) {
			runs.delete(keyOf(projectId, threadId));
		},
		makeViewOnly(projectId: string, threadId: string) {
			viewOnly.add(keyOf(projectId, threadId));
		},
	};
}

// A queued follow-up whose turn ended naturally and left the project idle.
function endedFollowUp(text: string) {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text});
	f.service.onTurnEndedNatural(projectA, threadA, 'turn-1');
	f.end(projectA, threadA);
	return f;
}

function refused(
	t: ExecutionContext,
	code: IpcFailure['code'],
	work: () => unknown,
) {
	t.is(t.throws(work, {instanceOf: IpcFailure})?.code, code);
}

test('CHAT-22 only full quit discards held follow-ups and stashes, while a window close loses the live draft', t => {
	const {service} = fixture();
	const empty = {drafts: false, followUps: false};
	t.deepEqual(service.unsentText(true), empty);
	service.queueFollowUp({...ref, text: 'private follow-up'});
	t.deepEqual(service.unsentText(true), {drafts: false, followUps: true});
	service.stashDraft({projectId: projectB, threadId: threadC, text: 'note'});
	t.deepEqual(service.unsentText(true), {drafts: true, followUps: true});
	t.deepEqual(service.unsentText(false), empty);
	service.setDraftPresence({present: true});
	t.deepEqual(service.unsentText(false), {drafts: true, followUps: false});
	service.clearFollowUp(ref);
	service.clearProject(projectB);
	t.deepEqual(service.unsentText(true), {drafts: true, followUps: false});
	service.setDraftPresence({present: false});
	t.deepEqual(service.unsentText(true), empty);
});

test('a held follow-up requires a fresh manual claim after an automatic claim', t => {
	const text = 'wait for a fresh manual claim';
	const {service, consumeClaim} = endedFollowUp(text);
	const auto = service.claimFollowUp({...ref, mode: 'auto'});
	if (!auto.claimed) return t.fail('Expected an automatic claim');
	service.holdFollowUp(ref);
	const manual = service.claimFollowUp({...ref, mode: 'manual'});
	if (!manual.claimed) return t.fail('Expected a manual claim');
	t.not(auto.claimToken, manual.claimToken);
	const consume = (token: string, mode: 'auto' | 'manual') =>
		consumeClaim(projectA, threadA, {token, mode}, text);
	t.false(consume(auto.claimToken, 'manual'));
	t.false(consume(manual.claimToken, 'auto'));
	t.true(consume(manual.claimToken, 'manual'));
});

test('queueFollowUp stores a held follow-up when no turn is running', t => {
	const {service} = fixture();
	t.deepEqual(service.queueFollowUp({...ref, text: 'next step'}), {
		followUp: {text: 'next step', status: 'held'},
		stashes: [],
		citations: [],
	});
});

test('a new follow-up replaces the previous one for the same thread', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'first'});
	t.deepEqual(f.service.queueFollowUp({...ref, text: 'second'}), {
		followUp: {text: 'second', status: 'armed'},
		stashes: [],
		citations: [],
	});
});

test('a view-only thread cannot release its follow-up, but the user can discard it', t => {
	const f = endedFollowUp('kept');
	f.makeViewOnly(projectA, threadA);
	const kept: ComposerThreadState = {
		followUp: {text: 'kept', status: 'armed'},
		stashes: [],
		citations: [],
	};
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'auto'}), {
		claimed: false,
		state: kept,
	});
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'manual'}), {
		claimed: false,
		state: kept,
	});
	t.deepEqual(f.service.clearFollowUp(ref), {
		followUp: null,
		stashes: [],
		citations: [],
	});
});

test('a thread cannot queue while another thread in its project runs (CHAT-17)', t => {
	const f = fixture();
	f.start(projectA, threadB, 'turn-b');
	refused(t, 'BUSY', () =>
		f.service.queueFollowUp({...ref, text: 'next step'}),
	);
	t.deepEqual(f.service.get(ref), {followUp: null, stashes: [], citations: []});
});

test('a running turn in another project does not block a follow-up', t => {
	const f = fixture();
	f.start(projectB, threadC, 'turn-c');
	f.start(projectA, threadA, 'turn-1');
	t.deepEqual(f.service.queueFollowUp({...ref, text: 'next step'}), {
		followUp: {text: 'next step', status: 'armed'},
		stashes: [],
		citations: [],
	});
});

test('follow-ups are keyed by project as well as thread', t => {
	const f = fixture([
		[projectA, threadA],
		[projectB, threadA],
	]);
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'mine'});
	t.deepEqual(f.service.get({projectId: projectB, threadId: threadA}), {
		followUp: null,
		stashes: [],
		citations: [],
	});
});

test('no more than 128 threads hold a follow-up at once', t => {
	const threadIds = Array.from(
		{length: MAX_COMPOSER_THREADS + 1},
		(_, index) => `thread-${index}`,
	);
	const f = fixture(
		threadIds.map((threadId): [string, string] => [projectA, threadId]),
	);
	for (const threadId of threadIds.slice(0, MAX_COMPOSER_THREADS)) {
		f.service.queueFollowUp({projectId: projectA, threadId, text: 'next step'});
	}
	const extra = {
		projectId: projectA,
		threadId: `thread-${MAX_COMPOSER_THREADS}`,
	};
	refused(t, 'LIMIT', () =>
		f.service.queueFollowUp({...extra, text: 'next step'}),
	);
	t.deepEqual(f.service.get(extra), {
		followUp: null,
		stashes: [],
		citations: [],
	});
	// A thread that already holds a follow-up can still replace it at the limit.
	t.is(
		f.service.queueFollowUp({
			projectId: projectA,
			threadId: 'thread-0',
			text: 'again',
		}).followUp?.text,
		'again',
	);
});

test('the byte cap is inclusive, and a replacement counts only its size change', t => {
	const bytesEach = Buffer.byteLength(emoji);
	const fits = Math.floor(MAX_COMPOSER_BYTES / bytesEach);
	const spare = MAX_COMPOSER_BYTES - fits * bytesEach;
	const threads = Array.from(
		{length: fits + 3},
		(_, index): [string, string] => [projectA, `thread-${index}`],
	);
	const f = fixture(threads);
	const queue = (index: number, text: string) => {
		const [projectId, threadId] = threads[index];
		return f.service.queueFollowUp({projectId, threadId, text});
	};
	for (let index = 0; index < fits; index++) queue(index, emoji);
	// Replacing a full-size follow-up with one of the same size still fits.
	queue(0, emoji);
	// The spare bytes are filled exactly, in two texts that each fit the limit.
	queue(fits, 'y'.repeat(MAX_FOLLOW_UP_LENGTH));
	queue(fits + 1, 'z'.repeat(spare - MAX_FOLLOW_UP_LENGTH));
	refused(t, 'LIMIT', () => queue(fits + 2, 'w'));
	t.deepEqual(
		f.service.get({projectId: projectA, threadId: `thread-${fits + 2}`}),
		{followUp: null, stashes: [], citations: []},
	);
});

test('an auto claim waits for a natural end even when the project looks idle', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	f.end(projectA, threadA);
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'auto'}), {
		claimed: false,
		state: {
			followUp: {text: 'next step', status: 'armed'},
			stashes: [],
			citations: [],
		},
	});
});

test('a turn waiting for approval keeps its follow-up in both modes', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	const kept: ClaimFollowUpResult = {
		claimed: false,
		state: {
			followUp: {text: 'next step', status: 'armed'},
			stashes: [],
			citations: [],
		},
	};
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'auto'}), kept);
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'manual'}), kept);
	t.deepEqual(f.service.get(ref), kept.state);
});

test('claims wait while any thread in the project runs', t => {
	const f = endedFollowUp('next step');
	f.start(projectA, threadB, 'turn-b');
	const kept: ClaimFollowUpResult = {
		claimed: false,
		state: {
			followUp: {text: 'next step', status: 'armed'},
			stashes: [],
			citations: [],
		},
	};
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'auto'}), kept);
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'manual'}), kept);
	f.end(projectA, threadB);
	const claim = f.service.claimFollowUp({...ref, mode: 'auto'});
	t.true(claim.claimed);
	if (!claim.claimed) return;
	t.is(claim.text, 'next step');
	t.true(
		f.consumeClaim(
			projectA,
			threadA,
			{token: claim.claimToken, mode: 'auto'},
			'next step',
		),
	);
	t.deepEqual(f.service.get(ref), {followUp: null, stashes: [], citations: []});
});

test('an interrupted turn holds its follow-up, so only a manual claim releases it', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	f.service.onTurnInterrupted(projectA, threadA, 'turn-1');
	f.end(projectA, threadA);
	const held: ComposerThreadState = {
		followUp: {text: 'next step', status: 'held'},
		stashes: [],
		citations: [],
	};
	t.deepEqual(f.service.get(ref), held);
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'auto'}), {
		claimed: false,
		state: held,
	});
	const claim = f.service.claimFollowUp({...ref, mode: 'manual'});
	t.true(claim.claimed);
	if (!claim.claimed) return;
	t.is(claim.text, 'next step');
	t.true(
		f.consumeClaim(
			projectA,
			threadA,
			{token: claim.claimToken, mode: 'manual'},
			'next step',
		),
	);
	t.deepEqual(f.service.get(ref), {followUp: null, stashes: [], citations: []});
});

test('a replacement follow-up is bound to the turn running when it was queued', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'first'});
	f.start(projectA, threadA, 'turn-2');
	f.service.queueFollowUp({...ref, text: 'second'});
	f.service.onTurnEndedNatural(projectA, threadA, 'turn-1');
	f.end(projectA, threadA);
	t.false(f.service.claimFollowUp({...ref, mode: 'auto'}).claimed);
	f.service.onTurnEndedNatural(projectA, threadA, 'turn-2');
	const claim = f.service.claimFollowUp({...ref, mode: 'auto'});
	t.true(claim.claimed);
	if (!claim.claimed) return;
	t.is(claim.text, 'second');
	t.true(
		f.consumeClaim(
			projectA,
			threadA,
			{token: claim.claimToken, mode: 'auto'},
			'second',
		),
	);
	t.deepEqual(f.service.get(ref), {followUp: null, stashes: [], citations: []});
});

test('duplicate auto claim tokens can only be consumed once', t => {
	const f = endedFollowUp('next step');
	const first = f.service.claimFollowUp({...ref, mode: 'auto'});
	const second = f.service.claimFollowUp({...ref, mode: 'auto'});
	t.true(first.claimed);
	t.true(second.claimed);
	if (!first.claimed || !second.claimed) return;
	t.true(
		f.consumeClaim(
			projectA,
			threadA,
			{token: first.claimToken, mode: 'auto'},
			'next step',
		),
	);
	t.false(
		f.consumeClaim(
			projectA,
			threadA,
			{token: second.claimToken, mode: 'auto'},
			'next step',
		),
	);
});

test('holdFollowUp and onTurnStarted hold a stale armed follow-up so it cannot auto-send later', t => {
	const f = endedFollowUp('next step');
	const claim = f.service.claimFollowUp({...ref, mode: 'auto'});
	t.true(claim.claimed);
	if (!claim.claimed) return;
	t.deepEqual(f.service.holdFollowUp(ref), {
		followUp: {text: 'next step', status: 'held'},
		stashes: [],
		citations: [],
	});
	t.false(
		f.consumeClaim(
			projectA,
			threadA,
			{token: claim.claimToken, mode: 'auto'},
			'next step',
		),
	);
	const g = endedFollowUp('from turn 1');
	g.service.onTurnStarted(projectA, threadA, 'turn-2');
	t.deepEqual(g.service.get(ref), {
		followUp: {text: 'from turn 1', status: 'held'},
		stashes: [],
		citations: [],
	});
	t.false(g.service.claimFollowUp({...ref, mode: 'auto'}).claimed);
});

test('a reload after a natural end holds the follow-up for a manual claim only', t => {
	const f = endedFollowUp('next step');
	f.service.holdProject(projectA);
	const held: ComposerThreadState = {
		followUp: {text: 'next step', status: 'held'},
		stashes: [],
		citations: [],
	};
	t.deepEqual(f.service.get(ref), held);
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'auto'}), {
		claimed: false,
		state: held,
	});
	const claim = f.service.claimFollowUp({...ref, mode: 'manual'});
	t.true(claim.claimed);
	if (!claim.claimed) return;
	t.is(claim.text, 'next step');
	t.true(
		f.consumeClaim(
			projectA,
			threadA,
			{token: claim.claimToken, mode: 'manual'},
			'next step',
		),
	);
	t.deepEqual(f.service.get(ref), {followUp: null, stashes: [], citations: []});
});

test('a natural end reported after a reload does not arm a held follow-up', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	f.service.holdProject(projectA);
	f.service.onTurnEndedNatural(projectA, threadA, 'turn-1');
	f.end(projectA, threadA);
	t.false(f.service.claimFollowUp({...ref, mode: 'auto'}).claimed);
	t.deepEqual(f.service.get(ref), {
		followUp: {text: 'next step', status: 'held'},
		stashes: [],
		citations: [],
	});
});

test('clearFollowUp removes the follow-up and can be repeated', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	t.deepEqual(f.service.clearFollowUp(ref), {
		followUp: null,
		stashes: [],
		citations: [],
	});
	t.deepEqual(f.service.clearFollowUp(ref), {
		followUp: null,
		stashes: [],
		citations: [],
	});
	t.deepEqual(f.service.get(ref), {followUp: null, stashes: [], citations: []});
});

test('clearThread and clearProject remove only their own follow-ups', t => {
	const f = fixture();
	const sibling = {projectId: projectA, threadId: threadB};
	const other = {projectId: projectB, threadId: threadC};
	for (const target of [ref, sibling, other]) {
		f.service.queueFollowUp({...target, text: 'next step'});
	}
	f.service.clearThread(projectA, threadA);
	t.deepEqual(f.service.get(ref), {followUp: null, stashes: [], citations: []});
	t.deepEqual(f.service.get(sibling), {
		followUp: {text: 'next step', status: 'held'},
		stashes: [],
		citations: [],
	});
	f.service.clearProject(projectA);
	t.deepEqual(f.service.get(sibling), {
		followUp: null,
		stashes: [],
		citations: [],
	});
	t.deepEqual(f.service.get(other), {
		followUp: {text: 'next step', status: 'held'},
		stashes: [],
		citations: [],
	});
});

test('dispose clears every follow-up', t => {
	const f = fixture();
	f.service.queueFollowUp({...ref, text: 'first'});
	f.service.queueFollowUp({
		projectId: projectB,
		threadId: threadC,
		text: 'second',
	});
	f.service.dispose();
	t.deepEqual(f.service.get(ref), {followUp: null, stashes: [], citations: []});
	t.deepEqual(f.service.get({projectId: projectB, threadId: threadC}), {
		followUp: null,
		stashes: [],
		citations: [],
	});
});

test('a queue arriving for the previous turn cannot replace one for the active turn', t => {
	const {service, start} = fixture();
	start(projectA, threadA, 'active-turn');
	service.queueFollowUp({...ref, text: 'active turn follow-up'});
	refused(t, 'BUSY', () =>
		service.queueFollowUp({
			...ref,
			text: 'stale draft',
			turnId: 'previous-turn',
		}),
	);
	t.deepEqual(service.get(ref).followUp, {
		text: 'active turn follow-up',
		status: 'armed',
	});
});

// #73 stashes: text-only drafts that share the composer's bounded memory.
const unknownId = '99999999-9999-4999-8999-999999999999';
const fakeToken = '88888888-8888-4888-8888-888888888888';
const emojiDraft = '😀'.repeat(MAX_STASH_LENGTH / 2);
const emptyView = {followUp: null, stashes: [], citations: []};

function idAt(ids: readonly string[], index: number): string {
	const id = ids[index];
	if (id === undefined) throw new Error(`No stash at ${index}`);
	return id;
}

// The newest stash comes first in every view.
function newestStashId(state: ComposerThreadState): string {
	return idAt(
		state.stashes.map(stash => stash.id),
		0,
	);
}

test('stash limits are the ones set for issue #73', t => {
	t.is(MAX_STASHES_PER_THREAD, 10);
	t.is(MAX_STASH_PREVIEW_LENGTH, 80);
	t.is(MAX_STASH_LENGTH, MAX_PROMPT_LENGTH);
});

test('stashes keep exact characters, newest first, and a claim returns the same text', t => {
	const {service} = fixture();
	const text = '  first line  \r\n\tsecond line with padding   ';
	service.stashDraft({...ref, text: 'older draft'});
	const state = service.stashDraft({...ref, text});
	t.is(state.followUp, null);
	t.deepEqual(
		state.stashes.map(stash => stash.preview),
		['first line', 'older draft'],
	);
	const stashId = newestStashId(state);
	const claim = service.claimStash({...ref, stashId});
	if (!claim.claimed) return t.fail('Expected the newest stash to be claimed');
	t.is(claim.stashId, stashId);
	t.is(claim.text, text);
	t.truthy(claim.claimToken);
	t.deepEqual(claim.state, state);
});

test('a preview is the first non-empty line, collapsed and cut to 80 characters', t => {
	const {service} = fixture();
	const words = 'word '.repeat(40).trim();
	const state = service.stashDraft({
		...ref,
		text: `\n \n  ${words}   \nsecond line`,
	});
	t.is(
		state.stashes[0]?.preview,
		`${words.slice(0, MAX_STASH_PREVIEW_LENGTH - 1).trimEnd()}…`,
	);
	const emojiState = service.stashDraft({...ref, text: '😀'.repeat(100)});
	t.is(
		emojiState.stashes[0]?.preview,
		`${'😀'.repeat(MAX_STASH_PREVIEW_LENGTH - 1)}…`,
	);
});

test('whitespace-only drafts keep their exact text and have a readable preview', t => {
	const {service} = fixture();
	const text = '  \n\t ';
	const state = service.stashDraft({...ref, text});
	t.is(state.stashes[0]?.preview, 'whitespace-only draft');
	const claim = service.claimStash(ref);
	if (!claim.claimed) return t.fail('Expected the whitespace-only draft');
	t.is(claim.text, text);
});

test('an empty stash is refused with VALIDATION and an over-long one with LIMIT, never truncated', t => {
	const {service} = fixture();
	refused(t, 'VALIDATION', () => service.stashDraft({...ref, text: ''}));
	refused(t, 'LIMIT', () =>
		service.stashDraft({...ref, text: 'x'.repeat(MAX_STASH_LENGTH + 1)}),
	);
	t.deepEqual(service.get(ref), emptyView);
	const longest = 'x'.repeat(MAX_STASH_LENGTH);
	const state = service.stashDraft({...ref, text: longest});
	const claim = service.claimStash({...ref, stashId: newestStashId(state)});
	if (!claim.claimed) return t.fail('Expected the longest stash to be claimed');
	t.is(claim.text, longest);
});

test('a thread holds at most 10 stashes, and the 11th is refused until one is consumed', t => {
	const {service} = fixture();
	const ids: string[] = [];
	for (let index = 0; index < MAX_STASHES_PER_THREAD; index++)
		ids.push(
			newestStashId(service.stashDraft({...ref, text: `draft ${index}`})),
		);
	refused(t, 'LIMIT', () => service.stashDraft({...ref, text: 'one too many'}));
	t.is(service.get(ref).stashes.length, MAX_STASHES_PER_THREAD);
	const oldest = idAt(ids, 0);
	const claim = service.claimStash({...ref, stashId: oldest});
	if (!claim.claimed) return t.fail('Expected the oldest stash to be claimed');
	service.consumeStash({...ref, stashId: oldest, claimToken: claim.claimToken});
	t.is(
		service.stashDraft({...ref, text: 'fits now'}).stashes.length,
		MAX_STASHES_PER_THREAD,
	);
});

test('stashes are kept per project and thread, and a claim or consume cannot cross threads', t => {
	const {service} = fixture();
	const stashId = newestStashId(
		service.stashDraft({...ref, text: 'only for thread A'}),
	);
	const sibling = {projectId: projectA, threadId: threadB};
	t.deepEqual(service.get(sibling), emptyView);
	t.deepEqual(service.claimStash({...sibling, stashId}), {
		claimed: false,
		state: emptyView,
	});
	t.deepEqual(
		service.consumeStash({...sibling, stashId, claimToken: fakeToken}),
		emptyView,
	);
	refused(t, 'NOT_FOUND', () =>
		service.claimStash({projectId: projectB, threadId: threadA, stashId}),
	);
	t.is(service.get(ref).stashes.length, 1);
});

test('claimStash without an id claims only when exactly one stash is stored', t => {
	const {service} = fixture();
	t.deepEqual(service.claimStash(ref), {claimed: false, state: emptyView});
	service.stashDraft({...ref, text: 'first'});
	t.true(service.claimStash(ref).claimed);
	const state = service.stashDraft({...ref, text: 'second'});
	t.deepEqual(service.claimStash(ref), {claimed: false, state});
});

test('claimStash with an unknown id claims nothing, and a consumed stash is gone', t => {
	const {service} = fixture();
	const state = service.stashDraft({...ref, text: 'keep me'});
	const stashId = newestStashId(state);
	t.deepEqual(service.claimStash({...ref, stashId: unknownId}), {
		claimed: false,
		state,
	});
	const claim = service.claimStash({...ref, stashId});
	if (!claim.claimed) return t.fail('Expected a claim');
	t.deepEqual(
		service.consumeStash({...ref, stashId, claimToken: claim.claimToken}),
		emptyView,
	);
	t.deepEqual(service.claimStash({...ref, stashId}), {
		claimed: false,
		state: emptyView,
	});
});

test('consumeStash removes a stash only with the token of its latest claim', t => {
	const {service} = fixture();
	const stashId = newestStashId(
		service.stashDraft({...ref, text: 'restore once'}),
	);
	const before = service.get(ref);
	t.deepEqual(
		service.consumeStash({...ref, stashId, claimToken: fakeToken}),
		before,
	);
	const first = service.claimStash({...ref, stashId});
	const second = service.claimStash({...ref, stashId});
	if (!first.claimed || !second.claimed) return t.fail('Expected two claims');
	t.not(first.claimToken, second.claimToken);
	t.deepEqual(
		service.consumeStash({...ref, stashId, claimToken: first.claimToken}),
		before,
	);
	t.deepEqual(
		service.consumeStash({...ref, stashId, claimToken: second.claimToken}),
		emptyView,
	);
});

test('stash bytes count toward the shared cap as UTF-8 and free it on consume', t => {
	const {service} = fixture();
	// Each stash is 200,000 UTF-8 bytes plus a 319-byte preview, so twenty fit under the 4 MiB cap.
	const ids: string[] = [];
	for (let index = 0; index < MAX_STASHES_PER_THREAD; index++)
		ids.push(newestStashId(service.stashDraft({...ref, text: emojiDraft})));
	const sibling = {projectId: projectA, threadId: threadB};
	for (let index = 0; index < MAX_STASHES_PER_THREAD; index++)
		service.stashDraft({...sibling, text: emojiDraft});
	const third = {projectId: projectB, threadId: threadC};
	refused(t, 'LIMIT', () => service.stashDraft({...third, text: emojiDraft}));
	const stashId = idAt(ids, 0);
	const claim = service.claimStash({...ref, stashId});
	if (!claim.claimed) return t.fail('Expected a claim');
	service.consumeStash({...ref, stashId, claimToken: claim.claimToken});
	t.is(service.stashDraft({...third, text: emojiDraft}).stashes.length, 1);
});

test('stashes count toward the shared thread cap', t => {
	const threads = Array.from(
		{length: MAX_COMPOSER_THREADS + 1},
		(_, index): [string, string] => [projectA, `thread-${index}`],
	);
	const {service} = fixture(threads);
	for (const [projectId, threadId] of threads.slice(0, MAX_COMPOSER_THREADS))
		service.stashDraft({projectId, threadId, text: 'one'});
	refused(t, 'LIMIT', () =>
		service.stashDraft({
			projectId: projectA,
			threadId: `thread-${MAX_COMPOSER_THREADS}`,
			text: 'one',
		}),
	);
	t.is(
		service.get({projectId: projectA, threadId: 'thread-0'}).stashes.length,
		1,
	);
});

test('holds, turn events and a reload never drop stashes', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	const stashId = newestStashId(
		f.service.stashDraft({...ref, text: 'keep through turns'}),
	);
	f.service.queueFollowUp({...ref, text: 'queued next'});
	f.service.onTurnInterrupted(projectA, threadA, 'turn-1');
	f.service.holdAll();
	f.service.holdOtherThreads(projectA, threadB);
	f.service.holdProject(projectA);
	f.end(projectA, threadA);
	f.service.onTurnEndedNatural(projectA, threadA, 'turn-1');
	t.deepEqual(
		f.service.get(ref).stashes.map(stash => stash.id),
		[stashId],
	);
	t.is(f.service.get(ref).followUp?.status, 'held');
});

test('clearThread, clearProject and dispose remove their stashes', t => {
	const f = fixture();
	f.service.stashDraft({...ref, text: 'thread a'});
	f.service.stashDraft({
		projectId: projectA,
		threadId: threadB,
		text: 'thread b',
	});
	f.service.stashDraft({
		projectId: projectB,
		threadId: threadC,
		text: 'project b',
	});
	f.service.clearThread(projectA, threadA);
	t.deepEqual(f.service.get(ref), emptyView);
	t.is(
		f.service.get({projectId: projectA, threadId: threadB}).stashes.length,
		1,
	);
	f.service.clearProject(projectA);
	t.deepEqual(
		f.service.get({projectId: projectA, threadId: threadB}),
		emptyView,
	);
	t.is(
		f.service.get({projectId: projectB, threadId: threadC}).stashes.length,
		1,
	);
	f.service.dispose();
	t.deepEqual(
		f.service.get({projectId: projectB, threadId: threadC}),
		emptyView,
	);
	const after = {projectId: projectB, threadId: threadC};
	t.is(
		f.service.stashDraft({...after, text: 'after dispose'}).stashes.length,
		1,
	);
});

test('clearing a thread frees its stash bytes for the shared cap', t => {
	const f = fixture();
	for (let index = 0; index < MAX_STASHES_PER_THREAD; index++)
		f.service.stashDraft({...ref, text: emojiDraft});
	const sibling = {projectId: projectA, threadId: threadB};
	for (let index = 0; index < MAX_STASHES_PER_THREAD; index++)
		f.service.stashDraft({...sibling, text: emojiDraft});
	const third = {projectId: projectB, threadId: threadC};
	refused(t, 'LIMIT', () => f.service.stashDraft({...third, text: emojiDraft}));
	f.service.clearThread(projectA, threadA);
	for (let index = 0; index < MAX_STASHES_PER_THREAD; index++)
		f.service.stashDraft({...third, text: emojiDraft});
	t.is(f.service.get(third).stashes.length, MAX_STASHES_PER_THREAD);
});

test('stash changes are refused for unknown or view-only threads', t => {
	const f = fixture();
	const stashId = newestStashId(
		f.service.stashDraft({...ref, text: 'before view only'}),
	);
	const unknown = {projectId: projectA, threadId: 'not-a-thread'};
	refused(t, 'NOT_FOUND', () =>
		f.service.stashDraft({...unknown, text: 'draft'}),
	);
	refused(t, 'NOT_FOUND', () => f.service.claimStash({...unknown, stashId}));
	refused(t, 'NOT_FOUND', () =>
		f.service.consumeStash({...unknown, stashId, claimToken: fakeToken}),
	);
	f.makeViewOnly(projectA, threadA);
	refused(t, 'DENIED', () => f.service.stashDraft({...ref, text: 'draft'}));
	refused(t, 'DENIED', () => f.service.claimStash({...ref, stashId}));
	refused(t, 'DENIED', () =>
		f.service.consumeStash({...ref, stashId, claimToken: fakeToken}),
	);
	t.deepEqual(
		f.service.get(ref).stashes.map(stash => stash.id),
		[stashId],
	);
});

test('stashing and restoring never queue or send a follow-up', t => {
	const f = endedFollowUp('armed text');
	const stashId = newestStashId(
		f.service.stashDraft({...ref, text: 'a different draft'}),
	);
	const claim = f.service.claimStash({...ref, stashId});
	if (!claim.claimed) return t.fail('Expected a claim');
	f.service.consumeStash({...ref, stashId, claimToken: claim.claimToken});
	t.deepEqual(f.service.get(ref), {
		followUp: {text: 'armed text', status: 'armed'},
		stashes: [],
		citations: [],
	});
});

test('stash IDs are random, so identical drafts stay separate', t => {
	const {service} = fixture();
	const first = service.stashDraft({...ref, text: 'same text'});
	const second = service.stashDraft({...ref, text: 'same text'});
	t.is(second.stashes.length, 2);
	t.not(second.stashes[0]?.id, second.stashes[1]?.id);
	t.is(second.stashes[1]?.id, newestStashId(first));
});

const quoted = (id: number, quote = `quote ${id}`, comment = '') => ({
	id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
	quote,
	comment,
});

test('citation limits are the ones set for issue #73', t => {
	t.is(MAX_CITATIONS, 5);
	t.is(MAX_CITATION_QUOTE_LENGTH, 2_000);
	t.is(MAX_CITATION_COMMENT_LENGTH, 200);
});

test('CHAT-16 warn about unsent citations only when the app quits', t => {
	const {service} = fixture();
	service.setCitations({...ref, citations: [quoted(1, 'quote', 'note')]});
	t.false(service.unsentText(false).drafts);
	t.true(service.unsentText(true).drafts);
	service.setCitations({...ref, citations: []});
	t.false(service.unsentText(true).drafts);
});

test('setCitations replaces the thread list, keeps exact text and frees it when emptied (#73)', t => {
	const {service} = fixture();
	const first = [quoted(1, '  spaced\nquote  ', 'why')];
	t.deepEqual(
		service.setCitations({...ref, citations: first}).citations,
		first,
	);
	t.deepEqual(service.get(ref).citations, first);
	const second = [quoted(2), quoted(3, 'another', 'note')];
	t.deepEqual(
		service.setCitations({...ref, citations: second}).citations,
		second,
	);
	t.deepEqual(service.setCitations({...ref, citations: []}), {
		followUp: null,
		stashes: [],
		citations: [],
	});
	t.deepEqual(service.get(ref), emptyView);
});

test('citations over the limits are refused with LIMIT and never cut down (#73)', t => {
	const {service} = fixture();
	const kept = [quoted(1)];
	service.setCitations({...ref, citations: kept});
	const tooMany = Array.from({length: MAX_CITATIONS + 1}, (_, i) =>
		quoted(i + 1),
	);
	refused(t, 'LIMIT', () => service.setCitations({...ref, citations: tooMany}));
	refused(t, 'LIMIT', () =>
		service.setCitations({
			...ref,
			citations: [quoted(2, 'x'.repeat(MAX_CITATION_QUOTE_LENGTH + 1))],
		}),
	);
	refused(t, 'LIMIT', () =>
		service.setCitations({
			...ref,
			citations: [quoted(2, 'ok', 'x'.repeat(MAX_CITATION_COMMENT_LENGTH + 1))],
		}),
	);
	refused(t, 'LIMIT', () =>
		service.setCitations({...ref, citations: [quoted(2, '')]}),
	);
	refused(t, 'LIMIT', () =>
		service.setCitations({...ref, citations: [quoted(2), quoted(2)]}),
	);
	// Exactly at the limits is allowed.
	const full = Array.from({length: MAX_CITATIONS}, (_, i) =>
		quoted(
			i + 1,
			'x'.repeat(MAX_CITATION_QUOTE_LENGTH),
			'y'.repeat(MAX_CITATION_COMMENT_LENGTH),
		),
	);
	t.is(service.setCitations({...ref, citations: full}).citations.length, 5);
	t.is(service.get(ref).citations.length, 5);
});

test('citations are kept per thread and survive holds, turns and follow-ups (#73)', t => {
	const f = endedFollowUp('armed text');
	const other = {projectId: projectA, threadId: threadB};
	f.service.setCitations({...ref, citations: [quoted(1)]});
	t.deepEqual(f.service.get(other).citations, []);
	f.service.holdProject(projectA);
	f.service.onTurnStarted(projectA, threadA, 'turn-2');
	f.service.onTurnInterrupted(projectA, threadA);
	t.deepEqual(f.service.get(ref).citations, [quoted(1)]);
	// Setting citations never queues, claims or sends a follow-up.
	t.is(f.service.get(ref).followUp?.text, 'armed text');
});

test('citations are refused for unknown or view-only threads (#73)', t => {
	const f = fixture();
	refused(t, 'NOT_FOUND', () =>
		f.service.setCitations({
			projectId: projectA,
			threadId: 'not-a-thread',
			citations: [quoted(1)],
		}),
	);
	f.service.setCitations({...ref, citations: [quoted(1)]});
	f.makeViewOnly(projectA, threadA);
	refused(t, 'DENIED', () => f.service.setCitations({...ref, citations: []}));
	t.deepEqual(f.service.get(ref).citations, [quoted(1)]);
});

test('clearThread, clearProject and dispose remove citations and free their bytes (#73)', t => {
	const f = fixture();
	const big = [quoted(1, 'x'.repeat(MAX_CITATION_QUOTE_LENGTH))];
	f.service.setCitations({...ref, citations: big});
	f.service.setCitations({
		projectId: projectB,
		threadId: threadC,
		citations: [quoted(2)],
	});
	f.service.clearThread(projectA, threadA);
	t.deepEqual(f.service.get(ref), emptyView);
	f.service.clearProject(projectB);
	t.deepEqual(
		f.service.get({projectId: projectB, threadId: threadC}),
		emptyView,
	);
	f.service.setCitations({...ref, citations: big});
	f.service.dispose();
	t.deepEqual(f.service.get(ref), emptyView);
});
