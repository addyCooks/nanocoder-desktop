import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
	type ElectronApplication,
	expect,
	type Page,
	test,
} from '@playwright/test';
import type {DesktopApi} from '@/shared/desktop-api';
import type {IpcResult, ProjectEvent, ThreadSnapshot} from '@/shared/ipc';
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {openFolderFromPalette} from './qa/open-folder';
import {turnCancelled, turnEnded} from './qa/turn-state';

let work: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
	work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'nd-threads-')));
	const root = path.join(work, 'project');
	const cli = path.join(work, 'nanocoder', 'dist', 'cli.js');
	mkdirSync(path.dirname(cli), {recursive: true});
	mkdirSync(root);
	writeFileSync(
		path.join(work, 'nanocoder', 'package.json'),
		JSON.stringify({
			name: '@nanocollective/nanocoder',
			version: '9.9.9',
			type: 'module',
			bin: {nanocoder: 'dist/cli.js'},
		}),
	);
	copyFileSync('source/main/nanocoder/fixtures/fake-nanocoder.mjs', cli);
	await launchThreadApp();
	await app.evaluate(({dialog}, root) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [root],
		})) as typeof dialog.showOpenDialog;
	}, root);
});

async function launchThreadApp() {
	app = await electron.launch({
		args: ['.', `--user-data-dir=${path.join(work, 'profile')}`],
		env: qaEnvironment(process.env, {
			cliPath: path.join(work, 'nanocoder', 'dist', 'cli.js'),
			nodePath: process.execPath,
		}),
	});
	page = await app.firstWindow();
}

test.afterEach(async () => {
	await app?.close();
	if (work) rmSync(work, {recursive: true, force: true});
});

test('connecting initialises Nanocoder without creating or resuming a session (CHAT-04)', async () => {
	const connected = await page.evaluate(() =>
		(window as unknown as {desktop: DesktopApi}).desktop.connectNanocoder(),
	);
	expect(connected.ok && connected.value.status).toBe('connected');
	if (!connected.ok || connected.value.status !== 'connected')
		throw new Error('Expected the fixture to connect');
	expect(Object.keys(connected.value).sort()).toEqual(['agent', 'status']);
	const diagnostics = await page.evaluate(async () => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		const ui = await desktop.getUiState({});
		if (!ui.ok || !ui.value.activeProjectId)
			throw new Error('Expected a selected project');
		return desktop.getDiagnostics({projectId: ui.value.activeProjectId});
	});
	expect(diagnostics.ok).toBe(true);
	if (!diagnostics.ok) throw new Error(diagnostics.error.code);
	expect(diagnostics.value.lines).toContain('{"method":"initialize"}');
	for (const method of ['session/new', 'session/resume', 'session/set_mode'])
		expect(diagnostics.value.lines).not.toContain(JSON.stringify({method}));
});

test('long thread titles stay inside the rail with visible glyphs, selection rule and keyboard focus at every width and theme (U.3)', async () => {
	await page.emulateMedia({reducedMotion: 'reduce'});
	await page.getByRole('button', {name: 'open a project folder'}).click();
	const selected = page.locator('.thread-row[data-selected="true"]');
	await expect(selected).toBeVisible();
	const title = 'waiting-approval fixture '.repeat(7).trim();
	const renamed = await page.evaluate(async title => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		const ui = await desktop.getUiState({});
		if (!ui.ok || !ui.value.activeProjectId || !ui.value.activeThreadId)
			throw new Error('Expected a selected desktop thread');
		return desktop.renameThread({
			projectId: ui.value.activeProjectId,
			threadId: ui.value.activeThreadId,
			title,
		});
	}, title);
	expect(renamed.ok).toBe(true);
	await expect(selected.locator('.thread-title')).toHaveText(title);
	for (const theme of ['dark', 'light']) {
		await page.evaluate(theme => {
			document.documentElement.dataset.theme = theme;
		}, theme);
		for (const width of [1240, 1020, 840]) {
			await page.setViewportSize({width, height: 900});
			await page.keyboard.press('Tab');
			await selected.locator('.thread-open').focus();
			await expect(selected.locator('.thread-open')).toBeFocused();
			await expect(selected.locator('.thread-open')).toHaveCSS(
				'outline-width',
				'2px',
			);
			const bounds = await selected.evaluate(element => {
				const rail = element.closest('.shell-project-rail');
				const section = element.closest('.thread-rail');
				const title = element.querySelector('.thread-title');
				if (!rail || !section || !title)
					throw new Error('Expected the complete thread rail');
				const outer = rail.getBoundingClientRect();
				const row = element.getBoundingClientRect();
				return {
					track: Number.parseFloat(
						getComputedStyle(section).gridTemplateColumns,
					),
					available: section.getBoundingClientRect().width,
					railLeft: outer.left,
					railRight: outer.right,
					rowLeft: row.left,
					rowRight: row.right,
					titleWidth: title.clientWidth,
					titleContent: title.scrollWidth,
					scrollLeft: rail.scrollLeft,
				};
			});
			expect.soft(bounds.track).toBeLessThanOrEqual(bounds.available);
			expect(bounds.rowLeft).toBeGreaterThanOrEqual(bounds.railLeft);
			expect(bounds.rowRight).toBeLessThanOrEqual(bounds.railRight);
			expect(bounds.scrollLeft).toBe(0);
			expect(bounds.titleContent).toBeGreaterThan(bounds.titleWidth);
			await expect(selected.locator('.thread-title')).toHaveCSS(
				'text-overflow',
				'ellipsis',
			);
			await expect(selected).toHaveCSS('border-left-color', 'rgba(0, 0, 0, 0)');
			await expect(selected).toHaveCSS(
				'background-color',
				theme === 'dark' ? 'rgb(32, 42, 59)' : 'rgb(230, 233, 253)',
			);
		}
	}
});

for (const [state, label] of [
	['new', 'new'],
	['ready', 'ready'],
	['running', 'running'],
	['waiting', 'approval required'],
	['interrupted', 'interrupted'],
	['view-only', 'view-only'],
] as const) {
	test(`selected ${state} row names its state with no status dot and keeps its selection rule in both themes (U.3)`, async () => {
		await page.emulateMedia({reducedMotion: 'reduce'});
		const root = path.join(work, 'project');
		if (state === 'running' || state === 'interrupted')
			writeFileSync(path.join(root, '.fake-nanocoder'), 'wait-for-cancel');
		await page.getByRole('button', {name: 'open a project folder'}).click();
		const selected = page.locator('.thread-row[data-selected="true"]');
		await expect(selected).toBeVisible();
		if (state !== 'new') {
			await page
				.getByRole('textbox', {name: 'message'})
				.fill('synthetic glyph');
			await page.getByRole('button', {name: 'send', exact: true}).click();
			if (state === 'running' || state === 'interrupted') {
				await expect(page.locator('.ui-badge--running')).toBeVisible();
				if (state === 'interrupted') {
					await page
						.getByRole('button', {name: 'cancel turn', exact: true})
						.click();
					await expect(page.getByText('turn interrupted')).toBeVisible();
					await expect(turnCancelled(page)).toHaveCount(1);
				}
			} else {
				const approval = page.getByRole('region', {name: 'permission request'});
				await expect(approval).toBeVisible();
				if (state !== 'waiting') {
					await approval
						.getByRole('radio', {name: 'Deny', exact: true})
						.press('2');
					await expect(turnEnded(page)).toBeVisible();
				}
			}
		}
		if (state === 'view-only') {
			const changed = await page.evaluate(async () => {
				const {desktop} = window as unknown as {desktop: DesktopApi};
				const ui = await desktop.getUiState({});
				if (!ui.ok || !ui.value.activeProjectId)
					throw new Error('Expected a selected desktop project');
				return desktop.stopProject({projectId: ui.value.activeProjectId});
			});
			expect(changed.ok).toBe(true);
			writeFileSync(path.join(root, '.fake-nanocoder'), 'missing-session');
			await selected.locator('.thread-open').click();
			await expect(
				page.getByRole('region', {name: 'view-only thread'}),
			).toBeVisible();
		}
		await expect(selected.locator('.thread-status')).toHaveCount(0);
		// The first prompt renames the thread, and the rail can show the new state before the new title.
		const title = state === 'new' ? 'new thread' : 'synthetic glyph';
		await expect(selected.locator('.thread-title')).toHaveText(title);
		for (const theme of ['dark', 'light']) {
			await page.evaluate(theme => {
				document.documentElement.dataset.theme = theme;
			}, theme);
			await expect(selected.getByRole('button')).toHaveAccessibleName(
				`${title} · ${label}`,
			);
			await expect(selected).toHaveCSS(
				'background-color',
				theme === 'dark' ? 'rgb(32, 42, 59)' : 'rgb(230, 233, 253)',
			);
			await expect(selected).toHaveCSS('border-left-color', 'rgba(0, 0, 0, 0)');
		}
	});
}

test('the first thread prompt persists its real session before mapped content and answers only its own permission (CHAT-04, CHAT-06)', async () => {
	const result = await page.evaluate(async () => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		const connected = await desktop.connectNanocoder();
		const ui = await desktop.getUiState({});
		if (!connected.ok || !ui.ok || !ui.value.activeProjectId)
			throw new Error('Expected a selected project');
		const projectId = ui.value.activeProjectId;
		const created = await desktop.createThread({projectId});
		if (!created.ok) return {created};
		const threadId = created.value.id;
		const events: ProjectEvent[] = [];
		const identities: Promise<IpcResult<ThreadSnapshot>>[] = [];
		const answers: Promise<IpcResult<null>>[] = [];
		const unsubscribe = desktop.onProjectEvent(event => {
			events.push(event);
			if (event.type !== 'turn' || event.threadId !== threadId) return;
			for (const item of event.events) {
				if (item.type === 'user')
					identities.push(desktop.getThreadSnapshot({projectId, threadId}));
				if (item.type === 'permission')
					answers.push(
						desktop.answerThreadPermission({
							projectId,
							threadId,
							requestId: item.request.id,
							optionId:
								item.request.options.find(
									option => option.kind === 'reject_once',
								)?.id ?? '',
						}),
					);
			}
		});
		try {
			const prompted = await desktop.promptThread({
				projectId,
				threadId,
				text: 'synthetic thread request',
			});
			return {
				created,
				prompted,
				events,
				identities: await Promise.all(identities),
				answers: await Promise.all(answers),
				diagnostics: await desktop.getDiagnostics({projectId}),
			};
		} finally {
			unsubscribe();
		}
	});
	expect(result.created.ok).toBe(true);
	if (!result.created.ok) throw new Error(result.created.error.code);
	const threadId = result.created.value.id;
	expect(result.created.value.nanocoderSessionId).toBeNull();
	expect(result.prompted).toEqual({ok: true, value: {stopReason: 'end_turn'}});
	expect(result.answers).toEqual([{ok: true, value: null}]);
	expect(result.identities).toHaveLength(1);
	for (const identity of result.identities ?? []) {
		expect(identity.ok && identity.value.thread.nanocoderSessionId).toMatch(
			/^fake-session-[a-f0-9]{12}-[a-f0-9-]{36}$/,
		);
	}
	const turns = result.events?.filter(event => event.type === 'turn') ?? [];
	expect(turns.length).toBeGreaterThan(0);
	expect(turns.every(event => event.threadId === threadId)).toBe(true);
	expect(turns.map(event => event.sequence)).toEqual(
		turns.map((_, index) => index + 1),
	);
	expect(result.diagnostics?.ok).toBe(true);
	if (result.diagnostics?.ok) {
		const methods = result.diagnostics.value.lines.filter(line =>
			line.startsWith('{"method":'),
		);
		expect(methods.indexOf('{"method":"session/new"}')).toBeLessThan(
			methods.indexOf('{"method":"session/set_mode"}'),
		);
		expect(methods.indexOf('{"method":"session/set_mode"}')).toBeLessThan(
			methods.indexOf('{"method":"session/prompt"}'),
		);
	}
});

test('thread actions keep keyboard focus as running and idle commands change', async () => {
	writeFileSync(
		path.join(work, 'project', '.fake-nanocoder'),
		'wait-for-cancel',
	);
	await page.getByRole('button', {name: 'open a project folder'}).click();
	await expect(page.getByRole('textbox', {name: 'message'})).toBeEnabled();
	const scope = await page.evaluate(async () => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		const ui = await desktop.getUiState({});
		if (!ui.ok || !ui.value.activeProjectId || !ui.value.activeThreadId)
			throw new Error('Expected a selected thread');
		return {
			projectId: ui.value.activeProjectId,
			threadId: ui.value.activeThreadId,
		};
	});
	const trigger = page.getByRole('button', {
		name: 'thread actions',
		exact: true,
	});
	await trigger.press('Enter');
	const menu = page.getByRole('dialog', {name: 'thread actions', exact: true});
	const archive = menu.getByRole('button', {name: 'archive thread…'});
	await archive.focus();
	const turn = page.evaluate(scope => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		return desktop.promptThread({...scope, text: 'wait for cancellation'});
	}, scope);
	const close = menu.getByRole('button', {name: 'close', exact: true});
	await expect(archive).toBeDisabled();
	await expect(close).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
	await trigger.press('Enter');
	await expect(close).toBeFocused();
	const stopped = await page.evaluate(scope => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		return desktop.cancelThread(scope);
	}, scope);
	expect(stopped.ok).toBe(true);
	await turn;
	await expect(close).toHaveCount(0);
	await expect(menu.locator('button:enabled').first()).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(menu.locator('button:enabled').nth(1)).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
});

test('rename uses the shared dialog and preserves keyboard focus, draft and thread identity', async () => {
	await page
		.getByRole('button', {name: 'open a project folder', exact: true})
		.click();
	const input = page.getByRole('textbox', {name: 'message', exact: true});
	await expect(input).toBeEnabled();
	await input.fill('retained rename draft');
	const row = page.locator('.thread-row[data-selected="true"]');
	const id = await row.getAttribute('data-thread-id');
	if (!id) throw new Error('Missing selected thread id');
	const actions = page.getByRole('button', {
		name: 'thread actions',
		exact: true,
	});
	await actions.focus();
	await page.keyboard.press('Enter');
	const menu = page.getByRole('dialog', {name: 'thread actions', exact: true});
	const rename = menu.getByRole('button', {name: 'rename…', exact: true});
	await expect(rename).toBeFocused();
	const triggerRect = await actions.boundingBox();
	const menuRect = await menu.boundingBox();
	if (!triggerRect || !menuRect) throw new Error('Thread menu has no bounds');
	expect(
		Math.abs(menuRect.y - triggerRect.y - triggerRect.height),
	).toBeLessThan(8);
	expect(menuRect.width).toBeLessThanOrEqual(280);
	expect(
		await menu.evaluate(
			node => getComputedStyle(node, '::backdrop').backgroundColor,
		),
	).toBe('rgba(0, 0, 0, 0)');
	await page.keyboard.press('ArrowDown');
	await expect(
		menu.getByRole('button', {name: 'archive thread…'}),
	).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(rename).toBeFocused();
	await page.keyboard.press('Enter');
	const dialog = page.getByRole('dialog', {name: 'rename thread', exact: true});
	const title = dialog.getByRole('textbox', {
		name: 'thread title',
		exact: true,
	});
	await expect(title).toBeFocused();
	await title.fill('cancelled fixture title');
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(actions).toBeFocused();
	await expect(input).toHaveValue('retained rename draft');
	await page.keyboard.press('Enter');
	await menu.getByRole('button', {name: 'rename…', exact: true}).focus();
	await page.keyboard.press('Enter');
	await expect(title).toBeFocused();
	await title.fill('renamed fixture');
	await page.keyboard.press('Enter');
	await expect(dialog).toHaveCount(0);
	await expect(row.locator('.thread-title')).toHaveText('renamed fixture');
	await expect(row).toHaveAttribute('data-thread-id', id);
	await expect(input).toHaveValue('retained rename draft');
	await expect(actions).toBeFocused();
	await input.focus();
	await input.evaluate(element =>
		(element as HTMLTextAreaElement).setSelectionRange(2, 9),
	);
	await page.keyboard.press(
		process.platform === 'darwin' ? 'Meta+k' : 'Control+k',
	);
	const palette = page.getByRole('dialog', {
		name: 'command palette',
		exact: true,
	});
	await palette.getByRole('combobox').fill('rename thread');
	await page.keyboard.press('Enter');
	await expect(title).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect(input).toHaveValue('retained rename draft');
	expect(
		await input.evaluate(element => ({
			start: (element as HTMLTextAreaElement).selectionStart,
			end: (element as HTMLTextAreaElement).selectionEnd,
		})),
	).toEqual({start: 2, end: 9});
});

const undoChord = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';

function undoShortcutWasHandled() {
	return page.evaluate(
		mac =>
			!document.activeElement?.dispatchEvent(
				new KeyboardEvent('keydown', {
					key: 'z',
					metaKey: mac,
					ctrlKey: !mac,
					bubbles: true,
					cancelable: true,
				}),
			),
		process.platform === 'darwin',
	);
}

async function openThreadActions(action: string) {
	await page.getByRole('button', {name: 'thread actions', exact: true}).click();
	await page
		.getByRole('dialog', {name: 'thread actions', exact: true})
		.getByRole('button', {name: action, exact: true})
		.click();
}

async function openUndoFixture() {
	await page
		.getByRole('button', {name: 'open a project folder', exact: true})
		.click();
	const selected = page.locator('.thread-row[data-selected="true"]');
	await expect(selected).toBeVisible();
	const id = await selected.getAttribute('data-thread-id');
	if (!id) throw new Error('Missing fixture thread');
	return page.locator(`.thread-row[data-thread-id="${id}"]`);
}

test('#66 archive Undo by shortcut restores and selects the same thread', async () => {
	const row = await openUndoFixture();
	const title = await row.locator('.thread-title').innerText();
	await openThreadActions('archive thread…');
	const confirmation = page.getByRole('dialog', {
		name: 'archive thread',
		exact: true,
	});
	await confirmation
		.getByRole('button', {name: 'archive thread', exact: true})
		.click();
	await expect(confirmation).toHaveCount(0);
	const undo = page.getByRole('button', {
		name: `undo: thread archived · ${title}`,
		exact: true,
	});
	await expect(undo).toBeVisible();
	await expect(undo).not.toBeFocused();
	await page.keyboard.press(undoChord);
	await expect(undo).toHaveCount(0);
	await expect(row).toHaveAttribute('data-selected', 'true');
	await expect(row).toBeVisible();
});

test('#66 composer editing reclaims native text undo while rename Undo stays clickable', async () => {
	const row = await openUndoFixture();
	const original = await row.locator('.thread-title').innerText();
	await openThreadActions('rename…');
	const rename = page.getByRole('dialog', {name: 'rename thread', exact: true});
	await rename
		.getByRole('textbox', {name: 'thread title'})
		.fill('temporary fixture title');
	await rename.getByRole('button', {name: 'save title', exact: true}).click();
	await expect(rename).toHaveCount(0);
	const undo = page.getByRole('button', {
		name: 'undo: thread renamed · temporary fixture title',
		exact: true,
	});
	await expect(undo).toBeVisible();
	const composer = page.getByRole('textbox', {name: 'message', exact: true});
	const notice = await undo.boundingBox();
	const editor = await composer.boundingBox();
	if (!notice || !editor) throw new Error('Expected visible Undo and composer');
	expect(notice.y + notice.height).toBeLessThanOrEqual(editor.y);
	await composer.focus();
	await page.keyboard.insertText('new draft');
	await expect(composer).toHaveValue('new draft');
	await page.keyboard.press(undoChord);
	await expect(composer).toHaveValue('');
	await expect(row.locator('.thread-title')).toHaveText(
		'temporary fixture title',
	);
	await expect(composer).toBeFocused();
	await undo.click();
	await expect(composer).toBeFocused();
	await expect(row.locator('.thread-title')).toHaveText(original);
});

test('#66 remove hides immediately, restores the same row, then expires on a later removal', async () => {
	const row = await openUndoFixture();
	const title = await row.locator('.thread-title').innerText();
	const remove = async () => {
		await openThreadActions('remove from desktop…');
		const confirmation = page.getByRole('dialog', {
			name: 'remove from desktop',
			exact: true,
		});
		await confirmation
			.getByRole('button', {name: 'remove from desktop', exact: true})
			.click();
		await expect(confirmation).toHaveCount(0);
		await expect(row).toHaveCount(0);
	};
	const undo = page.getByRole('button', {
		name: `undo: thread removed from desktop · ${title}`,
		exact: true,
	});
	await remove();
	await undo.click();
	await expect(row).toBeVisible();
	await row.getByRole('button').first().click();
	await expect(row).toHaveAttribute('data-selected', 'true');
	await remove();
	await expect(undo).toBeVisible();
	await expect(undo).toHaveCount(0, {timeout: 8000});
	await page.keyboard.press(undoChord);
	await expect(row).toHaveCount(0);
});

test('#66 remove can be undone in the restored project after relaunch', async () => {
	const row = await openUndoFixture();
	const id = await row.getAttribute('data-thread-id');
	await app.close();
	await launchThreadApp();
	const restored = page.locator(`.thread-row[data-thread-id="${id}"]`);
	await expect(restored).toHaveAttribute('data-selected', 'true');
	await openThreadActions('remove from desktop…');
	await page
		.getByRole('dialog', {name: 'remove from desktop', exact: true})
		.getByRole('button', {name: 'remove from desktop', exact: true})
		.click();
	await expect(restored).toHaveCount(0);
	await page
		.getByRole('button', {name: 'undo: thread removed from desktop'})
		.click({timeout: 4000});
	await expect(restored).toBeVisible();
});

test('#66 switching projects dismisses the previous Undo and releases its shortcut', async () => {
	const row = await openUndoFixture();
	const first = path.join(work, 'project');
	const second = path.join(work, 'other-project');
	mkdirSync(second);
	await app.evaluate(({dialog}, folder) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [folder],
		})) as typeof dialog.showOpenDialog;
	}, second);
	await openFolderFromPalette(page, second);
	const switchTo = async (folder: string) => {
		await page.getByRole('button', {name: 'switch project'}).click();
		await page
			.getByRole('dialog', {name: 'your projects'})
			.getByRole('button', {
				name: `open ${path.basename(folder)}`,
				exact: true,
			})
			.click();
		await expect(page.locator('.project-switch-root')).toHaveText(folder);
		await expect(
			page.getByRole('dialog', {name: 'your projects'}),
		).toBeHidden();
	};
	await switchTo(first);
	await expect(row).toHaveAttribute('data-selected', 'true');
	await openThreadActions('archive thread…');
	await page
		.getByRole('dialog', {name: 'archive thread', exact: true})
		.getByRole('button', {name: 'archive thread', exact: true})
		.click();
	const undo = page.getByRole('button', {name: 'undo: thread archived'});
	await expect(undo).toBeVisible();
	await switchTo(second);
	await page.getByRole('button', {name: 'switch project'}).focus();
	expect(await undoShortcutWasHandled()).toBe(false);
	await expect(undo).toHaveCount(0, {timeout: 800});
});

test('#66 the approval question dialog owns the shortcut while an Undo is pending', async () => {
	writeFileSync(path.join(work, 'project', '.fake-nanocoder'), 'ask-user');
	const row = await openUndoFixture();
	await page
		.getByRole('textbox', {name: 'message', exact: true})
		.fill('fixture question');
	await openThreadActions('rename…');
	const rename = page.getByRole('dialog', {name: 'rename thread', exact: true});
	await rename.getByRole('textbox', {name: 'thread title'}).fill('ask fixture');
	await rename.getByRole('button', {name: 'save title', exact: true}).click();
	const undo = page.getByRole('button', {name: 'undo: thread renamed'});
	await expect(undo).toBeVisible();
	await page.getByRole('button', {name: 'send', exact: true}).click();
	const question = page.getByRole('alertdialog', {
		name: 'Nanocoder needs a choice',
	});
	await expect(
		question.getByRole('button', {name: 'close choice'}),
	).toBeFocused();
	expect(await undoShortcutWasHandled()).toBe(false);
	await page.keyboard.press('Escape');
	await expect(undo).toBeVisible();
	await expect(row.locator('.thread-title')).toHaveText('ask fixture');
});

test('#66 permanent history deletion still requires native consent and offers no Undo', async () => {
	writeFileSync(
		path.join(work, 'project', '.fake-nanocoder'),
		'reported-usage',
	);
	const row = await openUndoFixture();
	await page
		.getByRole('textbox', {name: 'message', exact: true})
		.fill('fixture history');
	await page.getByRole('button', {name: 'send', exact: true}).click();
	await expect(turnEnded(page)).toBeVisible();
	await app.evaluate(({dialog}) => {
		let calls = 0;
		dialog.showMessageBox = (async () => {
			calls++;
			return {response: calls === 1 ? 1 : 0, checkboxChecked: false};
		}) as typeof dialog.showMessageBox;
	});
	await openThreadActions('delete Nanocoder history…');
	await expect(row).toBeVisible();
	await openThreadActions('delete Nanocoder history…');
	await expect(row).toHaveCount(0);
	await expect(page.getByRole('button', {name: /^undo:/i})).toHaveCount(0);
});
