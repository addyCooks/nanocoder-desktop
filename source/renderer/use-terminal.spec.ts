import test from 'ava';
import {createTerminalStore} from '@/renderer/use-terminal';
import type {
	TerminalApi,
	TerminalEvent,
	TerminalSnapshot,
} from '@/shared/terminal';

const snapshot = (projectId: string, sequence = 1): TerminalSnapshot => ({
	projectId,
	sequence,
	status: 'running',
	shell: null,
	cols: 80,
	rows: 24,
	output: '',
	truncated: false,
	exitCode: null,
	reason: null,
	agentCommand: null,
});

function bridgeFixture() {
	const calls: string[] = [];
	let listener: ((event: TerminalEvent) => void) | undefined;
	const request = async ({projectId}: {projectId: string}) => ({
		ok: true as const,
		value: snapshot(projectId),
	});
	const bridge: TerminalApi = {
		get: request,
		start: request,
		stop: request,
		restart: request,
		clear: request,
		write: async () => ({ok: true, value: null}),
		resize: async () => ({ok: true, value: null}),
		onEvent: receive => {
			listener = receive;
			calls.push('listen');
			return () => {
				listener = undefined;
				calls.push('unlisten');
			};
		},
	};
	return {
		bridge,
		calls,
		emit: (event: TerminalEvent) => listener?.(event),
		listening: () => listener !== undefined,
	};
}

const data = (projectId: string, sequence: number, text: string) =>
	({type: 'data', projectId, sequence, data: text}) as TerminalEvent;

test('TERM-02 the store keeps the terminal state with no subscriber and tells each subscriber about every change', async t => {
	const f = bridgeFixture();
	const store = createTerminalStore(f.bridge);
	t.is(store.snapshot(), null);
	t.is(store.controller(), null);
	t.teardown(store.connect());
	await store.controller()?.select('one');
	t.is(store.snapshot()?.snapshot?.projectId, 'one');
	// Output with nobody subscribed is still kept.
	f.emit(data('one', 2, 'while closed '));
	t.is(store.snapshot()?.snapshot?.output, 'while closed ');
	const first: string[] = [];
	const second: string[] = [];
	const stopFirst = store.subscribe(() =>
		first.push(store.snapshot()?.snapshot?.output ?? ''),
	);
	const stopSecond = store.subscribe(() =>
		second.push(store.snapshot()?.snapshot?.output ?? ''),
	);
	f.emit(data('one', 3, 'a'));
	f.emit(data('one', 4, 'b'));
	t.deepEqual(first, ['while closed a', 'while closed ab']);
	t.deepEqual(second, first);
	stopFirst();
	f.emit(data('one', 5, 'c'));
	t.is(first.length, 2);
	t.is(second.length, 3);
	stopSecond();
	t.is(store.snapshot()?.snapshot?.output, 'while closed abc');
});

test('TERM-02 the store follows one project at a time and drops output of another', async t => {
	const f = bridgeFixture();
	const store = createTerminalStore(f.bridge);
	t.teardown(store.connect());
	await store.controller()?.select('one');
	await store.controller()?.select('two');
	f.emit(data('one', 9, 'old project'));
	f.emit(data('two', 2, 'new project'));
	t.is(store.snapshot()?.projectId, 'two');
	t.is(store.snapshot()?.snapshot?.output, 'new project');
});

test('TERM-02 stopping the store stops listening and later events change nothing', async t => {
	const f = bridgeFixture();
	const store = createTerminalStore(f.bridge);
	const stop = store.connect();
	await store.controller()?.select('one');
	let notified = 0;
	store.subscribe(() => {
		notified++;
	});
	t.true(f.listening());
	stop();
	t.is(store.controller(), null);
	t.false(f.listening());
	f.emit(data('one', 5, 'late'));
	t.is(notified, 0);
	t.is(store.snapshot()?.snapshot?.output, '');
	t.deepEqual(f.calls, ['listen', 'unlisten']);
});

test('TERM-02 connecting again replaces the controller and the older stop leaves the newer one running', async t => {
	const f = bridgeFixture();
	const store = createTerminalStore(f.bridge);
	const stopOlder = store.connect();
	const older = store.controller();
	const stopNewer = store.connect();
	const newer = store.controller();
	t.not(older, newer);
	stopOlder();
	t.is(store.controller(), newer);
	await store.controller()?.select('one');
	t.is(store.snapshot()?.projectId, 'one');
	stopNewer();
	t.is(store.controller(), null);
});
