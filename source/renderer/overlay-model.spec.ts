import test from 'ava';
import {
	commandModifier,
	dialogLabel,
	filterActions,
	filterPalette,
	focusReturn,
	importedToast,
	keyHint,
	moveSelection,
	notifyImported,
	type PaletteAction,
	runAction,
	shouldHandleUndoShortcut,
	type Toast,
	toastQueue,
	undoToastQueue,
	workspaceBindingAvailable,
} from '@/renderer/overlay-model';

test('#74 panel bindings work from terminal input while palette and new thread leave it to the shell', t => {
	const terminal = {dialogOpen: false, terminalInput: true};
	t.true(workspaceBindingAvailable('files', terminal));
	t.true(workspaceBindingAvailable('terminal', terminal));
	t.false(workspaceBindingAvailable('palette', terminal));
	t.false(workspaceBindingAvailable('newThread', terminal));
	t.false(
		workspaceBindingAvailable('browser', {
			dialogOpen: true,
			terminalInput: false,
		}),
	);
});

function action(id: string, label: string, keywords = ''): PaletteAction {
	return {id, label, icon: 'thread', keywords, run() {}};
}

test('palette filtering matches every query word without case sensitivity', t => {
	const actions = [
		action('open', 'open a project folder'),
		action('theme', 'switch theme'),
	];
	t.deepEqual(filterActions(actions, ' PROJECT open '), [actions[0]]);
	t.deepEqual(filterActions(actions, 'missing'), []);
	t.deepEqual(filterActions(actions, '   '), actions);
});

test('palette ranking prefers exact labels then prefixes then words then keywords', t => {
	const actions = [
		action('keyword', 'change appearance', 'theme'),
		action('word', 'switch theme'),
		action('prefix', 'theme settings'),
		action('exact', 'theme'),
	];
	t.deepEqual(
		filterActions(actions, 'theme').map(item => item.id),
		['exact', 'prefix', 'word', 'keyword'],
	);
});

test('equal palette ranks keep the source order including disabled actions', t => {
	const actions = [
		action('one', 'open one'),
		{...action('two', 'open two'), disabledReason: 'unavailable'},
	];
	t.deepEqual(filterActions(actions, 'open'), actions);
	t.deepEqual(filterActions(actions, 'two'), [actions[1]]);
});

test('an empty palette query keeps the existing action list and hides threads', t => {
	const actions = [action('rename', 'rename thread', 'name chat session')];
	const threads = [
		{
			...action('thread-open-a', 'rename thread'),
			archived: false,
			current: true,
		},
	];
	const groups = filterPalette(actions, threads, '   ');
	t.deepEqual(
		groups.map(group => group.id),
		['actions'],
	);
	t.deepEqual(
		groups.flatMap(group => group.results).map(result => result.id),
		['rename'],
	);
});

test('a title query groups active and archived threads before matching actions', t => {
	const actions = [
		action('shortcuts', 'keyboard shortcuts'),
		action('new', 'new thread', 'chat session'),
	];
	const threads = [
		{
			...action('thread-open-active', 'Keyboard navigation'),
			archived: false,
			current: true,
		},
		{
			...action('thread-open-other', 'release notes'),
			archived: false,
			current: false,
		},
		{
			...action('thread-open-archived', 'old keyboard research'),
			archived: true,
			current: false,
		},
	];
	const groups = filterPalette(actions, threads, 'KEYBOARD');
	t.deepEqual(
		groups.map(group => group.id),
		['active-threads', 'archived-threads', 'actions'],
	);
	t.deepEqual(
		groups.flatMap(group => group.results).map(result => result.id),
		['thread-open-active', 'thread-open-archived', 'shortcuts'],
	);
	t.true(
		groups[0]?.results[0]?.kind === 'thread' && groups[0].results[0].current,
	);
});

test('palette title matching is a case-insensitive substring, not action keyword matching', t => {
	const threads = [
		{
			...action('thread-open-a', 'Review the parser'),
			archived: false,
			current: false,
		},
	];
	t.deepEqual(
		filterPalette([], threads, 'THE PAR')
			.flatMap(group => group.results)
			.map(result => result.id),
		['thread-open-a'],
	);
	t.deepEqual(filterPalette([], threads, 'parser review'), []);
	t.deepEqual(filterPalette([], threads, 'missing'), []);
});

test('a project without threads keeps matching actions and an honest empty result', t => {
	const actions = [action('new', 'new thread', 'chat session')];
	t.deepEqual(
		filterPalette(actions, [], 'new')
			.flatMap(group => group.results)
			.map(result => result.id),
		['new'],
	);
	t.deepEqual(filterPalette(actions, [], 'nothing matches'), []);
});

test('Greek sigma matches regardless of whether the query ends at the sigma', t => {
	const threads = [
		{...action('greek', 'ΟΣΑ'), archived: false, current: false},
	];
	t.is(filterPalette([], threads, 'ΟΣ')[0]?.results[0]?.id, 'greek');
	t.is(filterPalette([], threads, 'οσ')[0]?.results[0]?.id, 'greek');
});

test('keyboard selection wraps, resets and handles empty results', t => {
	t.is(moveSelection(0, 1, 3), 1);
	t.is(moveSelection(2, 1, 3), 0);
	t.is(moveSelection(0, -1, 3), 2);
	t.is(moveSelection(-1, 1, 3), 0);
	t.is(moveSelection(8, 0, 2), 0);
	t.is(moveSelection(0, 1, 0), -1);
});

test('disabled reasons prevent execution without hiding the action', t => {
	let called = 0;
	const disabled = {
		...action('open', 'open project'),
		disabledReason: 'another folder is opening',
		run: () => called++,
	};
	t.false(runAction(disabled));
	t.is(called, 0);
	t.deepEqual(filterActions([disabled], 'open'), [disabled]);
	t.true(runAction({...disabled, disabledReason: undefined}));
	t.is(called, 1);
	t.false(runAction(undefined));
});

test('focus returns to the saved connected control', t => {
	let focused = '';
	const restore = focusReturn(
		{
			isConnected: true,
			focus: () => {
				focused = 'original';
			},
		},
		{
			isConnected: true,
			focus: () => {
				focused = 'fallback';
			},
		},
	);
	restore();
	t.is(focused, 'original');
});

test('focus return uses a safe fallback when the saved control disappears', t => {
	let focused = '';
	focusReturn(
		{
			isConnected: false,
			focus: () => {
				focused = 'removed';
			},
		},
		{
			isConnected: true,
			focus: () => {
				focused = 'fallback';
			},
		},
	)();
	t.is(focused, 'fallback');
	focused = '';
	focusReturn(null, {
		isConnected: true,
		focus: () => {
			focused = 'fallback';
		},
	})();
	t.is(focused, 'fallback');
});

test('focus return falls back if the saved control becomes disabled', t => {
	let focused = '';
	const target = {
		isConnected: true,
		disabled: true,
		focus: () => {
			focused = 'disabled';
		},
	};
	focusReturn(target, {
		isConnected: true,
		focus: () => {
			focused = 'fallback';
		},
	})();
	t.is(focused, 'fallback');
});

test('command shortcuts use the Mac symbol on macOS and Ctrl elsewhere (E-19)', t => {
	t.is(commandModifier('MacIntel'), '⌘');
	t.is(commandModifier('Win32'), 'Ctrl+');
	t.is(commandModifier('Linux x86_64'), 'Ctrl+');
	t.is(keyHint('↵ send · ⇧↵ newline', 'MacIntel'), '↵ send · ⇧↵ newline');
	t.is(
		keyHint('↵ send · ⇧↵ newline', 'Linux x86_64'),
		'Enter send · Shift+Enter newline',
	);
	t.is(keyHint('⏎', 'Win32'), 'Enter');
});

test('every overlay request has a dialog name for assistive technology (E-02, E-03, E-37)', t => {
	t.is(dialogLabel('palette'), 'command palette');
	t.is(dialogLabel('shortcuts'), 'keyboard shortcuts');
	t.is(dialogLabel({kind: 'thread-menu', threadId: 'a'}), 'thread actions');
	t.is(dialogLabel({kind: 'rename', threadId: 'a'}), 'rename thread');
	t.is(dialogLabel({kind: 'archive', threadId: 'a'}), 'archive thread');
	t.is(dialogLabel({kind: 'remove', threadId: 'a'}), 'remove from desktop');
	t.is(
		dialogLabel({kind: 'other-thread', threadId: 'a'}),
		'another thread is running',
	);
});

test('workspace dialogs take their accessible names from the overlay labels (E-02, E-03)', t => {
	t.is(dialogLabel('projects'), 'your projects');
	t.is(dialogLabel('runtime'), 'settings');
	t.is(dialogLabel('capabilities'), 'capabilities, with reasons');
	t.is(dialogLabel('diagnostics'), 'review captured diagnostics');
});

function fixture() {
	let now = 0;
	let sequence = 0;
	const timers = new Map<number, {at: number; callback(): void}>();
	const updates: (Toast | null)[] = [];
	const queue = toastQueue(
		{
			schedule(callback, delay) {
				const id = ++sequence;
				timers.set(id, {at: now + delay, callback});
				return () => {
					timers.delete(id);
				};
			},
		},
		toast => updates.push(toast),
	);
	return {
		queue,
		updates,
		timers,
		advance(milliseconds: number) {
			const end = now + milliseconds;
			for (;;) {
				const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
				if (!next || next[1].at > end) break;
				now = next[1].at;
				timers.delete(next[0]);
				next[1].callback();
			}
			now = end;
		},
	};
}

function undoFixture() {
	let now = 0;
	let sequence = 0;
	const timers = new Map<number, {at: number; callback(): void}>();
	const updates: import('@/renderer/overlay-model').UndoToast[][] = [];
	const queue = undoToastQueue(
		{
			now: () => now,
			schedule(callback, delay) {
				const id = ++sequence;
				timers.set(id, {at: now + delay, callback});
				return () => timers.delete(id);
			},
		},
		items => updates.push(items),
	);
	return {
		queue,
		updates,
		timers,
		advance(milliseconds: number) {
			const end = now + milliseconds;
			for (;;) {
				const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
				if (!next || next[1].at > end) break;
				now = next[1].at;
				timers.delete(next[0]);
				next[1].callback();
			}
			now = end;
		},
	};
}

test('undo notices appear immediately beside ordinary notices and each expires at its deadline', t => {
	const ordinary = fixture();
	const undo = undoFixture();
	ordinary.queue.push('saved');
	undo.queue.push({
		message: 'file archived',
		expiresAt: 5000,
		undo: async () => true,
	});
	undo.advance(3200);
	undo.queue.push({
		message: 'thread renamed',
		expiresAt: 6200,
		undo: async () => true,
	});
	t.deepEqual(
		undo.updates.at(-1)?.map(item => item.message),
		['file archived', 'thread renamed'],
	);
	undo.advance(1799);
	t.is(undo.updates.at(-1)?.length, 2);
	undo.advance(1);
	t.deepEqual(
		undo.updates.at(-1)?.map(item => item.message),
		['thread renamed'],
	);
	undo.advance(1200);
	t.deepEqual(undo.updates.at(-1), []);
	t.deepEqual(ordinary.updates.at(-1), {
		id: 1,
		message: 'saved',
		exiting: false,
	});
});

test('undo shortcut yields to modals and editable fields that own the chord', t => {
	const commandZ = {
		modifier: true,
		alt: false,
		shift: false,
		key: 'z',
		dialogOpen: false,
		typing: false,
	};
	t.true(shouldHandleUndoShortcut(commandZ));
	t.false(shouldHandleUndoShortcut({...commandZ, dialogOpen: true}));
	t.false(shouldHandleUndoShortcut({...commandZ, typing: true}));
	t.false(shouldHandleUndoShortcut({...commandZ, key: 'Z', shift: true}));
	t.false(shouldHandleUndoShortcut({...commandZ, modifier: false}));
});

test('composer input releases the shortcut while leaving Undo clickable for the full window', async t => {
	const f = undoFixture();
	f.queue.push({
		message: 'thread renamed',
		expiresAt: 5000,
		undo: async () => true,
	});
	t.true(f.queue.hasShortcut());
	f.queue.releaseShortcut();
	t.false(f.queue.hasShortcut());
	t.true(f.queue.hasEligible());
	t.true(await f.queue.undo(f.updates.at(-1)?.[0]?.id ?? 0));
	f.queue.push({
		message: 'thread archived',
		expiresAt: 5000,
		undo: async () => true,
	});
	t.true(f.queue.hasShortcut());
});

test('undo shortcut selects the latest unexpired action and sends it only once', async t => {
	const f = undoFixture();
	let resolveSecond!: (value: boolean) => void;
	let firstCalls = 0;
	let secondCalls = 0;
	f.queue.push({
		message: 'first',
		expiresAt: 1000,
		undo: async () => {
			firstCalls++;
			return true;
		},
	});
	f.queue.push({
		message: 'second',
		expiresAt: 500,
		undo: () => {
			secondCalls++;
			return new Promise<boolean>(resolve => (resolveSecond = resolve));
		},
	});
	const one = f.queue.undoLatest();
	const duplicate = f.queue.undoLatest();
	t.false(await duplicate);
	t.is(secondCalls, 1);
	resolveSecond(true);
	t.true(await one);
	f.advance(500);
	t.true(await f.queue.undoLatest());
	t.is(firstCalls, 1);
});

test('failed and rejected undo actions stay visible with an error until their exact expiry', async t => {
	const f = undoFixture();
	f.queue.push({message: 'removed', expiresAt: 250, undo: async () => false});
	t.false(await f.queue.undoLatest());
	t.is(f.updates.at(-1)?.[0]?.error, 'could not undo. try again.');
	f.advance(249);
	t.is(f.updates.at(-1)?.length, 1);
	f.advance(1);
	t.deepEqual(f.updates.at(-1), []);
	f.queue.push({
		message: 'changed',
		expiresAt: 400,
		undo: async () => {
			throw new Error('offline');
		},
	});
	t.false(await f.queue.undoLatest());
	t.is(f.updates.at(-1)?.[0]?.error, 'could not undo. try again.');
});

test('toast hides after 2400ms and finishes its 180ms exit using an injected clock', t => {
	const f = fixture();
	f.queue.push('theme changed');
	t.deepEqual(f.updates.at(-1), {
		id: 1,
		message: 'theme changed',
		exiting: false,
	});
	f.advance(2399);
	t.is(f.updates.length, 1);
	f.advance(1);
	t.deepEqual(f.updates.at(-1), {
		id: 1,
		message: 'theme changed',
		exiting: true,
	});
	f.advance(180);
	t.is(f.updates.at(-1), null);
});

test('toast queue shows messages in order and gives each a full display interval', t => {
	const f = fixture();
	f.queue.push('first');
	f.queue.push('second');
	t.is(f.updates.length, 1);
	f.advance(2580);
	t.deepEqual(f.updates.at(-1), {id: 2, message: 'second', exiting: false});
	f.advance(2399);
	t.false(f.updates.at(-1)?.exiting);
	f.advance(181);
	t.is(f.updates.at(-1), null);
});

test('changing drafts retires active and queued attachments while preserving other notices', t => {
	const f = fixture();
	const first = 'project-a/thread-1';
	f.queue.setAttachmentScope(first);
	f.queue.push('active attachment', first);
	f.queue.push('copied');
	f.queue.push('queued attachment', first);
	f.queue.push('imported');
	f.advance(2400);
	t.true(f.updates.at(-1)?.exiting);
	f.queue.setAttachmentScope('project-b/thread-1');
	t.is(f.updates.at(-1)?.message, 'copied');
	f.queue.push('late attachment', first);
	f.queue.setAttachmentScope(first);
	f.advance(2580);
	t.is(f.updates.at(-1)?.message, 'imported');
	f.queue.push('another attachment', first);
	f.queue.setAttachmentScope('project-a/thread-2');
	f.advance(2580);
	t.is(f.updates.at(-1), null);
	t.is(f.timers.size, 0);
});

test('disposing the toast queue cancels callbacks and rejects later messages', t => {
	const f = fixture();
	f.queue.push('first');
	f.queue.push('second');
	f.queue.dispose();
	t.is(f.timers.size, 0);
	f.queue.push('third');
	f.advance(10000);
	t.is(f.updates.length, 1);
});

test('import notice fires once, only after a successful metadata import (E-52)', async t => {
	const notices: string[] = [];
	const requested: string[] = [];
	const importSession = notifyImported(
		async id => {
			requested.push(id);
			return true;
		},
		message => notices.push(message),
	);
	t.true(await importSession('session-a'));
	t.deepEqual(requested, ['session-a']);
	t.deepEqual(notices, [importedToast]);
	t.is(
		importedToast,
		'thread metadata imported. selection and draft unchanged.',
	);
});

test('import notice stays silent when the import is refused or fails (E-52)', async t => {
	const notices: string[] = [];
	const refused = notifyImported(
		async () => false,
		message => notices.push(message),
	);
	t.false(await refused('session-a'));
	const failed = notifyImported(
		async () => {
			throw new Error('bridge failed');
		},
		message => notices.push(message),
	);
	await t.throwsAsync(failed('session-a'), {message: 'bridge failed'});
	t.deepEqual(notices, []);
});
