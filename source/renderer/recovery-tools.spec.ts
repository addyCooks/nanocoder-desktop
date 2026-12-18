import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RecoveryTools} from '@/renderer/recovery-tools';
import type {SupervisorState} from '@/shared/ipc';

const failure = 'redacted turn error';
const unused = () => Promise.reject(new Error('static markup never acts'));

function supervisor(status: SupervisorState['status']): SupervisorState {
	return {
		projectId: 'project-fixture',
		status,
		reason: null,
		runtime: null,
		agent: null,
		gates: null,
		activeThreadId: null,
		exit: null,
		restart: {attempt: 0, limit: 3, nextAttemptAt: null},
	};
}

function render(state: SupervisorState | null, turnFailure: string | null) {
	return renderToStaticMarkup(
		createElement(RecoveryTools, {
			state,
			turnFailure,
			onRetry: unused,
			onDiagnostics() {},
			diagnosticsBusy: false,
			diagnosticsMessage: '',
		}),
	);
}

const count = (html: string, text: string) => html.split(text).length - 1;

test('a failed turn announces its reason once and keeps distinct recovery stages', t => {
	for (const status of ['failed', 'untrusted', 'unsupported'] as const) {
		const state = supervisor(status);
		const same = render({...state, reason: failure}, failure);
		t.is(count(same, 'role="alert"'), 1);
		t.is(count(same, failure), 1);
		const next = render({...state, reason: 'restart refused'}, failure);
		t.is(count(next, failure), 1);
		t.is(count(next, 'restart refused'), 1);
	}
});

test('an idle process exit explains what stopped, and a failed turn keeps its own warning', t => {
	const state = {
		...supervisor('failed'),
		exit: {code: 3, signal: null},
		reason: 'Start the project again when you are ready.',
	};
	const idle = render(state, null);
	t.true(idle.includes('Nanocoder exited unexpectedly'));
	t.true(idle.includes('exit code 3'));
	t.true(idle.includes(state.reason));
	const stoppedTurn = render(state, failure);
	t.false(stoppedTurn.includes('Nanocoder exited unexpectedly'));
	t.is(count(stoppedTurn, failure), 1);
	t.true(stoppedTurn.includes('exit code 3'));
});

test('a turn failure with a ready or absent process shows one standalone alert', t => {
	for (const state of [supervisor('ready'), null]) {
		const html = render(state, failure);
		t.is(count(html, 'role="alert"'), 1);
		t.is(count(html, failure), 1);
		t.true(html.includes('your thread and unsent draft are still here.'));
	}
});

function renderWithNew(status: SupervisorState['status'], newPending = false) {
	return renderToStaticMarkup(
		createElement(RecoveryTools, {
			state: supervisor(status),
			turnFailure: null,
			onRetry: unused,
			onDiagnostics() {},
			diagnosticsBusy: false,
			diagnosticsMessage: '',
			onNew() {},
			newPending,
		}),
	);
}

test('a failed process offers a metadata-only new thread after diagnostics, refused with its reason while a thread request is pending', t => {
	const idle = renderWithNew('failed');
	t.true(idle.includes('start a new thread'));
	t.true(
		idle.indexOf('review diagnostics') < idle.indexOf('start a new thread'),
	);
	t.false(idle.includes('waiting for the thread request'));
	const pending = renderWithNew('failed', true);
	t.true(pending.includes('waiting for the thread request or native dialog'));
	const button =
		pending
			.split('<button')
			.find(part => part.includes('start a new thread')) ?? '';
	t.true(button.includes('disabled=""'));
});

test('a process that is not failed offers no new thread action', t => {
	t.false(renderWithNew('ready').includes('start a new thread'));
});

test('a refusal that starting again cannot fix offers no retry but keeps diagnostics', t => {
	const state = {...supervisor('failed'), reason: 'inside this project'};
	const retryable = render(state, null);
	t.true(retryable.includes('retry Nanocoder'));
	const blocked = render({...state, retry: false}, null);
	t.false(blocked.includes('retry Nanocoder'));
	t.true(blocked.includes('review diagnostics'));
	t.true(blocked.includes('inside this project'));
});

test('Nanocoder shows a spinner while starting or stopping', t => {
	for (const status of ['starting', 'stopping'] as const) {
		const html = render(supervisor(status), null);
		t.true(html.includes('ui-loading-mark'));
		t.true(html.toLowerCase().includes(`${status} nanocoder`));
	}
	t.false(render(supervisor('failed'), null).includes('ui-loading-mark'));
});

test('startup shows a single status without a recovery card or actions', t => {
	const html = render(supervisor('starting'), null);
	t.is(count(html, 'role="status"'), 1);
	t.false(html.includes('ui-card'));
	t.false(html.includes('<button'));
});
