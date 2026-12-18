import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {expect, type Page, test} from '@playwright/test';
import type {DesktopApi} from '@/shared/desktop-api';
import {MAX_PROMPT_LENGTH, type ThreadRequest} from '@/shared/ipc';
import {activeThreadId, showDraftInRail} from './qa/rail-draft';
import {openSeededProject} from './qa/seeded-project';
import {turnCancelled, turnEnded} from './qa/turn-state';
import {
	type Capture,
	type FixtureEdit,
	launchCapture,
	setTheme,
	setWidth,
} from './qa/ui-capture/harness';
import {MODEL_EDITS} from './qa/ui-capture/state-conversation';
import {visibleTextContrast} from './qa/ui-contrast';
import {openWorkbenchTab, workbenchToggle} from './qa/workbench';

const stashChord = process.platform === 'darwin' ? 'Meta+s' : 'Control+s';
const message = (page: Page) =>
	page.getByRole('textbox', {name: 'message', exact: true});
const cancel = (page: Page) =>
	page.getByRole('button', {name: 'cancel turn', exact: true});
const allow = (page: Page) =>
	page.getByRole('radio', {name: 'Allow', exact: true});
const chip = (page: Page) =>
	page
		.getByRole('form', {name: 'composer', exact: true})
		.getByRole('region', {name: 'queued follow-up', exact: true});
const sendQueued = (page: Page) =>
	chip(page).getByRole('button', {name: 'send follow-up', exact: true});
const stashControl = (page: Page) =>
	page.getByRole('combobox', {name: 'stashed drafts', exact: true});
const userMessages = (page: Page, text: string) =>
	page
		.getByRole('list', {name: 'conversation', exact: true})
		.locator('.gate-message-user')
		.getByText(text, {exact: true});

async function showDraft(page: Page) {
	await page
		.getByRole('button', {name: 'Show saved draft', exact: true})
		.click();
	await expect(message(page)).toBeVisible();
}

async function approve(page: Page) {
	await allow(page).check();
	await page.getByRole('button', {name: 'Confirm', exact: true}).click();
}

async function enter(page: Page, text: string) {
	await message(page).fill(text);
	await message(page).press('Enter');
}

async function armed(page: Page, text: string) {
	await expect(chip(page)).toHaveAttribute('data-status', 'armed');
	await expect(chip(page)).toContainText(text);
	await expect(sendQueued(page)).toHaveCount(0);
	await expect(message(page)).toHaveValue('');
}

async function held(page: Page, text: string) {
	await expect(chip(page)).toHaveAttribute('data-status', 'held');
	await expect(chip(page)).toContainText(text);
	await expect(sendQueued(page)).toBeEnabled();
	await expect(userMessages(page, text)).toHaveCount(0);
}

function assertPrivateBytes(file: string, sentinel: string) {
	expect(readFileSync(file).includes(sentinel), file).toBe(false);
}

function scanProfile(directory: string, sentinel: string) {
	for (const entry of readdirSync(directory, {withFileTypes: true})) {
		const file = path.join(directory, entry.name);
		if (entry.isDirectory()) scanProfile(file, sentinel);
		else if (entry.isFile()) assertPrivateBytes(file, sentinel);
	}
}

async function withProject(
	mode: string,
	run: (capture: Capture, folder: string) => Promise<void>,
	options: {
		edits?: readonly FixtureEdit[];
		linuxPasswordStore?: 'system' | 'basic';
		privateText?: string;
	} = {},
) {
	const capture = await launchCapture(options);
	const folder = capture.project('composer-fixture', mode);
	try {
		await capture.openProject(folder);
		await expect(message(capture.page)).toBeEnabled();
		await run(capture, folder);
	} finally {
		await capture.app.close();
		try {
			if (options.privateText)
				scanProfile(path.join(capture.work, 'profile'), options.privateText);
		} finally {
			rmSync(capture.work, {recursive: true, force: true});
		}
	}
}

async function checkDiagnostics(capture: Capture, sentinel: string) {
	const snapshot = await capture.page.evaluate(async () => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		const ui = await desktop.getUiState({});
		if (!ui.ok || !ui.value.activeProjectId) throw new Error('Missing project');
		const result = await desktop.getDiagnostics({
			projectId: ui.value.activeProjectId,
		});
		if (!result.ok) throw new Error(result.error.code);
		return result.value;
	});
	expect(snapshot.lines.length).toBeGreaterThan(0);
	expect(JSON.stringify(snapshot)).not.toContain(sentinel);

	const destination = path.join(capture.work, 'fixture-diagnostics.txt');
	await capture.app.evaluate(({dialog}, filePath) => {
		dialog.showSaveDialog = (async () => ({
			canceled: false,
			filePath,
		})) as typeof dialog.showSaveDialog;
	}, destination);
	const exported = await capture.page.evaluate(
		request =>
			(window as unknown as {desktop: DesktopApi}).desktop.exportDiagnostics(
				request,
			),
		{projectId: snapshot.projectId, snapshotId: snapshot.id},
	);
	expect(exported).toEqual({ok: true, value: {status: 'exported'}});
	expect(readFileSync(destination, 'utf8')).toBe(snapshot.lines.join('\n'));
	assertPrivateBytes(destination, sentinel);
}

test('CHAT-17 side chat explains the project turn lock and keeps the draft until sent', async () => {
	await withProject('wait-for-cancel', async ({page}) => {
		await enter(page, 'Review the dashboard layout');
		await expect(cancel(page)).toBeEnabled();
		await workbenchToggle(page).click();
		await page.locator('.launch-actions').getByText('Side chat').click();
		const side = page.locator('.side-chat');
		const input = side.getByRole('textbox', {name: 'Side chat message'});
		const send = side.getByRole('button', {name: 'Send side chat'});
		const stop = side.getByRole('button', {name: 'Stop side chat'});
		const hint = side.locator('.composer-hint-row');
		const draft = 'Compare the chart colours';
		const reason =
			'Another turn is running in this project. You can send when it ends.';
		await input.fill(draft);
		await expect(send).toBeDisabled();
		await expect(hint).toHaveText(reason);
		await expect(hint).toBeVisible();
		await expect(send).toHaveAccessibleDescription(reason);
		await expect(input).toHaveAccessibleDescription(/Another turn is running/);
		await input.press('Enter');
		await expect(input).toHaveValue(draft);
		await expect(userMessages(page, draft)).toHaveCount(0);
		await message(page).fill('Keep this in the main chat');
		await expect(
			page.getByRole('button', {name: 'queue follow-up'}),
		).toBeEnabled();
		await cancel(page).click();
		await expect(send).toBeEnabled();
		await expect(side.getByText(reason)).toHaveCount(0);
		await expect(input).toHaveValue(draft);
		await send.click();
		await expect(stop).toBeEnabled();
		await expect(side.getByText(reason)).toHaveCount(0);
		await expect(userMessages(page, draft)).toHaveCount(1);
		await expect(input).toHaveValue('');
		await stop.click();
		await expect(send).toBeDisabled();
		await expect(hint).toHaveCount(0);
		await expect(message(page)).toHaveValue('Keep this in the main chat');
	});
});

test('CHAT-17 a replaceable follow-up waits for approval and sends once after natural completion', async () => {
	await withProject('ok', async ({page}) => {
		await enter(page, 'First fixture turn');
		await showDraft(page);
		await message(page).fill('Unsent fixture draft during approval');
		await message(page).press(stashChord);
		await expect(message(page)).toHaveValue('');
		await expect(chip(page)).toHaveCount(0);
		await message(page).press(stashChord);
		await expect(message(page)).toHaveValue(
			'Unsent fixture draft during approval',
		);
		await expect(stashControl(page)).toHaveCount(0);
		await message(page).fill('');
		await message(page).press('Enter');
		await expect(chip(page)).toHaveCount(0);

		const removed = 'Remove this fixture follow-up';
		await enter(page, removed);
		await armed(page, removed);
		await chip(page)
			.getByRole('button', {name: 'remove queued follow-up', exact: true})
			.click();
		await expect(chip(page)).toHaveCount(0);

		const replaced = 'Replace this fixture follow-up';
		const followUp = 'Send this fixture follow-up once';
		await enter(page, replaced);
		await armed(page, replaced);
		await message(page).fill(followUp);
		await page
			.getByRole('button', {name: 'replace follow-up', exact: true})
			.click();
		await armed(page, followUp);
		await expect(chip(page)).not.toContainText(replaced);
		await expect(userMessages(page, followUp)).toHaveCount(0);
		await expect(allow(page)).toBeVisible();
		await expect(cancel(page)).toBeVisible();

		for (const theme of ['dark', 'light'] as const) {
			await setTheme(page, theme);
			expect(await visibleTextContrast(page, theme)).toEqual([]);
		}
		const draft = 'Keep this separate fixture draft';
		await message(page).fill(draft);
		await approve(page);
		await expect(userMessages(page, followUp)).toHaveCount(1);
		await showDraft(page);
		await expect(chip(page)).toHaveCount(0);
		await expect(message(page)).toHaveValue(draft);

		// The second turn reaches its own approval before it can complete.
		await approve(page);
		await expect(turnEnded(page)).toBeVisible();
		await expect(cancel(page)).toHaveCount(0);
		await expect(userMessages(page, followUp)).toHaveCount(1);
		await expect(userMessages(page, replaced)).toHaveCount(0);
		await expect(userMessages(page, removed)).toHaveCount(0);
		await expect(message(page)).toHaveValue(draft);
	});
});

test('CHAT-17 a short docked window shows the queued turn controls before focus', async () => {
	await withProject(
		'wait-for-cancel',
		async ({page}) => {
			await enter(page, 'Check the fixture layout');
			await expect(
				page.getByText('Working on it.', {exact: true}),
			).toBeVisible();
			await expect(
				page.getByRole('combobox', {name: /model for/}),
			).toContainText('qwen3-coder:30b');
			await enter(page, 'First line\nSecond line\nThird line');
			await expect(chip(page)).toHaveAttribute('data-status', 'armed');
			await message(page).fill('Separate draft');
			await page.setViewportSize({width: 640, height: 480});
			await openWorkbenchTab(page, 'terminal');
			await expect(
				page.getByRole('region', {name: 'your project terminal'}),
			).toBeVisible();
			await expect(message(page)).toBeHidden();
			await page.getByRole('button', {name: 'close terminal panel'}).click();
			await expect(message(page)).toHaveValue('Separate draft');
			await expect(cancel(page)).toBeInViewport({ratio: 1});
			await expect(
				page.getByRole('button', {name: 'replace follow-up', exact: true}),
			).toBeInViewport({ratio: 1});
		},
		{edits: MODEL_EDITS},
	);
});

test('CHAT-17 cancellation holds a follow-up until explicitly sent', async () => {
	await withProject('ok', async ({page}) => {
		const followUp = 'Hold this fixture follow-up after cancellation';
		const draft = 'Keep this unsent fixture draft';
		await enter(page, 'Cancel this fixture turn');
		await showDraft(page);
		await enter(page, followUp);
		await armed(page, followUp);
		await message(page).fill(draft);
		await cancel(page).click();
		await expect(turnCancelled(page)).toBeVisible();
		await held(page, followUp);
		await expect(message(page)).toHaveValue(draft);
		await expect(message(page)).toHaveAccessibleDescription(
			/^follow-up held above for explicit send /,
		);

		await setWidth(page, 640);
		for (const theme of ['dark', 'light'] as const) {
			await setTheme(page, theme);
			await expect(sendQueued(page)).toBeInViewport({ratio: 1});
			await expect(message(page)).toBeInViewport({ratio: 1});
			expect(await visibleTextContrast(page, theme)).toEqual([]);
		}
		await chip(page)
			.getByRole('button', {name: 'remove queued follow-up'})
			.focus();
		await page.keyboard.press('Tab');
		await expect(sendQueued(page)).toBeFocused();
		await expect(sendQueued(page)).toHaveCSS('outline-width', '2px');
		await page.keyboard.press('Enter');
		await expect(userMessages(page, followUp)).toHaveCount(1);
		await expect(chip(page)).toHaveCount(0);
		await approve(page);
		await expect(turnEnded(page)).toBeVisible();
		await expect(userMessages(page, followUp)).toHaveCount(1);
		await expect(message(page)).toHaveValue(draft);
	});
});

test('CHAT-17 SEC-07 renderer reload holds the follow-up and full quit discards it', async () => {
	const sentinel = 'FOLLOW_UP_70_RELOAD_FIXTURE_NEVER_PERSIST';
	await withProject(
		'ok',
		async (capture, folder) => {
			const {page} = capture;
			await enter(page, 'Fixture turn before renderer reload');
			await showDraft(page);
			await enter(page, sentinel);
			await armed(page, sentinel);

			await openSeededProject(page, folder);
			await held(page, sentinel);
			const profile = path.join(capture.work, 'profile');
			assertPrivateBytes(path.join(profile, 'desktop.sqlite'), sentinel);
			for (const file of readdirSync(profile).filter(name =>
				name.startsWith('desktop.sqlite-'),
			)) {
				assertPrivateBytes(path.join(profile, file), sentinel);
			}
			await checkDiagnostics(capture, sentinel);

			await sendQueued(page).click();
			await expect(userMessages(page, sentinel)).toHaveCount(1);
			await expect(chip(page)).toHaveCount(0);

			const discarded = 'FOLLOW_UP_70_QUIT_FIXTURE_NEVER_PERSIST';
			await showDraft(page);
			await enter(page, discarded);
			await armed(page, discarded);
			await capture.restart();
			await openSeededProject(capture.page, folder, async () => {});
			await expect(message(capture.page)).toBeEnabled();
			await expect(chip(capture.page)).toHaveCount(0);
			await expect(userMessages(capture.page, discarded)).toHaveCount(0);
		},
		{privateText: sentinel},
	);
});

async function stashPreviews(page: Page, scope: ThreadRequest) {
	return page.evaluate(async request => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		const result = await desktop.composer.get(request);
		if (!result.ok) throw new Error(result.error.code);
		return result.value.stashes.map(stash => stash.preview);
	}, scope);
}

test('#73 choose a stashed draft by keyboard without sending or changing attachments', async () => {
	await withProject('files', async ({page}, folder) => {
		const draft = message(page);
		const older = '  Earlier fixture draft\nSecond line  ';
		const newer =
			'Later fixture draft with a wide first line to exercise the restore list';
		const file = 'notes.txt';
		writeFileSync(path.join(folder, file), 'Synthetic notes');
		await openWorkbenchTab(page, 'files');
		await page.getByRole('treeitem', {name: file}).click();
		await page
			.getByRole('button', {name: 'attach to chat', exact: true})
			.click();
		const removeFile = page.getByRole('button', {
			name: 'remove notes.txt',
			exact: true,
		});
		for (const text of [older, newer]) {
			await draft.fill(text);
			await draft.press(stashChord);
			await expect(draft).toHaveValue('');
		}
		await expect(removeFile).toBeVisible();
		await removeFile.click();
		await workbenchToggle(page).click();

		const originalId = await (await showDraftInRail(page)).getAttribute(
			'data-thread-id',
		);
		expect(originalId).toBeTruthy();
		await page.getByRole('button', {name: 'new thread', exact: true}).click();
		await expect.poll(() => activeThreadId(page)).not.toBe(originalId);
		await draft.press(stashChord);
		await expect(draft).toHaveValue('');
		await page.locator(`[data-thread-id="${originalId}"] .thread-open`).click();

		await page.setViewportSize({width: 860, height: 560});
		const menu = page
			.getByRole('listbox')
			.filter({has: page.getByRole('option', {name: newer})});
		await page
			.getByRole('button', {name: 'command palette', exact: true})
			.click();
		await page.keyboard.press(stashChord);
		await expect(page.getByRole('dialog')).toBeVisible();
		await expect(menu).toHaveCount(0);
		await page.keyboard.press('Escape');
		await draft.press(stashChord);
		await expect(menu.getByRole('option')).toHaveText([
			newer,
			/Earlier fixture draft/,
		]);
		await expect(menu).toBeInViewport({ratio: 1});
		await page.keyboard.press('Escape');
		await expect(menu).toHaveCount(0);
		await expect(draft).toBeFocused();
		await draft.press(stashChord);
		await expect(menu).toBeVisible();
		await page.keyboard.press('End');
		await page.keyboard.press('Enter');
		await expect(draft).toHaveValue(older);
		await expect(stashControl(page)).toHaveText('1 stashed draft');
		await expect(stashControl(page)).toBeEnabled();
		await expect(draft).toBeFocused();
		await expect(removeFile).toHaveCount(0);
		await draft.fill('');
		await draft.press(stashChord);
		await expect(draft).toHaveValue(newer);
		await expect(stashControl(page)).toHaveCount(0);
		await expect(chip(page)).toHaveCount(0);
		await expect(page.locator('.gate-message-user')).toHaveCount(0);

		await draft.press(stashChord);
		await expect(draft).toHaveValue('');
		const whitespace = '  \n ';
		await draft.fill(whitespace);
		await draft.press(stashChord);
		await expect(draft).toHaveValue('');
		await draft.press(stashChord);
		await expect(
			page.getByRole('option', {name: 'whitespace-only draft'}),
		).toBeVisible();
		await page.keyboard.press('Home');
		await page.keyboard.press('Enter');
		await expect(draft).toHaveValue(whitespace);
		await expect(stashControl(page)).toHaveText('1 stashed draft');
		await expect(stashControl(page)).toBeEnabled();

		const oversized = 'x'.repeat(MAX_PROMPT_LENGTH + 1);
		await draft.fill(oversized);
		await draft.press(stashChord);
		await expect(draft).toHaveValue(oversized);
		await expect(page.getByRole('alert')).toContainText(
			/limit|characters|too long/i,
		);
	});
});

test('#73 SEC-07 draft stashes survive reload and are discarded on quit', async () => {
	const sentinel = 'STASH_73_FIXTURE_NEVER_PERSIST';
	await withProject(
		'ok',
		async (capture, folder) => {
			const {page} = capture;
			const connected = await page.evaluate(() =>
				(window as unknown as {desktop: DesktopApi}).desktop.connectNanocoder(),
			);
			expect(connected.ok && connected.value.status).toBe('connected');
			await showDraftInRail(page);
			await message(page).fill(sentinel);
			await message(page).press(stashChord);
			await expect(message(page)).toHaveValue('');
			await expect(chip(page)).toHaveCount(0);
			const scope = await page.evaluate(async () => {
				const {desktop} = window as unknown as {desktop: DesktopApi};
				const ui = await desktop.getUiState({});
				if (!ui.ok || !ui.value.activeProjectId || !ui.value.activeThreadId)
					throw new Error('Missing active fixture thread');
				return {
					projectId: ui.value.activeProjectId,
					threadId: ui.value.activeThreadId,
				};
			});
			const openThread = (targetPage: Page) =>
				targetPage
					.locator(`[data-thread-id="${scope.threadId}"] .thread-open`)
					.click();
			await checkDiagnostics(capture, sentinel);
			await openSeededProject(page, folder);
			expect(await stashPreviews(page, scope)).toEqual([sentinel]);
			await openThread(page);
			await expect(message(page)).toBeEnabled();
			await expect(stashControl(page)).toBeEnabled();
			await message(page).press(stashChord);
			await expect(message(page)).toHaveValue(sentinel);
			await expect(stashControl(page)).toHaveCount(0);
			await message(page).press(stashChord);
			await expect(message(page)).toHaveValue('');
			expect(await stashPreviews(page, scope)).toEqual([sentinel]);
			const profile = path.join(capture.work, 'profile');
			for (const name of readdirSync(profile).filter(name =>
				name.startsWith('desktop.sqlite'),
			)) {
				assertPrivateBytes(path.join(profile, name), sentinel);
			}

			await capture.restart();
			await openSeededProject(capture.page, folder, async () => {});
			const {page: restarted} = capture;
			expect(await stashPreviews(restarted, scope)).toEqual([]);
			await openThread(restarted);
			await expect(message(restarted)).toBeEnabled();
			await message(restarted).press(stashChord);
			await expect(message(restarted)).toHaveValue('');
			await expect(userMessages(restarted, sentinel)).toHaveCount(0);
		},
		{privateText: sentinel},
	);
});

const finishOnMarker: FixtureEdit = {
	from: 'async function runTurn(id, params) {\n\tconst {sessionId} = params;',
	to: `async function runTurn(id, params) {
	const {sessionId} = params;
	if (mode === 'composer-turn-gate') {
		say(sessionId, 'Waiting for the fixture to complete.');
		await new Promise(resolve => {
			const release = () => {
				if (!existsSync('.fake-composer-release')) return;
				watcher.close();
				cancellations.delete(sessionId);
				resolve();
			};
			const watcher = watch('.', {persistent: false}, release);
			cancellations.set(sessionId, () => {
				watcher.close();
				cancellations.delete(sessionId);
				resolve();
			});
			release();
		});
		send({id, result: {stopReason: existsSync('.fake-composer-release') ? 'end_turn' : 'cancelled'}});
		return;
	}`,
};

test('CHAT-17 switching threads hides the queue and preserves project busy handling', async () => {
	await withProject(
		'composer-turn-gate',
		async ({page}, folder) => {
			const otherThread = page.locator(
				'.thread-row[data-selected="false"] .thread-open',
			);
			const firstDraft = 'Draft belonging to the other fixture thread';
			await showDraftInRail(page);
			await message(page).fill(firstDraft);
			await page.getByRole('button', {name: 'new thread', exact: true}).click();
			await expect(message(page)).toHaveValue('');
			const followUp = 'Keep this follow-up on its fixture thread';
			await enter(page, 'Run this fixture turn while switching threads');
			await expect(
				page.getByText('Waiting for the fixture to complete.'),
			).toBeVisible();
			await enter(page, followUp);
			await armed(page, followUp);

			await otherThread.click();
			await expect(chip(page)).toHaveCount(0);
			await expect(message(page)).toHaveValue(firstDraft);
			await expect(
				page.getByRole('button', {name: 'send', exact: true}),
			).toBeDisabled();
			await expect(message(page)).toHaveAccessibleDescription(
				/another thread is running/,
			);

			writeFileSync(path.join(folder, '.fake-composer-release'), '');
			await expect(otherThread).toHaveAttribute('aria-label', /ready/i);
			await otherThread.click();
			await held(page, followUp);
			await sendQueued(page).click();
			await expect(turnEnded(page)).toBeVisible();
			await expect(userMessages(page, followUp)).toHaveCount(1);
			await expect(chip(page)).toHaveCount(0);
		},
		{edits: [finishOnMarker]},
	);
});

const savePrompts: FixtureEdit = {
	from: "if (mode === 'files' || mode === 'files-timeline')",
	to: `if (mode === 'composer-replay') {
		const file = '.fake-prompts-' + sessionId + '.jsonl';
		const [typed, ...attachments] = params.prompt;
		const toolCallId = typed.text === 'Please read notes.txt' ? 'saved-read-tool' : undefined;
		const extra = attachments.map(block => block.type === 'resource_link'
			? 'attached: ' + block.name + '\\n' + readFileSync(fileURLToPath(block.uri), 'utf8')
			: block.text);
		const text = [typed.text, ...extra].join('\\n');
		appendFileSync(file, JSON.stringify({text, toolCallId}) + '\\n');
		return filesFixture(id, {...params, fixtureToolCallId: toolCallId});
	}
	if (mode === 'files' || mode === 'files-timeline')`,
};

const stableToolCall: FixtureEdit = {
	from: 'toolCallId: `read-${Date.now()}`,',
	to: 'toolCallId: params.fixtureToolCallId ?? `read-${Date.now()}`,',
};

const replayPrompts: FixtureEdit = {
	from: "if (mode === 'replay-foreign')",
	to: `if (mode === 'composer-replay') {
		const file = '.fake-prompts-' + sessionId + '.jsonl';
		if (existsSync(file)) {
			const lines = readFileSync(file, 'utf8').trim().split('\\n');
			const first = existsSync('.fake-clear-prefix') ? 1 : 0;
			for (const line of lines.slice(first)) {
				const {text, toolCallId} = JSON.parse(line);
				update({
					sessionUpdate: 'user_message_chunk',
					content: {type: 'text', text},
				});
				if (toolCallId) update({
					sessionUpdate: 'tool_call',
					toolCallId,
					title: 'read_file',
					status: 'completed',
				});
				say(sessionId, 'Fixture response.');
			}
		}
		send({id, result: {modes: modeState(), ...disabledEcho(params)}});
		return;
	}
	if (mode === 'replay-foreign')`,
};

test('CHAT-08 CHAT-16 recall after prefix removal requires a surviving tool anchor for each prompt', async () => {
	await withProject(
		'composer-replay',
		async (capture, folder) => {
			const cleared = 'Review the old fixture context';
			const first = 'Review the fixture export';
			const second = 'Please read notes.txt';
			const attached = 'Check the attached fixture notes';
			const fileName = 'notes.txt';
			const fileContent = 'Synthetic attachment contents';
			writeFileSync(path.join(folder, fileName), fileContent);
			const {page} = capture;
			for (const prompt of [cleared, first, second]) {
				await enter(page, prompt);
				await expect(userMessages(page, prompt)).toHaveCount(1);
				await expect(turnEnded(page)).toBeVisible();
			}

			await openWorkbenchTab(page, 'files');
			await page.getByRole('treeitem', {name: fileName}).click();
			await page
				.getByRole('button', {name: 'attach to chat', exact: true})
				.click();
			await expect(
				page.getByRole('button', {name: 'remove notes.txt', exact: true}),
			).toBeVisible();
			await message(page).press('ArrowUp');
			await expect(message(page)).toHaveValue('');
			await enter(page, attached);
			await expect(userMessages(page, attached)).toHaveCount(1);
			await expect(
				page
					.getByRole('list', {name: 'Attachments', exact: true})
					.getByText('notes.txt', {exact: true}),
			).toBeVisible();
			await expect(
				page
					.getByRole('list', {name: 'conversation', exact: true})
					.getByText('read notes.txt: ' + fileContent),
			).toBeVisible();
			await expect(turnEnded(page)).toBeVisible();

			await message(page).press('ArrowUp');
			await expect(message(page)).toHaveValue(attached);
			await message(page).press('ArrowUp');
			await expect(message(page)).toHaveValue(second);
			await message(page).press('ArrowUp');
			await expect(message(page)).toHaveValue(first);
			await message(page).press('ArrowDown');
			await expect(message(page)).toHaveValue(second);
			await message(page).press('ArrowDown');
			await expect(message(page)).toHaveValue(attached);
			await message(page).press('ArrowDown');
			await expect(message(page)).toHaveValue('');
			await message(page).press('ArrowUp');
			await expect(message(page)).toHaveValue(attached);
			await message(page).press('End');
			await message(page).press('Space');
			await message(page).press('Backspace');
			await message(page).press('ArrowUp');
			await expect(message(page)).toHaveValue(attached);

			await message(page).fill('');
			await message(page).press('ArrowUp');
			await expect(message(page)).toHaveValue(attached);
			await page.getByRole('button', {name: 'new thread', exact: true}).click();
			await expect(message(page)).toHaveValue('');
			await message(page).press('ArrowUp');
			await expect(message(page)).toHaveValue('');
			await page
				.locator('.thread-row[data-selected="false"] .thread-open')
				.click();
			await expect(message(page)).toHaveValue(attached);
			await message(page).press('ArrowDown');
			await expect(message(page)).toHaveValue(attached);

			const encryptedKey = path.join(
				capture.work,
				'profile',
				'prompt-recall.key',
			);
			expect(readFileSync(encryptedKey).length).toBeGreaterThan(32);
			writeFileSync(path.join(folder, '.fake-clear-prefix'), '');
			await capture.restart();
			await openSeededProject(capture.page, folder, async () => {});
			await capture.page
				.getByRole('region', {name: 'project threads'})
				.getByRole('button', {name: /^Review the old fixture context/})
				.click();
			await expect(userMessages(capture.page, first)).toHaveCount(1);
			await expect(userMessages(capture.page, cleared)).toHaveCount(0);
			await expect(
				capture.page
					.getByRole('list', {name: 'conversation', exact: true})
					.getByText(fileContent),
			).toBeVisible();
			await expect(message(capture.page)).toBeEnabled();
			await message(capture.page).press('ArrowUp');
			await expect(message(capture.page)).toHaveValue(second);
			await message(capture.page).press('ArrowUp');
			await expect(message(capture.page)).toHaveValue(second);
		},
		{
			edits: [savePrompts, stableToolCall, replayPrompts],
			linuxPasswordStore: 'system',
		},
	);
});

test('CHAT-08 CHAT-16 Linux basic storage preserves replay and live recall without persisting a key', async () => {
	test.skip(process.platform !== 'linux', 'basic_text is a Linux backend');
	await withProject(
		'composer-replay',
		async (capture, folder) => {
			const prompt = 'Review the fixture without a keyring';
			const encryptedKey = path.join(
				capture.work,
				'profile',
				'prompt-recall.key',
			);
			const backend = await capture.app.evaluate(({safeStorage}) =>
				safeStorage.getSelectedStorageBackend(),
			);
			expect(backend).toBe('basic_text');
			await enter(capture.page, prompt);
			await expect(turnEnded(capture.page)).toBeVisible();
			await message(capture.page).press('ArrowUp');
			await expect(message(capture.page)).toHaveValue(prompt);
			expect(existsSync(encryptedKey)).toBe(false);

			await capture.restart();
			await openSeededProject(capture.page, folder, async () => {});
			await capture.page
				.getByRole('region', {name: 'project threads'})
				.getByRole('button', {name: /^Review the fixture without a keyring/})
				.click();
			await expect(userMessages(capture.page, prompt)).toHaveCount(1);
			await expect(message(capture.page)).toBeEnabled();
			await message(capture.page).press('ArrowUp');
			await expect(message(capture.page)).toHaveValue('');
			expect(existsSync(encryptedKey)).toBe(false);
		},
		{edits: [savePrompts, replayPrompts], linuxPasswordStore: 'basic'},
	);
});

const citeButton = (page: Page) =>
	page.getByRole('button', {name: 'cite selected text', exact: true});
const citedList = (page: Page) =>
	page.getByRole('list', {name: 'cited passages for your next message'});
const citeComment = (page: Page) =>
	citedList(page).getByRole('textbox', {name: 'comment on the cited passage'});

async function firstReply(page: Page) {
	await enter(page, 'First fixture turn');
	const reply = page.locator('[data-cite-body]').first();
	await expect(reply).toContainText('files fixture done');
	return reply;
}

test('#73 a cited passage is offered only inside one assistant reply, sent once with its comment, and never stored', async () => {
	const quote = 'files fixture done';
	const comment = 'CITE_73_COMMENT_NEVER_PERSIST';
	await withProject(
		'files',
		async ({page}) => {
			const reply = await firstReply(page);
			await expect(citeButton(page)).toHaveCount(0);
			// Not the user's own message, and not a selection across messages.
			await userMessages(page, 'First fixture turn').selectText();
			await expect(citeButton(page)).toHaveCount(0);
			await page.getByRole('list', {name: 'conversation'}).selectText();
			await expect(citeButton(page)).toHaveCount(0);

			await reply.selectText();
			await citeButton(page).click();
			await expect(citedList(page).getByTitle(quote)).toBeVisible();
			await expect(citeButton(page)).toHaveCount(0);
			await citeComment(page).fill(comment);
			await citeComment(page).press('Enter');
			await expect(message(page)).toBeFocused();

			await message(page).fill('please check this passage');
			await message(page).press('Enter');
			const received = page
				.locator('.gate-message-agent')
				.filter({hasText: 'Passage cited from an earlier reply'});
			await expect(received).toHaveCount(1);
			await expect(received).toContainText(quote);
			await expect(received).toContainText(comment);
			// It goes with one message only.
			await expect(citedList(page)).toHaveCount(0);
			await message(page).fill('and a second message');
			await message(page).press('Enter');
			await expect(userMessages(page, 'and a second message')).toBeVisible();
			await expect(
				page.getByText(/Passage cited from an earlier reply/),
			).toHaveCount(1);
		},
		{privateText: comment},
	);
});

test('#73 SEC-07 cited passages survive reload, can be removed, and are discarded on quit', async () => {
	const quote = 'a quoted line from the reply';
	await withProject('ok', async (capture, folder) => {
		const {page} = capture;
		const connected = await page.evaluate(() =>
			(window as unknown as {desktop: DesktopApi}).desktop.connectNanocoder(),
		);
		expect(connected.ok && connected.value.status).toBe('connected');
		await showDraftInRail(page);
		const scope = await page.evaluate(async () => {
			const {desktop} = window as unknown as {desktop: DesktopApi};
			const ui = await desktop.getUiState({});
			if (!ui.ok || !ui.value.activeProjectId || !ui.value.activeThreadId)
				throw new Error('Missing active fixture thread');
			return {
				projectId: ui.value.activeProjectId,
				threadId: ui.value.activeThreadId,
			};
		});
		const held = (target: Page) =>
			target.evaluate(async request => {
				const {desktop} = window as unknown as {desktop: DesktopApi};
				const state = await desktop.composer.get(request);
				return state.ok ? state.value.citations.map(item => item.quote) : null;
			}, scope);
		const openThread = (target: Page) =>
			target
				.locator(`[data-thread-id="${scope.threadId}"] .thread-open`)
				.click();
		const stored = await page.evaluate(
			async ([request, text]) => {
				const {desktop} = window as unknown as {desktop: DesktopApi};
				return desktop.composer.setCitations({
					...(request as ThreadRequest),
					citations: [
						{id: crypto.randomUUID(), quote: text as string, comment: 'kept'},
					],
				});
			},
			[scope, quote],
		);
		expect(stored.ok).toBe(true);

		await openSeededProject(page, folder);
		await openThread(page);
		await expect(citedList(page).getByTitle(quote)).toBeVisible();
		await expect(citeComment(page)).toHaveValue('kept');

		await citedList(page)
			.getByRole('button', {name: 'remove cited passage', exact: true})
			.click();
		await expect(citedList(page)).toHaveCount(0);
		await expect(message(page)).toBeFocused();
		expect(await held(page)).toEqual([]);
		await openSeededProject(page, folder);
		await openThread(page);
		await expect(message(page)).toBeEnabled();
		await expect(citedList(page)).toHaveCount(0);

		await page.evaluate(
			async ([request, text]) => {
				const {desktop} = window as unknown as {desktop: DesktopApi};
				await desktop.composer.setCitations({
					...(request as ThreadRequest),
					citations: [
						{id: crypto.randomUUID(), quote: text as string, comment: ''},
					],
				});
			},
			[scope, quote],
		);
		expect(await held(page)).toEqual([quote]);

		await capture.restart();
		await openSeededProject(capture.page, folder, async () => {});
		expect(await held(capture.page)).toEqual([]);
	});
});

test('#73 citations stop at five passages and a passage over the limit is refused', async () => {
	test.setTimeout(90_000);
	await withProject('files', async ({page}) => {
		const reply = await firstReply(page);
		for (let count = 1; count <= 5; count++) {
			await reply.selectText();
			await citeButton(page).click();
			await expect(citedList(page).getByRole('listitem')).toHaveCount(count);
		}
		await reply.selectText();
		await citeButton(page).click();
		// Earlier notices are shown first, one after the other.
		await expect(
			page.getByRole('status', {name: 'notification'}),
		).toContainText('you can cite up to 5 passages in one message', {
			timeout: 30_000,
		});
		await expect(citedList(page).getByRole('listitem')).toHaveCount(5);
	});
});
