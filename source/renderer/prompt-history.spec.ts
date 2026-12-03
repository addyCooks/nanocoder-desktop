import test from 'ava';
import {
	extractPromptHistory,
	idlePromptHistoryWalk,
	type PromptHistoryKeyEvent,
	type PromptHistoryStep,
	type PromptHistoryWalk,
	stepPromptHistory,
} from '@/renderer/prompt-history';
import {
	applyEvents,
	emptyTranscript,
	type TranscriptItem,
} from '@/renderer/transcript';

const prompts = ['one', 'two', 'three'];

const key = (
	value: string,
	patch: Partial<PromptHistoryKeyEvent> = {},
): PromptHistoryKeyEvent => ({
	key: value,
	shiftKey: false,
	altKey: false,
	ctrlKey: false,
	metaKey: false,
	isComposing: false,
	...patch,
});

const up = key('ArrowUp');
const down = key('ArrowDown');

function press(
	walk: PromptHistoryWalk,
	event: PromptHistoryKeyEvent,
	options: {
		draft?: string;
		hasAttachments?: boolean;
		history?: readonly string[];
	} = {},
): PromptHistoryStep {
	return stepPromptHistory(walk, {
		event,
		draft: options.draft ?? '',
		hasAttachments: options.hasAttachments ?? false,
		history: options.history ?? prompts,
	});
}

function recalled(
	step: PromptHistoryStep,
): Extract<PromptHistoryStep, {handled: true}> {
	if (!step.handled) throw new Error('the key was not handled');
	return step;
}

test('history keeps only user prompts, in transcript order', t => {
	const items: TranscriptItem[] = [
		{kind: 'user', text: 'first'},
		{kind: 'agent', text: 'reply'},
		{kind: 'thought', text: 'thinking'},
		{kind: 'failure', text: 'boom'},
		{kind: 'notice', severity: 'info', title: 'note'},
		{kind: 'turn-metadata'},
		{kind: 'user', text: 'second'},
	];
	t.deepEqual(extractPromptHistory(items), ['first', 'second']);
});

test('history skips blank prompts and recalls literal placeholder-like typed text', t => {
	const items: TranscriptItem[] = [
		{kind: 'user', text: ''},
		{kind: 'user', text: '   '},
		{kind: 'user', text: '[image not displayed]'},
		{kind: 'user', text: '[resource: notes.md (not opened)]'},
	];
	t.deepEqual(extractPromptHistory(items), [
		'[image not displayed]',
		'[resource: notes.md (not opened)]',
	]);
});

test('history skips replayed user messages marked excludeFromHistory', t => {
	const items: TranscriptItem[] = [
		{kind: 'user', text: 'typed only prompt'},
		{
			kind: 'user',
			text: 'prompt plus embedded file text from replay',
			excludeFromHistory: true,
		},
		{kind: 'user', text: 'later typed prompt'},
	];
	t.deepEqual(extractPromptHistory(items), [
		'typed only prompt',
		'later typed prompt',
	]);
});

test('recall keeps the typed portion of a live mixed turn without its attachment summary', t => {
	const transcript = applyEvents(emptyTranscript, [
		{
			type: 'user',
			text: 'read these',
			attachmentSummary: ['sensitive fixture path'],
		},
	]);
	t.deepEqual(extractPromptHistory(transcript.items), ['read these']);
});

test('arrows with a modifier or during IME composition are not handled', t => {
	const events = [
		key('ArrowUp', {shiftKey: true}),
		key('ArrowUp', {altKey: true}),
		key('ArrowUp', {ctrlKey: true}),
		key('ArrowUp', {metaKey: true}),
		key('ArrowUp', {isComposing: true}),
		{...up, keyCode: 229},
	];
	for (const event of events) {
		t.deepEqual(press(idlePromptHistoryWalk, event), {
			handled: false,
			walk: idlePromptHistoryWalk,
		});
	}
	const walking = {index: 1, recalledText: 'two'};
	t.deepEqual(
		press(walking, key('ArrowUp', {shiftKey: true}), {draft: 'two'}),
		{
			handled: false,
			walk: walking,
		},
	);
});

test('ArrowUp walks back through prompts and stops at the oldest', t => {
	let step = recalled(press(idlePromptHistoryWalk, up));
	t.is(step.draft, 'three');
	step = recalled(press(step.walk, up, {draft: step.draft}));
	t.is(step.draft, 'two');
	step = recalled(press(step.walk, up, {draft: step.draft}));
	t.is(step.draft, 'one');
	step = recalled(press(step.walk, up, {draft: step.draft}));
	t.is(step.draft, 'one');
	t.deepEqual(step.walk, {index: 0, recalledText: 'one'});
});

test('ArrowDown walks forward and clears the draft after the newest prompt', t => {
	let step = recalled(
		press({index: 0, recalledText: 'one'}, down, {draft: 'one'}),
	);
	t.is(step.draft, 'two');
	t.deepEqual(step.walk, {index: 1, recalledText: 'two'});
	step = recalled(press(step.walk, down, {draft: step.draft}));
	t.is(step.draft, 'three');
	t.deepEqual(step.walk, {index: 2, recalledText: 'three'});
	step = recalled(press(step.walk, down, {draft: step.draft}));
	t.deepEqual(step, {handled: true, draft: '', walk: idlePromptHistoryWalk});
});

test('a non-empty draft keeps the caret for ArrowUp', t => {
	t.deepEqual(press(idlePromptHistoryWalk, up, {draft: 'half a thought'}), {
		handled: false,
		walk: idlePromptHistoryWalk,
	});
});

test('editing a recalled prompt ends the walk and keeps the caret', t => {
	const walking = {index: 1, recalledText: 'two'};
	const edited = {draft: 'two, changed'};
	t.deepEqual(press(walking, up, edited), {
		handled: false,
		walk: idlePromptHistoryWalk,
	});
	t.deepEqual(press(walking, down, edited), {
		handled: false,
		walk: idlePromptHistoryWalk,
	});
});

test('attachments keep the caret and end any walk', t => {
	t.deepEqual(press(idlePromptHistoryWalk, up, {hasAttachments: true}), {
		handled: false,
		walk: idlePromptHistoryWalk,
	});
	t.deepEqual(
		press({index: 1, recalledText: 'two'}, up, {
			draft: 'two',
			hasAttachments: true,
		}),
		{handled: false, walk: idlePromptHistoryWalk},
	);
});
