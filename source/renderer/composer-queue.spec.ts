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
	type ClaimFollowUpResult,
	type ComposerThreadState,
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
const composerState = (value: QueuedFollowUp | null): ComposerThreadState => ({
	followUp: value,
});
const threadState = (value: QueuedFollowUp | null) => ok(composerState(value));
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
) {
	const opening = controller.select('project', threadId);
	next(waiting.get).answer(threadState(value));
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
