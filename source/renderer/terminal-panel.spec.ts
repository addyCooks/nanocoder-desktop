import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {TerminalPanel} from '@/renderer/terminal-panel';
import {leavesTerminal} from '@/renderer/terminal-view';
import type {TerminalSnapshot} from '@/shared/terminal';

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

test('TERM-14 connection preview is available only for an idle trusted terminal', t => {
	const html = render();
	t.true(html.includes('Remote shell'));
	t.regex(
		html,
		/role="combobox"[^>]*aria-label="Connection"[^>]*data-value="ssh"/u,
	);
	t.true(html.includes('>Docker<'));
	t.false(render(snapshot, 'Trust first').includes('Remote shell'));
	t.false(render({...snapshot, status: 'running'}).includes('Remote shell'));
});
