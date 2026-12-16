import test from 'ava';
import {
	type ComposerStatusInput,
	composerStatusCopy,
	createFollowUpController,
	type FollowUpBridge,
	type FollowUpScope,
	type FollowUpTrigger,
	type FollowUpViewState,
	type QueuedFollowUpStatus,
} from '@/renderer/composer-queue';
import {
	type Citation,
	type ClaimFollowUpResult,
	type ClaimStashResult,
	type ComposerThreadState,
	type DraftStash,
	type QueuedFollowUp,
} from '@/shared/composer';
import {type IpcResult} from '@/shared/ipc';

const idle: ComposerStatusInput = {
	running: false,
	waitingForDecision: false,
	queuedStatus: null,
	sendReason: null,
	editable: true,
	draftOverLimit: false,
};

const copy = (patch: Partial<ComposerStatusInput> = {}) =>
	composerStatusCopy({...idle, ...patch});

test('a running thread queues a follow-up on enter', t => {
	t.deepEqual(copy({running: true}), {
		placeholder: 'write a follow-up for the next turn…',
		hint: 'enter queues a follow-up for the next turn',
		followUpHint: null,
	});
});

test('waiting for a decision describes how to queue or replace a follow-up', t => {
	t.is(
		copy({running: true, waitingForDecision: true}).hint,
		'waiting for your decision · enter queues a follow-up for the next turn',
	);
	t.is(
		copy({
			running: true,
			waitingForDecision: true,
			queuedStatus: 'armed',
		}).hint,
		'waiting for your decision · enter replaces the queued follow-up',
	);
	t.is(
		copy({
			running: true,
			waitingForDecision: true,
			queuedStatus: 'armed',
		}).followUpHint,
		'Sends as a new turn after this one finishes normally.',
	);
});

test('a held follow-up waits for a manual send', t => {
	t.is(
		copy({running: true, queuedStatus: 'held'}).followUpHint,
		'Review and send when ready.',
	);
	t.is(
		copy({queuedStatus: 'held'}).hint,
		'follow-up held above for explicit send',
	);
});

const turnId = 'fixture-turn';

type Answer<T> = (result: IpcResult<T>) => void;

interface Waiting<Input, Result> {
	input: Input;
	answer: Answer<Result>;
	fail(reason: unknown): void;
}

function fakeBridge() {
	const waiting = {
		get: [] as Array<Waiting<FollowUpScope, ComposerThreadState>>,
		queueFollowUp: [] as Array<
			Waiting<
				FollowUpScope & {text: string; turnId: string},
				ComposerThreadState
			>
		>,
		clearFollowUp: [] as Array<Waiting<FollowUpScope, ComposerThreadState>>,
		holdFollowUp: [] as Array<Waiting<FollowUpScope, ComposerThreadState>>,
		claimFollowUp: [] as Array<
			Waiting<FollowUpScope & {mode: FollowUpTrigger}, ClaimFollowUpResult>
		>,
		stashDraft: [] as Array<
			Waiting<FollowUpScope & {text: string}, ComposerThreadState>
		>,
		claimStash: [] as Array<
			Waiting<FollowUpScope & {stashId?: string}, ClaimStashResult>
		>,
		consumeStash: [] as Array<
			Waiting<
				FollowUpScope & {stashId: string; claimToken: string},
				ComposerThreadState
			>
		>,
		setCitations: [] as Array<
			Waiting<FollowUpScope & {citations: Citation[]}, ComposerThreadState>
		>,
	};
	const hold = <Input, Result>(
		queue: Array<Waiting<Input, Result>>,
		input: Input,
	) =>
		new Promise<IpcResult<Result>>((answer, fail) => {
			queue.push({input, answer, fail});
		});
	const bridge: FollowUpBridge = {
		get: input => hold(waiting.get, input),
		queueFollowUp: input => hold(waiting.queueFollowUp, input),
		clearFollowUp: input => hold(waiting.clearFollowUp, input),
		holdFollowUp: input => hold(waiting.holdFollowUp, input),
		claimFollowUp: input => hold(waiting.claimFollowUp, input),
		stashDraft: input => hold(waiting.stashDraft, input),
		claimStash: input => hold(waiting.claimStash, input),
		consumeStash: input => hold(waiting.consumeStash, input),
		setCitations: input => hold(waiting.setCitations, input),
	};
	return {bridge, waiting};
}

function next<T>(queue: T[]): T {
	const item = queue.shift();
	if (item === undefined) throw new Error('no bridge call is waiting');
	return item;
}

const ok = <T>(value: T): IpcResult<T> => ({ok: true, value});
const refused = <T>(message: string): IpcResult<T> => ({
	ok: false,
	error: {code: 'UNAVAILABLE', message, retryable: true},
});
const followUp = (
	text: string,
	status: QueuedFollowUpStatus = 'held',
): QueuedFollowUp => ({text, status});
const composerState = (
	value: QueuedFollowUp | null,
	stashes: DraftStash[] = [],
	citations: Citation[] = [],
): ComposerThreadState => ({followUp: value, stashes, citations});
const threadState = (
	value: QueuedFollowUp | null,
	stashes: DraftStash[] = [],
) => ok(composerState(value, stashes));
const stash = (id: string, preview: string): DraftStash => ({id, preview});
const claimed = (
	text: string,
	value: QueuedFollowUp | null = null,
	claimToken = 'claim-token-1',
): IpcResult<ClaimFollowUpResult> =>
	ok<ClaimFollowUpResult>({
		claimed: true,
		text,
		claimToken,
		state: composerState(value),
	});
const unclaimed = (
	value: QueuedFollowUp | null,
): IpcResult<ClaimFollowUpResult> =>
	ok<ClaimFollowUpResult>({claimed: false, state: composerState(value)});

function fixture() {
	const {bridge, waiting} = fakeBridge();
	const views: FollowUpViewState[] = [];
	const controller = createFollowUpController({
		bridge,
		onChange: view => views.push(view),
	});
	return {controller, waiting, views};
}

async function openThread(
	controller: ReturnType<typeof createFollowUpController>,
	waiting: ReturnType<typeof fakeBridge>['waiting'],
	threadId: string,
	value: QueuedFollowUp | null,
	stashes: DraftStash[] = [],
) {
	const opening = controller.select('project', threadId);
	next(waiting.get).answer(threadState(value, stashes));
	await opening;
}

test('selecting a thread loads its queued follow-up', async t => {
	const {controller, waiting} = fixture();
	const loading = controller.select('project', 'thread');
	t.deepEqual(waiting.get[0].input, {projectId: 'project', threadId: 'thread'});
	t.false(controller.getState().loaded);
	next(waiting.get).answer(threadState(followUp('check the logs', 'armed')));
	await loading;
	t.deepEqual(controller.getState(), {
		projectId: 'project',
		threadId: 'thread',
		loaded: true,
		followUp: followUp('check the logs', 'armed'),
		stashes: [],
		citations: [],
		pending: false,
		claiming: null,
		error: null,
	});
});

test('queuing stores the follow-up for the selected thread', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null);
	const queued = controller.queue('check the logs', turnId);
	t.true(controller.getState().pending);
	t.deepEqual(waiting.queueFollowUp[0].input, {
		projectId: 'project',
		threadId: 'thread',
		text: 'check the logs',
		turnId,
	});
	next(waiting.queueFollowUp).answer(threadState(followUp('check the logs')));
	t.true(await queued);
	t.deepEqual(controller.getState().followUp, followUp('check the logs'));
	t.false(controller.getState().pending);
});

test('clearing removes the queued follow-up', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', followUp('later'));
	const clearing = controller.clear();
	t.deepEqual(waiting.clearFollowUp[0].input, {
		projectId: 'project',
		threadId: 'thread',
	});
	next(waiting.clearFollowUp).answer(threadState(null));
	t.true(await clearing);
	t.is(controller.getState().followUp, null);
});

test('a refused queue keeps the existing follow-up and shows the reason', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', followUp('first'));
	const queued = controller.queue('second', turnId);
	next(waiting.queueFollowUp).answer(refused('the thread is busy'));
	t.false(await queued);
	t.deepEqual(controller.getState().followUp, followUp('first'));
	t.is(controller.getState().error, 'the thread is busy');
	t.false(controller.getState().pending);
});

test('a late read for an earlier thread never replaces the current thread', async t => {
	const {controller, waiting, views} = fixture();
	const first = controller.select('project', 'a');
	const second = controller.select('project', 'b');
	t.is(waiting.get[0].input.threadId, 'a');
	t.is(waiting.get[1].input.threadId, 'b');
	waiting.get[1].answer(threadState(followUp('for b', 'armed')));
	await second;
	waiting.get[0].answer(threadState(followUp('for a', 'armed')));
	await first;
	t.is(controller.getState().threadId, 'b');
	t.deepEqual(controller.getState().followUp, followUp('for b', 'armed'));
	t.false(
		views.some(
			view => view.threadId === 'b' && view.followUp?.text === 'for a',
		),
	);
});

test('a queue that settles after a thread switch leaves the new thread alone', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'a', null);
	const queued = controller.queue('for a', turnId);
	const switching = controller.select('project', 'b');
	next(waiting.get).answer(threadState(null));
	await switching;
	next(waiting.queueFollowUp).answer(threadState(followUp('for a')));
	t.true(await queued);
	t.is(controller.getState().threadId, 'b');
	t.is(controller.getState().followUp, null);
});

test('a delayed claim is refused after switching away and back to its thread', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'a', followUp('for a', 'armed'));
	const claiming = controller.claimAuto();
	const switching = controller.select('project', 'b');
	next(waiting.get).answer(threadState(null));
	await switching;
	t.is(controller.getState().threadId, 'b');
	t.is(controller.getState().followUp, null);
	await openThread(controller, waiting, 'a', followUp('for a'));
	next(waiting.claimFollowUp).answer(claimed('for a'));
	t.deepEqual(await claiming, {status: 'unavailable'});
	t.deepEqual(controller.getState().followUp, followUp('for a'));
	t.is(controller.getState().claiming, null);
});

test('a second claim is refused while one is in flight', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', followUp('for a', 'armed'));
	const first = controller.claimAuto();
	t.is(controller.getState().claiming, 'auto');
	t.deepEqual(await controller.claimManual(), {status: 'busy'});
	t.is(waiting.claimFollowUp.length, 1);
	t.deepEqual(waiting.claimFollowUp[0].input, {
		projectId: 'project',
		threadId: 'thread',
		mode: 'auto',
	});
	next(waiting.claimFollowUp).answer(claimed('for a'));
	t.deepEqual(await first, {
		status: 'claimed',
		projectId: 'project',
		threadId: 'thread',
		text: 'for a',
		claimToken: 'claim-token-1',
		mode: 'auto',
	});
	const second = controller.claimManual();
	t.is(waiting.claimFollowUp.length, 1);
	next(waiting.claimFollowUp).answer(unclaimed(null));
	t.deepEqual(await second, {status: 'unavailable'});
});

test('a refused claim keeps the follow-up and reports why', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', followUp('for a', 'armed'));
	const claiming = controller.claimAuto();
	next(waiting.claimFollowUp).answer(refused('the thread is busy'));
	t.deepEqual(await claiming, {
		status: 'failed',
		message: 'the thread is busy',
	});
	t.deepEqual(controller.getState().followUp, followUp('for a', 'armed'));
	t.is(controller.getState().error, 'the thread is busy');
});

test('a read started before a claim settled cannot overwrite the claimed state', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', followUp('for a', 'armed'));
	const reading = controller.refresh();
	const claiming = controller.claimAuto();
	next(waiting.claimFollowUp).answer(claimed('for a'));
	await claiming;
	t.is(controller.getState().followUp, null);
	next(waiting.get).answer(threadState(followUp('for a', 'armed')));
	await reading;
	t.is(controller.getState().followUp, null);
});

const stashScope = {projectId: 'project', threadId: 'thread'};

test('stash requests wait until the controller selection matches the rendered thread (#73)', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null);
	const nextScope = {...stashScope, threadId: 'other'};
	t.false(await controller.stashDraft(nextScope, 'draft for the next thread'));
	t.deepEqual(await controller.claimStash(nextScope, 's1'), {
		status: 'unavailable',
	});
	t.false(await controller.consumeStash(nextScope, 's1', 'stash-token'));
	t.is(waiting.stashDraft.length, 0);
	t.is(waiting.claimStash.length, 0);
	t.is(waiting.consumeStash.length, 0);
});

test('stashing a draft stores it for the selected thread and lists it first', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null);
	const stashing = controller.stashDraft(stashScope, 'fix the login bug');
	t.deepEqual(waiting.stashDraft[0].input, {
		projectId: 'project',
		threadId: 'thread',
		text: 'fix the login bug',
	});
	next(waiting.stashDraft).answer(
		threadState(null, [stash('s1', 'fix the login bug')]),
	);
	t.true(await stashing);
	t.deepEqual(controller.getState().stashes, [
		stash('s1', 'fix the login bug'),
	]);
	t.is(controller.getState().error, null);
});

const cited: Citation = {id: 'c1', quote: 'a quoted line', comment: ''};

test('citations load with the thread and replace the whole list when set (#73)', async t => {
	const {controller, waiting} = fixture();
	const opening = controller.select('project', 'thread');
	next(waiting.get).answer(ok(composerState(null, [], [cited])));
	await opening;
	t.deepEqual(controller.getState().citations, [cited]);
	const writing = controller.setCitations(stashScope, []);
	t.deepEqual(waiting.setCitations[0].input, {...stashScope, citations: []});
	next(waiting.setCitations).answer(threadState(null));
	t.true(await writing);
	t.deepEqual(controller.getState().citations, []);
});

test('a refused citation list keeps the shown citations and says why (#73)', async t => {
	const {controller, waiting} = fixture();
	const opening = controller.select('project', 'thread');
	next(waiting.get).answer(ok(composerState(null, [], [cited])));
	await opening;
	const writing = controller.setCitations(stashScope, []);
	next(waiting.setCitations).answer(
		refused('These citations are over the limits'),
	);
	t.false(await writing);
	t.deepEqual(controller.getState().citations, [cited]);
	t.is(controller.getState().error, 'These citations are over the limits');
});

test('clearing the citations of a thread that was left reaches main but is not shown (#73)', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'other', null);
	const writing = controller.setCitations(stashScope, []);
	t.deepEqual(waiting.setCitations[0].input, {...stashScope, citations: []});
	next(waiting.setCitations).answer(threadState(null));
	t.true(await writing);
	t.is(controller.getState().threadId, 'other');
	t.deepEqual(controller.getState().citations, []);
});

test('a refused stash keeps the existing stashes and shows why', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null, [stash('s1', 'older')]);
	const stashing = controller.stashDraft(stashScope, 'new draft');
	next(waiting.stashDraft).answer(refused('the stash is full'));
	t.false(await stashing);
	t.deepEqual(controller.getState().stashes, [stash('s1', 'older')]);
	t.is(controller.getState().error, 'the stash is full');
});

test('an empty draft and an unselected thread send no stash', async t => {
	const {controller, waiting} = fixture();
	t.false(await controller.stashDraft(stashScope, 'x'));
	await openThread(controller, waiting, 'thread', null);
	t.false(await controller.stashDraft(stashScope, ''));
	t.is(waiting.stashDraft.length, 0);
});

test('claiming a stash returns its text and token, and keeps it listed until consumed', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null, [
		stash('s1', 'fix the bug'),
	]);
	const claiming = controller.claimStash(stashScope, 's1');
	t.deepEqual(waiting.claimStash[0].input, {
		projectId: 'project',
		threadId: 'thread',
		stashId: 's1',
	});
	next(waiting.claimStash).answer(
		ok<ClaimStashResult>({
			claimed: true,
			stashId: 's1',
			claimToken: 'stash-token-1',
			text: 'fix the bug',
			state: composerState(null, [stash('s1', 'fix the bug')]),
		}),
	);
	t.deepEqual(await claiming, {
		status: 'claimed',
		projectId: 'project',
		threadId: 'thread',
		stashId: 's1',
		text: 'fix the bug',
		claimToken: 'stash-token-1',
	});
	t.deepEqual(controller.getState().stashes, [stash('s1', 'fix the bug')]);
});

test('claiming without an id asks main for the only stash, and an unclaimed answer is unavailable', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null, [stash('s1', 'only')]);
	const claiming = controller.claimStash(stashScope);
	t.is(waiting.claimStash[0].input.stashId, undefined);
	next(waiting.claimStash).answer(
		ok<ClaimStashResult>({
			claimed: false,
			state: composerState(null, [stash('s1', 'only')]),
		}),
	);
	t.deepEqual(await claiming, {status: 'unavailable'});
});

test('a second stash claim is refused while one is in flight', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null, [
		stash('s1', 'a'),
		stash('s2', 'b'),
	]);
	const first = controller.claimStash(stashScope, 's1');
	t.deepEqual(await controller.claimStash(stashScope, 's2'), {status: 'busy'});
	t.is(waiting.claimStash.length, 1);
	next(waiting.claimStash).answer(
		ok<ClaimStashResult>({
			claimed: false,
			state: composerState(null, [stash('s1', 'a'), stash('s2', 'b')]),
		}),
	);
	t.deepEqual(await first, {status: 'unavailable'});
});

test('a refused stash claim keeps the stash and reports why', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null, [stash('s1', 'a')]);
	const claiming = controller.claimStash(stashScope, 's1');
	next(waiting.claimStash).answer(refused('the stash is busy'));
	t.deepEqual(await claiming, {status: 'failed', message: 'the stash is busy'});
	t.deepEqual(controller.getState().stashes, [stash('s1', 'a')]);
	t.is(controller.getState().error, 'the stash is busy');
});

test('a claim that throws reports a plain reason and releases the claim', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null, [stash('s1', 'a')]);
	const claiming = controller.claimStash(stashScope, 's1');
	next(waiting.claimStash).fail(new Error('ipc closed'));
	t.deepEqual(await claiming, {
		status: 'failed',
		message: 'the stashed draft could not be restored',
	});
	const again = controller.claimStash(stashScope, 's1');
	t.is(waiting.claimStash.length, 1);
	next(waiting.claimStash).answer(
		ok<ClaimStashResult>({
			claimed: false,
			state: composerState(null, [stash('s1', 'a')]),
		}),
	);
	t.deepEqual(await again, {status: 'unavailable'});
});

test('consuming a claimed stash removes only that stash, using its claim token', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null, [
		stash('s1', 'a'),
		stash('s2', 'b'),
	]);
	const consuming = controller.consumeStash(stashScope, 's1', 'stash-token-1');
	t.deepEqual(waiting.consumeStash[0].input, {
		projectId: 'project',
		threadId: 'thread',
		stashId: 's1',
		claimToken: 'stash-token-1',
	});
	next(waiting.consumeStash).answer(threadState(null, [stash('s2', 'b')]));
	t.true(await consuming);
	t.deepEqual(controller.getState().stashes, [stash('s2', 'b')]);
});

test('a stash write that settles after a thread switch never changes the new thread', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null);
	const stashing = controller.stashDraft(stashScope, 'for the first thread');
	const switching = controller.select('project', 'other');
	next(waiting.get).answer(threadState(null, [stash('o1', 'for other')]));
	await switching;
	next(waiting.stashDraft).answer(
		threadState(null, [stash('t1', 'for the first thread')]),
	);
	await stashing;
	t.is(controller.getState().threadId, 'other');
	t.deepEqual(controller.getState().stashes, [stash('o1', 'for other')]);
});

test('switching threads clears the previous thread stashes at once', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', null, [stash('s1', 'a')]);
	const switching = controller.select('project', 'other');
	t.deepEqual(controller.getState().stashes, []);
	next(waiting.get).answer(threadState(null, []));
	await switching;
});

test('a stash write keeps the queued follow-up that its answer carries', async t => {
	const {controller, waiting} = fixture();
	await openThread(controller, waiting, 'thread', followUp('for a', 'armed'));
	const stashing = controller.stashDraft(stashScope, 'new draft');
	next(waiting.stashDraft).answer(
		threadState(followUp('for a', 'armed'), [stash('s1', 'new draft')]),
	);
	t.true(await stashing);
	t.deepEqual(controller.getState().followUp, followUp('for a', 'armed'));
	t.deepEqual(controller.getState().stashes, [stash('s1', 'new draft')]);
});
