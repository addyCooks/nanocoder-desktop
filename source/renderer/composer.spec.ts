import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
	Composer,
	type ComposerProps,
	ConnectedComposer,
} from '@/renderer/composer';
import {keyHint} from '@/renderer/overlay-model';

const props: ComposerProps = {
	draft: 'retained fixture draft',
	editable: true,
	sendReason: null,
	controlReason: null,
	projectName: 'fixture',
	projectControls: null,
	mode: 'normal',
	defaultMode: 'normal',
	modePending: true,
	running: false,
	stopping: false,
	commands: [],
	onDraft() {},
	onSend() {},
	onCancel() {},
	onMode() {},
	onDefault() {},
	onConfig() {},
};
const render = (patch: Partial<ComposerProps> = {}) =>
	renderToStaticMarkup(createElement(Composer, {...props, ...patch}));

test('composer names model/provider scope for every thread and explains missing offers (CHAT-04 CHAT-10)', t => {
	let calls = 0;
	const html = render({
		onConfig: () => {
			calls++;
		},
		onMode: () => {
			calls++;
		},
	});
	t.true(
		html.includes('model and provider for every thread in project fixture'),
	);
	t.true(html.includes('available after the first message'));
	t.true(
		html.includes('Nanocoder supplies model options after a session exists'),
	);
	t.true(html.includes('ask anything…'));
	t.true(html.includes('<textarea'));
	t.is(calls, 0);
});

test('the attach-from-files control exposes the trusted-project requirement', t => {
	const reason = 'open a trusted project first';
	const html = render({onOpenFiles() {}, filesDisabledReason: reason});
	const button = html.match(
		/<button[^>]*aria-label="open files to attach context"[^>]*>/,
	)?.[0];
	t.truthy(button?.includes('disabled=""'));
	t.truthy(button?.includes(`aria-description="${reason}"`));
});

test('busy composer keeps the editable draft and cancel while blocking controls and send with reasons (CHAT-17)', t => {
	const html = render({
		running: true,
		modePending: false,
		controlReason: 'stop the running turn first',
		sendReason: 'another thread is running',
	});
	t.true(html.includes('retained fixture draft</textarea>'));
	t.notRegex(html, /<textarea[^>]*disabled/);
	t.regex(
		html,
		/<button(?=[^>]*aria-label="queue follow-up")(?=[^>]*disabled="")[^>]*>/,
	);
	t.regex(
		html,
		/<button(?=[^>]*role="combobox")(?=[^>]*aria-label="mode for this thread")(?=[^>]*disabled="")[^>]*>/,
	);
	t.true(html.includes('another thread is running'));
	t.true(html.includes('stop the running turn first'));
	t.true(html.includes('cancel turn'));
	t.true(html.includes('aria-describedby='));
});

test('a draft over the prompt limit names the limit and blocks send, while one at the limit can be sent (CHAT-16)', t => {
	const sendDisabled = /<button(?=[^>]*aria-label="send")(?=[^>]*disabled="")/;
	const over = render({draft: 'x'.repeat(100_001)});
	t.true(over.includes('message is over 100,000 characters'));
	t.regex(over, sendDisabled);
	// Whitespace around the message is trimmed before the limit applies.
	const atLimit = render({draft: ` ${'x'.repeat(100_000)} \n`});
	t.false(atLimit.includes('message is over'));
	t.notRegex(atLimit, sendDisabled);
	t.true(
		render({
			draft: 'x'.repeat(100_001),
			sendReason: 'another thread is running',
		}).includes('another thread is running'),
	);
});

test('mode selection distinguishes pending yolo from a project default and discloses alwaysAllow (CHAT-11 DEC-31)', t => {
	const html = render({mode: 'yolo'});
	t.true(html.includes('yolo · pending first message'));
	t.true(
		html.includes(
			'tools in Nanocoder&#x27;s alwaysAllow list still run without asking.',
		),
	);
	t.regex(
		html,
		/<button(?=[^>]*disabled="")[^>]*>use as this project&#x27;s default<\/button>/,
	);
	t.true(html.includes('yolo cannot be a project default'));
	const nonDefault = render({mode: 'plan', modePending: false});
	t.true(nonDefault.includes('use as this project&#x27;s default'));
	t.true(nonDefault.includes('project default: normal'));
});

test('project selects show only confirmed values and escape labels (CHAT-10 ACP-14)', t => {
	const html = render({
		projectName: '<fixture>',
		projectControls: {
			projectId: 'fixture',
			revision: 'fixture-revision',
			modelScope: 'project',
			threadId: null,
			modelGate: {enabled: true, reason: null},
			configOptions: [
				{
					id: 'model',
					name: 'model',
					currentValue: 'confirmed',
					options: [
						{name: 'old', value: 'old'},
						{name: '<confirmed>', value: 'confirmed'},
					],
				},
			],
		},
	});
	t.true(html.includes('model for every thread in project &lt;fixture&gt;'));
	t.true(
		html.includes(
			'aria-selected="true" data-value="confirmed" data-active="true">&lt;confirmed&gt;</li>',
		),
	);
	t.false(html.includes('<confirmed>'));
});

test('composer names this thread, not the project, when Nanocoder keeps model state per session (ACP-14 CHAT-10)', t => {
	const controls = {
		projectId: 'project',
		revision: 'revision',
		modelScope: 'thread' as const,
		threadId: 'thread',
		modelGate: {enabled: true, reason: null},
		configOptions: [
			{
				id: 'model' as const,
				name: 'model',
				currentValue: 'old',
				options: [{name: 'old', value: 'old'}],
			},
		],
	};
	const html = render({projectControls: controls});
	t.true(html.includes('model for this thread in project fixture'));
	t.true(html.includes('model applies to this thread only.'));
	t.false(html.includes('every thread'));
	const shared = render({
		projectControls: {...controls, modelScope: 'project'},
	});
	t.true(shared.includes('model for every thread in project fixture'));
	t.true(shared.includes('model applies to every thread in fixture.'));
	t.false(shared.includes('this thread only'));
});

test('composer shows reported context as one labelled percentage with exact token counts (CHAT-19 U.5)', t => {
	const absent = render();
	t.false(absent.includes('role="progressbar"'));
	t.false(absent.includes('composer-context'));
	t.false(absent.includes('estimated'));
	const actual = render({context: {used: 32, size: 100}});
	t.is(actual.match(/role="progressbar"/g)?.length, 1);
	t.regex(actual, /<span[^>]*role="progressbar"[^>]*>Context 32%<\/span>/);
	t.true(actual.includes('aria-valuenow="32"'));
	t.true(actual.includes('aria-valuetext="32 of 100 reported context tokens"'));
	t.true(actual.includes('title="32 of 100 reported context tokens"'));
});

test('composer shows one draft hint, help row and control note without a prompt glyph (C-01 C-02 C-05 C-09)', t => {
	const ready = render({draft: '', modePending: false});
	t.true(ready.includes('ready for your next message'));
	t.true(ready.includes('enter a message to send'));
	t.true(ready.includes(keyHint('↵ send · ⇧↵ newline')));
	t.false(ready.includes('›'));
	t.regex(
		ready,
		/composer-send"><svg[^>]*lucide-arrow-up[^>]*aria-hidden="true"/,
	);
	t.true(
		ready.includes(
			'model applies to every thread in fixture. tools in Nanocoder&#x27;s alwaysAllow list still run without asking.',
		),
	);
	const running = render({
		running: true,
		modePending: false,
		controlReason: 'model + mode locked until the project turn stops',
		sendReason: null,
		onQueueFollowUp() {},
	});
	t.true(running.includes('enter queues a follow-up for the next turn'));
	t.false(running.includes('composer-hint-row'));
	t.true(running.includes('write a follow-up for the next turn…'));
	t.true(running.includes('composer-cancel">cancel turn</button>'));
	t.true(
		running.includes(
			'model + mode locked until the project turn stops. model applies to every thread in fixture.',
		),
	);
	t.false(running.includes('stop the project turn'));
	t.false(running.includes('draft is not queued'));
});

test('the composer shows follow-up status, text and guarded send/remove controls (#70)', t => {
	const armed = render({
		running: true,
		draft: '',
		followUp: {text: 'check the build next', status: 'armed'},
		onSendFollowUp() {},
		onRemoveFollowUp() {},
	});
	t.true(armed.includes('aria-label="queued follow-up"'));
	t.true(armed.includes('data-status="armed"'));
	t.true(armed.includes('>Queued<'));
	t.true(
		armed.includes('Sends as a new turn after this one finishes normally.'),
	);
	t.true(armed.includes('check the build next'));
	t.false(armed.includes('composer-followup-send'));
	t.notRegex(
		armed,
		/<button(?=[^>]*aria-label="remove queued follow-up")(?=[^>]*disabled="")[^>]*>/,
	);

	const held = render({
		running: false,
		draft: '',
		followUp: {text: 'resume after cancel', status: 'held'},
		onSendFollowUp() {},
		onRemoveFollowUp() {},
	});
	t.true(held.includes('data-status="held"'));
	t.true(held.includes('>Held<'));
	t.true(held.includes('resume after cancel'));
	t.true(held.includes('Review and send when ready.'));
	t.regex(
		held,
		/<button type="button"[^>]*composer-followup-send[^>]*>send follow-up<\/button>/,
	);

	const blocked = render({
		running: false,
		draft: '',
		sendReason: 'this thread is archived; unarchive it before sending',
		followUp: {text: 'wait for unarchive', status: 'held'},
		onSendFollowUp() {},
		onRemoveFollowUp() {},
	});
	t.regex(
		blocked,
		/<button(?=[^>]*composer-followup-send)(?=[^>]*disabled="")[^>]*>/,
	);
});

test('the draft textarea describes its state and keyboard hint together', t => {
	const html = render({draft: ''});
	const described = /<textarea[^>]*aria-describedby="([^"]+)"/.exec(html)?.[1];
	const [descriptionId, helpId] = (described ?? '').split(' ');
	t.is(described?.split(' ').length, 2);
	t.true(
		html.includes(
			`<span id="${descriptionId}" class="sr-only" aria-hidden="true">ready for your next message; enter a message to send</span>`,
		),
	);
	t.true(html.includes(`aria-describedby="${descriptionId}"`));
	t.true(html.includes(`<p id="${helpId}" class="sr-only composer-help">`));
	t.true(html.includes(keyHint('↵ send · ⇧↵ newline')));
	t.false(html.includes('composer-hint-row'));
	const busy = render({
		running: true,
		modePending: false,
		sendReason: 'another thread is running',
	});
	t.true(
		busy.includes(
			'class="sr-only" aria-hidden="true">another thread is running</span>',
		),
	);
});

test('the options disclosure is a button that controls its body (C-05)', t => {
	const html = render({});
	const toggle =
		/<button type="button" class="composer-options-toggle" aria-label="mode and project default details" title="mode and project default" aria-expanded="false" aria-controls="([^"]+)"><svg/.exec(
			html,
		);
	const id = toggle?.[1] ?? '';
	t.truthy(id);
	t.true(html.includes(`<div id="${id}" class="gate-actions" hidden="">`));
	t.false(html.includes('<details'));
});

test('stashed drafts show one labelled list with a count and first-line options (#73)', t => {
	const html = render({
		stashes: [
			{id: 's1', preview: 'fix the login bug'},
			{id: 's2', preview: 'second draft'},
		],
	});
	t.regex(
		html,
		/<button type="button" role="combobox"[^>]*aria-label="stashed drafts"[^>]*data-value=""/,
	);
	t.true(html.includes('<span class="dropdown-value">2 stashed drafts</span>'));
	t.true(html.includes('fix the login bug'));
	t.true(html.includes('second draft'));
});

test('a composer without stashed drafts shows no stash list (#73)', t => {
	t.false(render({stashes: []}).includes('stashed draft'));
});

test('one stashed draft is named in the singular (#73)', t => {
	const html = render({stashes: [{id: 's1', preview: 'only'}]});
	t.true(html.includes('<span class="dropdown-value">1 stashed draft</span>'));
});

test('an open stash list is expanded and its listbox is not hidden (#73)', t => {
	const html = render({
		stashes: [
			{id: 's1', preview: 'one'},
			{id: 's2', preview: 'two'},
		],
		stashMenuOpen: true,
	});
	t.regex(
		html,
		/role="combobox"[^>]*aria-label="stashed drafts"[^>]*aria-expanded="true"/,
	);
	const list =
		/<ul[^>]*aria-label="stashed drafts"[^>]*>/.exec(html)?.[0] ?? '';
	t.true(list.includes('role="listbox"'));
	t.false(list.includes('hidden'));
});

test('the connected composer shows the draft it reads from its store, not one passed in (CHAT-03)', t => {
	const {draft: _unused, ...rest} = props;
	const html = renderToStaticMarkup(
		createElement(ConnectedComposer, {
			...rest,
			subscribeDraft: () => () => {},
			getDraft: () => 'draft from the store',
		}),
	);
	t.true(html.includes('draft from the store</textarea>'));
	t.false(html.includes('retained fixture draft'));
});

test('#73 cited passages show as removable chips with an optional comment field', t => {
	const quote = 'a quoted sentence from the reply';
	const html = render({
		citations: [{id: 'c1', quote, comment: 'is this still true?'}],
	});
	t.true(html.includes('aria-label="cited passages for your next message"'));
	t.true(html.includes(`title="${quote}"`));
	t.true(html.includes('aria-label="comment on the cited passage"'));
	t.true(html.includes('maxLength="200"'));
	t.true(html.includes('value="is this still true?"'));
	t.true(html.includes('aria-label="remove cited passage"'));
	t.false(render().includes('cited passages for your next message'));
});
