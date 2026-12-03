import test from 'ava';
import {
	createDraftActionGuard,
	isStashShortcut,
	routeStashShortcut,
	type StashRouteInput,
	type StashShortcutAction,
	type StashShortcutEvent,
	startDraftAction,
	stashCountLabel,
	stashOverLimitMessage,
} from '@/renderer/draft-stash';

function keyEvent(
	key: string,
	modifiers: Partial<Omit<StashShortcutEvent, 'key'>> = {},
): StashShortcutEvent {
	return {
		key,
		metaKey: false,
		ctrlKey: false,
		altKey: false,
		shiftKey: false,
		...modifiers,
	};
}

function route(input: Partial<StashRouteInput> = {}): StashShortcutAction {
	return routeStashShortcut({
		modalOpen: false,
		editable: true,
		inComposer: true,
		draft: 'fix the login bug',
		stashCount: 0,
		maxStashLength: 1000,
		...input,
	});
}

test('Cmd+S and Ctrl+S both match the stash shortcut on every platform', t => {
	t.true(isStashShortcut(keyEvent('s', {metaKey: true})));
	t.true(isStashShortcut(keyEvent('s', {ctrlKey: true})));
});

test('the key ignores case', t => {
	t.true(isStashShortcut(keyEvent('S', {metaKey: true})));
	t.true(isStashShortcut(keyEvent('S', {ctrlKey: true})));
});

test('Alt or Shift with the key does not match', t => {
	t.false(isStashShortcut(keyEvent('s', {metaKey: true, altKey: true})));
	t.false(isStashShortcut(keyEvent('s', {ctrlKey: true, shiftKey: true})));
	t.false(isStashShortcut(keyEvent('S', {metaKey: true, shiftKey: true})));
});

test('other keys, key repeat, IME composition and the key without a modifier do not match', t => {
	t.false(isStashShortcut(keyEvent('a', {metaKey: true})));
	t.false(isStashShortcut(keyEvent('Enter', {ctrlKey: true})));
	t.false(isStashShortcut(keyEvent('s')));
	t.false(isStashShortcut(keyEvent('S')));
	t.false(isStashShortcut(keyEvent('s', {metaKey: true, repeat: true})));
	t.false(isStashShortcut(keyEvent('s', {ctrlKey: true, repeat: true})));
	t.false(isStashShortcut(keyEvent('s', {metaKey: true, isComposing: true})));
	t.false(isStashShortcut(keyEvent('s', {ctrlKey: true, keyCode: 229})));
});

test('a modal, a read-only composer or focus outside the textarea ignores the shortcut', t => {
	t.is(route({modalOpen: true}), 'ignore');
	t.is(route({editable: false}), 'ignore');
	t.is(route({inComposer: false, stashCount: 1, draft: ''}), 'ignore');
});

test('a modal wins over a draft that is too long to stash', t => {
	t.is(route({modalOpen: true, draft: 'x'.repeat(1001)}), 'ignore');
});

test('a draft inside the limit is stashed, whatever the stash holds', t => {
	t.is(route({stashCount: 0}), 'stash');
	t.is(route({stashCount: 1}), 'stash');
	t.is(route({stashCount: 4}), 'stash');
});

test('a draft over the limit is refused, and one at the limit is stashed', t => {
	t.is(route({draft: 'x'.repeat(1000)}), 'stash');
	t.is(route({draft: 'x'.repeat(1001)}), 'refuse-limit');
});

test('an empty stash does nothing for a blank draft', t => {
	t.is(route({draft: '', stashCount: 0}), 'noop');
	t.is(route({draft: ' \n\t ', stashCount: 0}), 'stash');
});

test('a blank draft restores the one stashed draft', t => {
	t.is(route({draft: '', stashCount: 1}), 'restore-single');
	t.is(route({draft: '   ', stashCount: 1}), 'stash');
});

test('a blank draft opens the menu when the stash holds two or more drafts', t => {
	t.is(route({draft: '', stashCount: 2}), 'open-menu');
	t.is(route({draft: '\n', stashCount: 7}), 'stash');
});

test('whitespace-only drafts still have a length limit', t => {
	t.is(
		route({draft: ' '.repeat(2000), stashCount: 1, maxStashLength: 1000}),
		'refuse-limit',
	);
});

test('a negative stash count is treated as an empty stash', t => {
	t.is(route({draft: '', stashCount: -1}), 'noop');
});

test('a new draft action clears the last refusal, and a list stays open only for its own thread', t => {
	t.deepEqual(
		startDraftAction({scope: 'a', open: true, error: 'too long'}, 'a'),
		{scope: 'a', open: true, error: null},
	);
	t.deepEqual(
		startDraftAction({scope: 'b', open: true, error: 'too long'}, 'a'),
		{scope: 'a', open: false, error: null},
	);
});

test('the trigger names the count of stashed drafts in the singular for one', t => {
	t.is(stashCountLabel(1), '1 stashed draft');
	t.is(stashCountLabel(3), '3 stashed drafts');
	t.is(stashCountLabel(10), '10 stashed drafts');
});

test('the over-limit refusal names the limit and what to do', t => {
	t.is(
		stashOverLimitMessage(100_000),
		'draft is over 100,000 characters · shorten it to stash',
	);
});

test('the draft guard lets one stash, restore, send or queue run per thread at a time (#73)', async t => {
	const guard = createDraftActionGuard();
	let resolveFirst!: () => void;
	const firstPending = new Promise<void>(resolve => {
		resolveFirst = resolve;
	});

	// A deferred stash blocks send and queue on the same thread scope.
	const stashRun = guard.run('p1:t1', () => firstPending);
	t.truthy(stashRun);
	t.true(guard.isBusy('p1:t1'));
	t.false(guard.isBusy('p1:t2'));
	let secondRan = false;
	t.is(
		guard.run('p1:t1', async () => {
			secondRan = true;
		}),
		null,
	);
	t.false(secondRan);

	// Different thread scope is independent and does not clear p1:t1's lock.
	const otherScope = guard.run('p1:t2', async () => 'ok');
	t.is(await otherScope, 'ok');
	t.true(guard.isBusy('p1:t1'));
	resolveFirst();
	await stashRun;
	t.false(guard.isBusy('p1:t1'));

	// A rejected operation still releases the guard.
	let rejectSecond!: (error: Error) => void;
	const queueRun = guard.run(
		'p1:t1',
		() =>
			new Promise<void>((_, reject) => {
				rejectSecond = reject;
			}),
	);
	t.true(guard.isBusy('p1:t1'));
	rejectSecond(new Error('ipc failed'));
	if (!queueRun) return t.fail('Expected queueRun promise');
	await t.throwsAsync(() => queueRun, {message: 'ipc failed'});
	t.false(guard.isBusy('p1:t1'));
});
