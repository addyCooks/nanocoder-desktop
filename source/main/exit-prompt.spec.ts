import test from 'ava';
import {createExitPrompt, type ShowMessageBox} from '@/main/exit-prompt';

function fixture(response: number, unsent = {drafts: false, followUps: false}) {
	const shown: Parameters<ShowMessageBox>[0][] = [];
	const scopes: string[] = [];
	const prompt = createExitPrompt({
		showMessageBox: async options => {
			shown.push(options);
			return {response};
		},
		projectName: id => ({a: 'api', b: 'web', c: 'docs', d: 'infra'})[id],
		unsentText: scope => {
			scopes.push(scope);
			return unsent;
		},
	});
	return {prompt, shown, scopes};
}

test('CHAT-22 the detail warns about only the text at risk and keeps the same choices', async t => {
	const plain = fixture(0);
	await plain.prompt(['a']);
	t.is(
		plain.shown[0].detail,
		'Leaving now ends it. You can wait for it to finish, or keep working.',
	);
	for (const [drafts, followUps, warning] of [
		[true, false, 'unsent drafts'],
		[false, true, 'queued or held follow-ups'],
		[true, true, 'unsent drafts and queued or held follow-ups'],
	] as const) {
		const f = fixture(1, {drafts, followUps});
		t.is(await f.prompt(['a']), 'wait');
		t.deepEqual(f.shown[0], {
			...plain.shown[0],
			detail: `${plain.shown[0].detail}\n\nLeaving discards ${warning}.`,
		});
	}
});

test('CHAT-22 a window close asks about unsent text for that window, not the whole quit', async t => {
	const f = fixture(0);
	await f.prompt(['a']);
	await f.prompt(['a'], 'window-1');
	t.deepEqual(f.scopes, ['quit', 'window-1']);
});

test('CHAT-22 the answers map to keep working, wait and cancel, and the cancel answer keeps working', async t => {
	t.is(await fixture(0).prompt(['a']), 'stay');
	t.is(await fixture(1).prompt(['a']), 'wait');
	t.is(await fixture(2).prompt(['a']), 'cancel');
	const {prompt, shown} = fixture(0);
	await prompt(['a']);
	t.is(shown[0].defaultId, 0);
	t.is(shown[0].cancelId, 0);
	t.is(shown[0].buttons[0], 'Keep working');
});

test('CHAT-22 the question names one project, or counts several and shortens the list', async t => {
	const one = fixture(0);
	await one.prompt(['a']);
	t.is(
		one.shown[0].message,
		'api still has a turn that is running or waiting for you.',
	);
	const many = fixture(0);
	await many.prompt(['a', 'b', 'c', 'd']);
	t.is(
		many.shown[0].message,
		'4 projects still have turns that are running or waiting for you: api, web, docs and 1 more.',
	);
});

test('CHAT-22 the question carries only project names, nothing the agent did', async t => {
	const f = fixture(0);
	await f.prompt(['a', 'zzz']);
	t.false(/command|file|\.\//i.test(f.shown[0].message + f.shown[0].detail));
	t.regex(f.shown[0].message, /A project/);
});
