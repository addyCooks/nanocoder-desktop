import test, {type ExecutionContext} from 'ava';
import {
	type ComposerStateOptions,
	createComposerStateService,
} from '@/main/composer/composer-state';
import {IpcFailure} from '@/main/ipc/handle-request';
import {
	type ClaimFollowUpResult,
	type ComposerThreadState,
	MAX_COMPOSER_BYTES,
	MAX_COMPOSER_THREADS,
	MAX_FOLLOW_UP_LENGTH,
} from '@/shared/composer';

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
	});
});

test('a new follow-up replaces the previous one for the same thread', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'first'});
	t.deepEqual(f.service.queueFollowUp({...ref, text: 'second'}), {
		followUp: {text: 'second', status: 'armed'},
	});
});

test('a view-only thread cannot release its follow-up, but the user can discard it', t => {
	const f = endedFollowUp('kept');
	f.makeViewOnly(projectA, threadA);
	const kept: ComposerThreadState = {
		followUp: {text: 'kept', status: 'armed'},
	};
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'auto'}), {
		claimed: false,
		state: kept,
	});
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'manual'}), {
		claimed: false,
		state: kept,
	});
	t.deepEqual(f.service.clearFollowUp(ref), {followUp: null});
});

test('a thread cannot queue while another thread in its project runs (CHAT-17)', t => {
	const f = fixture();
	f.start(projectA, threadB, 'turn-b');
	refused(t, 'BUSY', () =>
		f.service.queueFollowUp({...ref, text: 'next step'}),
	);
	t.deepEqual(f.service.get(ref), {followUp: null});
});

test('a running turn in another project does not block a follow-up', t => {
	const f = fixture();
	f.start(projectB, threadC, 'turn-c');
	f.start(projectA, threadA, 'turn-1');
	t.deepEqual(f.service.queueFollowUp({...ref, text: 'next step'}), {
		followUp: {text: 'next step', status: 'armed'},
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
	t.deepEqual(f.service.get(extra), {followUp: null});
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
		{followUp: null},
	);
});

test('an auto claim waits for a natural end even when the project looks idle', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	f.end(projectA, threadA);
	t.deepEqual(f.service.claimFollowUp({...ref, mode: 'auto'}), {
		claimed: false,
		state: {followUp: {text: 'next step', status: 'armed'}},
	});
});

test('a turn waiting for approval keeps its follow-up in both modes', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	const kept: ClaimFollowUpResult = {
		claimed: false,
		state: {followUp: {text: 'next step', status: 'armed'}},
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
		state: {followUp: {text: 'next step', status: 'armed'}},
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
	t.deepEqual(f.service.get(ref), {followUp: null});
});

test('an interrupted turn holds its follow-up, so only a manual claim releases it', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	f.service.onTurnInterrupted(projectA, threadA, 'turn-1');
	f.end(projectA, threadA);
	const held: ComposerThreadState = {
		followUp: {text: 'next step', status: 'held'},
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
	t.deepEqual(f.service.get(ref), {followUp: null});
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
	t.deepEqual(f.service.get(ref), {followUp: null});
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
	});
	t.false(g.service.claimFollowUp({...ref, mode: 'auto'}).claimed);
});

test('a reload after a natural end holds the follow-up for a manual claim only', t => {
	const f = endedFollowUp('next step');
	f.service.holdProject(projectA);
	const held: ComposerThreadState = {
		followUp: {text: 'next step', status: 'held'},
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
	t.deepEqual(f.service.get(ref), {followUp: null});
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
	});
});

test('clearFollowUp removes the follow-up and can be repeated', t => {
	const f = fixture();
	f.start(projectA, threadA, 'turn-1');
	f.service.queueFollowUp({...ref, text: 'next step'});
	t.deepEqual(f.service.clearFollowUp(ref), {followUp: null});
	t.deepEqual(f.service.clearFollowUp(ref), {followUp: null});
	t.deepEqual(f.service.get(ref), {followUp: null});
});

test('clearThread and clearProject remove only their own follow-ups', t => {
	const f = fixture();
	const sibling = {projectId: projectA, threadId: threadB};
	const other = {projectId: projectB, threadId: threadC};
	for (const target of [ref, sibling, other]) {
		f.service.queueFollowUp({...target, text: 'next step'});
	}
	f.service.clearThread(projectA, threadA);
	t.deepEqual(f.service.get(ref), {followUp: null});
	t.deepEqual(f.service.get(sibling), {
		followUp: {text: 'next step', status: 'held'},
	});
	f.service.clearProject(projectA);
	t.deepEqual(f.service.get(sibling), {followUp: null});
	t.deepEqual(f.service.get(other), {
		followUp: {text: 'next step', status: 'held'},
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
	t.deepEqual(f.service.get(ref), {followUp: null});
	t.deepEqual(f.service.get({projectId: projectB, threadId: threadC}), {
		followUp: null,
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
