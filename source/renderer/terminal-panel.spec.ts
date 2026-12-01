import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {OpenCycleGate} from '@/renderer/settings-controller';
import {TerminalAutoStart, TerminalDock} from '@/renderer/terminal-dock';
import {TerminalPanel} from '@/renderer/terminal-panel';
import {leavesTerminal} from '@/renderer/terminal-view';
import {createTerminalStore, type TerminalStore} from '@/renderer/use-terminal';
import type {TerminalApi, TerminalSnapshot} from '@/shared/terminal';

const snapshot: TerminalSnapshot = {
	projectId: 'one',
	sequence: 1,
	status: 'stopped',
	shell: null,
	cols: 80,
	rows: 24,
	output: '',
	truncated: false,
	exitCode: null,
	reason: null,
	agentCommand: null,
};
const render = (
	state: TerminalSnapshot | null = snapshot,
	disabledReason: string | null = null,
) =>
	renderToStaticMarkup(
		createElement(TerminalPanel, {
			snapshot: state,
			loading: false,
			pending: false,
			error: null,
			disabledReason,
			projectName: 'fixture',
			onAction: async () => true,
			onData() {},
			onResize() {},
			onClose() {},
			onOpenUrl() {},
		}),
	);

test('terminal panel offers explicit lifecycle controls and documented screen-reader and keyboard access', t => {
	const html = render();
	for (const label of [
		'start terminal',
		'Clear output',
		'stop',
		'Screen-reader mode',
		'Ctrl+Shift+Tab',
		'close terminal panel',
		'your terminal',
	])
		t.true(html.includes(label));
	t.true(html.includes('aria-pressed="false"'));
	t.false(html.includes('>Preview<'));
	t.true(render({...snapshot, status: 'running'}).includes('Restart terminal'));
	t.true(
		render(snapshot, 'trust before starting').includes('trust before starting'),
	);
	t.true(render(null).includes('unavailable'));
	t.false(render(null).includes('○ loading'));
});

async function dockFixture() {
	const store = createTerminalStore({
		get: async ({projectId}) => ({
			ok: true,
			value: {...snapshot, projectId},
		}),
		onEvent: () => () => {},
	} as unknown as TerminalApi);
	const stop = store.connect();
	await store.controller()?.select('one');
	return {store, stop};
}
const dock = (store: TerminalStore, projectId: string) =>
	renderToStaticMarkup(
		createElement(TerminalDock, {
			store,
			gate: new OpenCycleGate(),
			projectId,
			projectName: 'fixture',
			disabledReason: null,
			onOpenUrl() {},
			onClose() {},
		}),
	);

test('TERM-02 the dock shows the terminal state from its store for its own project only', async t => {
	const {store, stop} = await dockFixture();
	t.teardown(stop);
	t.true(dock(store, 'one').includes('○ stopped'));
	// Another project is not shown the state of the one the store follows.
	t.false(dock(store, 'two').includes('○ stopped'));
	t.true(dock(store, 'two').includes('○ loading'));
});

test('TERM-02 the auto start shows nothing', async t => {
	const {store, stop} = await dockFixture();
	t.teardown(stop);
	t.is(
		renderToStaticMarkup(
			createElement(TerminalAutoStart, {
				store,
				gate: new OpenCycleGate(),
				projectId: 'one',
				settingsLoaded: true,
				autoStart: true,
				chatCovered: false,
				disabledReason: null,
			}),
		),
		'',
	);
});

test('the terminal panel shows no agent command strip', t => {
	const html = render({
		...snapshot,
		agentCommand: {threadId: 'thread', command: 'echo hi', approval: 'allowed'},
	});
	t.false(html.includes('echo hi'));
	t.false(html.includes('Nanocoder agent activity'));
});

test('terminal escape chord is exact and does not consume normal tab or shell escape', t => {
	const event = {
		key: 'Tab',
		ctrlKey: true,
		shiftKey: true,
		altKey: false,
		metaKey: false,
	};
	t.true(leavesTerminal(event));
	t.false(leavesTerminal({...event, key: 'Escape'}));
	t.false(leavesTerminal({...event, ctrlKey: false}));
	t.false(leavesTerminal({...event, shiftKey: false}));
	t.false(leavesTerminal({...event, metaKey: true}));
	t.false(leavesTerminal({...event, altKey: true}));
});
