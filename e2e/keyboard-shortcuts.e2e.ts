import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
	test as base,
	type ElectronApplication,
	expect,
	type Locator,
	type Page,
} from '@playwright/test';
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {turnEnded} from './qa/turn-state';
import {workbenchToggle} from './qa/workbench';

const mac = process.platform === 'darwin';
const mod = mac ? 'Meta' : 'Control';
const commands = {
	palette: {label: 'command palette', initial: 'K', rebound: 'Shift+A'},
	newThread: {label: 'new thread', initial: 'N', rebound: 'Shift+E'},
	files: {label: 'toggle files', initial: 'Shift+O', rebound: 'Shift+H'},
	review: {label: 'toggle review', initial: 'Shift+D', rebound: 'Shift+M'},
	browser: {label: 'toggle browser', initial: 'Shift+B', rebound: 'Shift+U'},
	terminal: {label: 'toggle terminal', initial: 'Shift+J', rebound: 'Shift+Y'},
} as const;

type Binding = 'initial' | 'rebound';
type Workspace = {
	app: ElectronApplication;
	page: Page;
	restart(): Promise<void>;
};

const message = (page: Page) =>
	page.getByRole('textbox', {name: 'message', exact: true});
const palette = (page: Page) =>
	page.getByRole('dialog', {name: 'command palette', exact: true});
const paletteButton = (page: Page) =>
	page.getByRole('button', {name: 'command palette', exact: true});
const newThreadButton = (page: Page) =>
	page.getByRole('button', {name: 'new thread', exact: true});
const terminalButton = (page: Page) =>
	page.getByRole('button', {name: 'open terminal', exact: true});
const terminal = (page: Page) =>
	page.getByRole('region', {name: 'your project terminal', exact: true});
const terminalInput = (page: Page) =>
	page.getByRole('textbox', {name: 'your terminal input', exact: true});
const address = (page: Page) =>
	page.getByRole('textbox', {name: 'address', exact: true});
const transcript = (page: Page) =>
	page.getByRole('region', {name: 'conversation', exact: true});
const pressMod = (page: Page, keys: string) =>
	page.keyboard.press(`${mod}+${keys}`);

async function expectWorkspaceReady(page: Page) {
	await expect(message(page)).toBeEnabled();
	await expect(newThreadButton(page)).toBeEnabled();
}

const test = base.extend<{workspace: Workspace}>({
	workspace: async ({}, use) => {
		const work = realpathSync.native(
			mkdtempSync(path.join(tmpdir(), 'nd-keyboard-')),
		);
		const project = path.join(work, 'project');
		const cli = path.join(work, 'nanocoder/dist/cli.js');
		let app: ElectronApplication | undefined;
		try {
			mkdirSync(project);
			writeFileSync(path.join(project, 'notes.txt'), 'Keyboard fixture');
			mkdirSync(path.dirname(cli), {recursive: true});
			copyFileSync('source/main/nanocoder/fixtures/fake-nanocoder.mjs', cli);
			writeFileSync(
				path.join(work, 'nanocoder/package.json'),
				JSON.stringify({
					name: '@nanocollective/nanocoder',
					version: '9.9.9',
					type: 'module',
					bin: {nanocoder: 'dist/cli.js'},
				}),
			);

			async function launch() {
				const instance = await electron.launch({
					args: ['.', `--user-data-dir=${path.join(work, 'profile')}`],
					env: qaEnvironment(process.env, {
						cliPath: cli,
						nodePath: process.execPath,
					}),
				});
				app = instance;
				const page = await instance.firstWindow();
				await instance.evaluate(({BrowserWindow}) => {
					BrowserWindow.getAllWindows()[0].setContentSize(1240, 900);
				});
				return {app: instance, page};
			}

			const workspace: Workspace = {
				...(await launch()),
				async restart() {
					await workspace.app.close();
					app = undefined;
					Object.assign(workspace, await launch());
					await expectWorkspaceReady(workspace.page);
				},
			};
			await workspace.app.evaluate(({dialog}, folder) => {
				dialog.showOpenDialog = (async () => ({
					canceled: false,
					filePaths: [folder],
				})) as typeof dialog.showOpenDialog;
				dialog.showMessageBox = (async () => ({
					response: 0,
					checkboxChecked: false,
				})) as typeof dialog.showMessageBox;
			}, project);
			await workspace.page
				.getByRole('button', {name: 'open a project folder', exact: true})
				.click();
			await expectWorkspaceReady(workspace.page);
			await use(workspace);
		} finally {
			try {
				await app?.close();
			} finally {
				rmSync(work, {recursive: true, force: true});
			}
		}
	},
});

function shortcutLabel(keys: string): string {
	const key = keys.at(-1);
	if (!mac) return `Ctrl+${keys}`;
	return keys.startsWith('Shift+') ? `⌘⇧${key}` : `⌘${key}`;
}

function shortcutRow(panel: Locator, label: string) {
	return panel.locator('.shortcut-row').filter({
		has: panel.page().getByText(label, {exact: true}),
	});
}

async function expectBindingLabels(panel: Locator, binding: Binding) {
	for (const command of Object.values(commands)) {
		await expect(shortcutRow(panel, command.label).locator('kbd')).toHaveText(
			shortcutLabel(command[binding]),
		);
	}
}

async function expectWorkspaceBindingLabels(page: Page, binding: Binding) {
	for (const [button, keys, title] of [
		[paletteButton(page), commands.palette[binding], 'Command palette'],
		[terminalButton(page), commands.terminal[binding], 'Toggle terminal'],
	] as const) {
		await expect(button).toHaveAttribute('aria-keyshortcuts', `${mod}+${keys}`);
		await expect(button).toHaveAttribute(
			'title',
			`${title} (${shortcutLabel(keys)})`,
		);
		await expect(button.locator('kbd')).toHaveText(shortcutLabel(keys));
	}
	const newThreadKey = commands.newThread[binding];
	await expect(newThreadButton(page)).toHaveAttribute(
		'aria-keyshortcuts',
		`${mod}+${newThreadKey}`,
	);
	await expect(newThreadButton(page).locator('kbd')).toHaveText(
		shortcutLabel(newThreadKey),
	);
}

async function openShortcutSettings(page: Page) {
	await page.getByRole('button', {name: 'settings', exact: true}).click();
	const dialog = page.getByRole('dialog', {name: 'settings', exact: true});
	await dialog.getByRole('tab', {name: 'shortcuts', exact: true}).click();
	return dialog;
}

function changeShortcut(settings: Locator, label: string) {
	return settings.getByRole('button', {
		name: `change shortcut for ${label}`,
		exact: true,
	});
}

async function expectShortcutDialog(page: Page, binding: Binding) {
	await transcript(page).focus();
	await page.keyboard.press('?');
	const shortcuts = page.getByRole('dialog', {
		name: 'keyboard shortcuts',
		exact: true,
	});
	await expect(shortcuts).toBeVisible();
	await expectBindingLabels(shortcuts, binding);
	await page.keyboard.press('Escape');
	await expect(shortcuts).toBeHidden();
}

async function exercisePaletteAndNewThread(page: Page, binding: Binding) {
	await message(page).focus();
	if (binding === 'rebound') {
		await pressMod(page, commands.palette.initial);
		await expect(palette(page)).toBeHidden();
	}
	await pressMod(page, commands.palette[binding]);
	await expect(palette(page).getByRole('combobox')).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(palette(page)).toBeHidden();
	await expect(message(page)).toBeFocused();

	await message(page).fill('Keyboard fixture draft');
	const rows = page.locator('.thread-row[data-thread-id]');
	await expect(rows.first()).toBeVisible();
	const count = await rows.count();
	if (binding === 'rebound') {
		await pressMod(page, commands.newThread.initial);
		await expect(message(page)).toHaveValue('Keyboard fixture draft');
		await expect(rows).toHaveCount(count);
	}
	await pressMod(page, commands.newThread[binding]);
	await expect(rows).toHaveCount(count + 1);
	await expect(message(page)).toBeFocused();
	await expect(message(page)).toHaveValue('');
}

async function exercisePanelToggles(page: Page, binding: Binding) {
	const toggle = workbenchToggle(page);
	for (const name of ['files', 'review', 'browser'] as const) {
		const panel = page.getByRole('tabpanel', {name, exact: true});
		const tab = page.getByRole('tab', {name, exact: true});
		await message(page).focus();
		if (binding === 'rebound') {
			await pressMod(page, commands[name].initial);
			await expect(toggle).toHaveAttribute('aria-expanded', 'false');
		}
		await pressMod(page, commands[name][binding]);
		await expect(panel).toBeVisible();
		await expect(tab).toHaveAttribute('aria-selected', 'true');
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
		const keys = commands[name][binding];
		const title = `Toggle ${name} (${shortcutLabel(keys)})`;
		await expect(toggle).toHaveAttribute('aria-keyshortcuts', `${mod}+${keys}`);
		await expect(toggle).toHaveAttribute('title', title);
		await expect(toggle.locator('kbd')).toHaveText(shortcutLabel(keys));
		await expect(tab).toHaveAttribute('title', title);
		await toggle.click();
		await expect(panel).toBeHidden();

		await toggle.click();
		await expect(panel).toBeVisible();
		await pressMod(page, commands[name][binding]);
		await expect(panel).toBeHidden();
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	}

	const terminalHeader = terminalButton(page);
	await message(page).focus();
	if (binding === 'rebound') {
		await pressMod(page, commands.terminal.initial);
		await expect(terminal(page)).toBeHidden();
	}
	await pressMod(page, commands.terminal[binding]);
	await expect(terminal(page)).toBeVisible();
	await expect(terminalHeader).toHaveAttribute('aria-expanded', 'true');
	await terminalHeader.click();
	await expect(terminal(page)).toBeHidden();
	await terminalHeader.click();
	await expect(terminal(page)).toBeVisible();
	await pressMod(page, commands.terminal[binding]);
	await expect(terminal(page)).toBeHidden();
}

test('#74 default shortcuts activate the palette, new thread and the same panels as the header', async ({
	workspace: {page},
}) => {
	await expectWorkspaceBindingLabels(page, 'initial');
	await expectShortcutDialog(page, 'initial');
	await exercisePaletteAndNewThread(page, 'initial');
	await exercisePanelToggles(page, 'initial');
});

test('#74 all editable shortcuts update labels, survive restart, and reset', async ({
	workspace,
}) => {
	test.slow();
	let {page} = workspace;
	const settings = await openShortcutSettings(page);
	await expectBindingLabels(settings, 'initial');
	for (const command of Object.values(commands)) {
		await changeShortcut(settings, command.label).press('Enter');
		await pressMod(page, command.rebound);
		await expect(
			shortcutRow(settings, command.label).locator('kbd'),
		).toHaveText(shortcutLabel(command.rebound));
	}
	await page.keyboard.press('Escape');
	await expect(settings).toBeHidden();
	await expectWorkspaceBindingLabels(page, 'rebound');
	await expectShortcutDialog(page, 'rebound');

	await workspace.restart();
	page = workspace.page;
	await expectWorkspaceBindingLabels(page, 'rebound');
	await expectShortcutDialog(page, 'rebound');
	await exercisePaletteAndNewThread(page, 'rebound');
	await exercisePanelToggles(page, 'rebound');

	const reset = await openShortcutSettings(page);
	await reset
		.getByRole('button', {name: 'reset shortcuts to defaults', exact: true})
		.click();
	await expectBindingLabels(reset, 'initial');
	await page.keyboard.press('Escape');
	await expect(reset).toBeHidden();
	await expectWorkspaceBindingLabels(page, 'initial');
	await expectShortcutDialog(page, 'initial');
	await exercisePaletteAndNewThread(page, 'initial');
	await exercisePanelToggles(page, 'initial');
});

test('#74 capture names duplicate and reserved owners and Escape cancels capture', async ({
	workspace: {page},
}) => {
	const settings = await openShortcutSettings(page);
	const change = changeShortcut(settings, commands.palette.label);
	const refused: [string, RegExp][] = [
		[`${mod}+n`, /new thread/i],
		['Enter', /send message/i],
		['Shift+Enter', /insert a newline/i],
		['Shift+Escape', /close a menu or dialog/i],
		...Array.from({length: 9}, (_, digit): [string, RegExp] => [
			String(digit + 1),
			/approval/i,
		]),
		['Control+Shift+Tab', /terminal/i],
		['F6', /region/i],
		['Shift+F6', /region/i],
		[`${mod}+F6`, /region/i],
		[`${mod}+Shift+F6`, /region/i],
		[`${mod}+f`, /find/i],
		[`${mod}+p`, /go to file/i],
		[`${mod}+z`, /undo/i],
		[`${mod}+s`, /stash/i],
		['?', /keyboard shortcuts/i],
	];
	await change.click();
	await expect(change).toHaveAttribute('aria-pressed', 'true');
	for (const [keys, owner] of refused) {
		await test.step(`capture ${keys}`, async () => {
			await page.keyboard.press(keys);
			await expect(settings.getByRole('alert')).toContainText(owner);
			await expect(settings).toBeVisible();
		});
	}
	await expectBindingLabels(settings, 'initial');

	await page.keyboard.press('Escape');
	await expect(settings).toBeVisible();
	await expect(change).toBeFocused();
	await expect(change).toHaveAttribute('aria-pressed', 'false');
	await expectBindingLabels(settings, 'initial');

	await change.click();
	await page.keyboard.press('Tab');
	await expect(change).not.toBeFocused();
	await expect(change).toHaveAttribute('aria-pressed', 'false');
	await expect(settings).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(settings).toBeHidden();
});

test('#74 F6 moves in both directions, remembers controls and skips closed panels', async ({
	workspace: {page},
}) => {
	const forward = () => page.keyboard.press('F6');
	const back = () => page.keyboard.press('Shift+F6');
	await newThreadButton(page).focus();
	await message(page).focus();
	await forward();
	await expect(newThreadButton(page)).toBeFocused();
	await back();
	await expect(message(page)).toBeFocused();
	await back();
	await expect(transcript(page)).toBeFocused();
	await back();
	await expect(newThreadButton(page)).toBeFocused();

	await pressMod(page, commands.browser.initial);
	await expect(address(page)).toBeVisible();
	await message(page).focus();
	await forward();
	await expect(
		page.getByRole('tab', {name: 'browser', exact: true}),
	).toBeFocused();
	await address(page).focus();
	await back();
	await expect(message(page)).toBeFocused();
	await forward();
	await expect(address(page)).toBeFocused();

	await terminalButton(page).click();
	await terminal(page).getByRole('button', {name: 'start terminal'}).click();
	await expect(
		terminal(page).getByRole('button', {name: 'stop', exact: true}),
	).toBeEnabled();
	await message(page).focus();

	for (const target of [
		address(page),
		terminalInput(page),
		newThreadButton(page),
		transcript(page),
		message(page),
	]) {
		await forward();
		await expect(target).toBeFocused();
	}
	for (const target of [
		transcript(page),
		newThreadButton(page),
		terminalInput(page),
		address(page),
		message(page),
	]) {
		await back();
		await expect(target).toBeFocused();
	}

	await workbenchToggle(page).click();
	await message(page).focus();
	await forward();
	await expect(terminalInput(page)).toBeFocused();
	await terminalButton(page).click();
	await message(page).focus();
	await forward();
	await expect(newThreadButton(page)).toBeFocused();
	await back();
	await expect(message(page)).toBeFocused();
});

test('#74 palette and settings retain focus during region navigation', async ({
	workspace: {page},
}) => {
	await pressMod(page, commands.browser.initial);
	await address(page).focus();
	await message(page).focus();
	await pressMod(page, commands.palette.initial);
	const search = palette(page).getByRole('combobox');
	await expect(search).toBeFocused();
	for (const keys of ['F6', 'Shift+F6', `${mod}+F6`]) {
		await page.keyboard.press(keys);
		await expect(search).toBeFocused();
	}
	for (const keys of ['Tab', 'Shift+Tab']) {
		await page.keyboard.press(keys);
		await expect
			.poll(() =>
				palette(page).evaluate(dialog =>
					dialog.contains(document.activeElement),
				),
			)
			.toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(palette(page)).toBeHidden();
	await expect(message(page)).toBeFocused();
	await page.keyboard.press('F6');
	await expect(address(page)).toBeFocused();

	const settingsButton = page.getByRole('button', {
		name: 'settings',
		exact: true,
	});
	const settings = await openShortcutSettings(page);
	const tab = settings.getByRole('tab', {name: 'shortcuts', exact: true});
	await tab.focus();
	await page.keyboard.press('F6');
	await page.keyboard.press('Shift+F6');
	await expect(tab).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(settings).toBeHidden();
	await expect(settingsButton).toBeFocused();
});

test('#74 a rebound Mod+Shift+F works while the Find input has focus', async ({
	workspace: {page},
}) => {
	const settings = await openShortcutSettings(page);
	await changeShortcut(settings, commands.palette.label).press('Enter');
	await pressMod(page, 'Shift+F');
	await expect(paletteButton(page)).toHaveAttribute(
		'aria-keyshortcuts',
		`${mod}+Shift+F`,
	);
	await page.keyboard.press('Escape');
	await message(page).focus();
	await pressMod(page, 'f');
	const find = page.getByRole('searchbox', {name: 'find in conversation'});
	await expect(find).toBeFocused();
	await find.fill('query');
	await pressMod(page, 'f');
	await expect
		.poll(() =>
			find.evaluate(input => (input as HTMLInputElement).selectionStart),
		)
		.toBe(0);
	await pressMod(page, 'Shift+F');
	await expect(palette(page).getByRole('combobox')).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(find).toBeFocused();
	await expect(find).toHaveValue('query');
});

test('#74 repeated Ctrl+D toggles Files once and never reaches the PTY', async ({
	workspace: {page},
}) => {
	test.skip(
		process.platform === 'win32',
		'The raw PTY fixture uses a POSIX shell',
	);
	const settings = await openShortcutSettings(page);
	await changeShortcut(settings, commands.files.label).press('Enter');
	await page.keyboard.press('Control+d');
	await expect(
		shortcutRow(settings, commands.files.label).locator('kbd'),
	).toHaveText(mac ? '⌃D' : 'Ctrl+D');
	await page.keyboard.press('Escape');
	await terminalButton(page).click();
	await terminal(page).getByRole('button', {name: 'start terminal'}).click();
	const input = terminalInput(page);
	await expect(
		terminal(page).getByRole('button', {name: 'stop', exact: true}),
	).toBeEnabled();
	await input.focus();
	await expect(input).toBeFocused();
	const view = page.locator('.terminal-view');
	await expect(view).toContainText(/[$%#]/);
	await page.keyboard.insertText(
		`${JSON.stringify(process.execPath)} -e 'process.stdin.setRawMode(true); console.log("repeat_" + "ready"); process.stdin.on("data", chunk => { for (const byte of chunk) { if (byte === 4) console.log("repeat_" + "eof"); if (byte === 113) console.log("repeat_" + "seen"); } });'`,
	);
	await page.keyboard.press('Enter');
	await expect(view).toContainText('repeat_ready');

	const files = page.getByRole('tabpanel', {name: 'files', exact: true});
	await expect(files).toBeHidden();
	await page.keyboard.down('Control');
	await page.keyboard.down('d');
	await expect(files).toBeVisible();
	await expect(input).toBeFocused();
	await page.keyboard.down('d');
	await page.keyboard.down('d');
	await page.keyboard.up('d');
	await page.keyboard.up('Control');
	await page.keyboard.press('q');
	await expect(view).toContainText('repeat_seen');
	await expect(files).toBeVisible();
	await expect(view).not.toContainText('repeat_eof');
});

test('#74 the file picker preview is restored on return to the workbench', async ({
	workspace: {page},
}) => {
	await pressMod(page, commands.files.initial);
	const filesTab = page.getByRole('tab', {name: 'files', exact: true});
	await message(page).focus();
	await page.keyboard.press('F6');
	await expect(filesTab).toBeFocused();

	await pressMod(page, 'p');
	const picker = page.getByRole('combobox', {
		name: 'find a file in this project',
	});
	await expect(picker).toBeFocused();
	await picker.fill('notes.txt');
	await expect(page.getByRole('option', {name: /notes\.txt/})).toBeVisible();
	await page.keyboard.press('Enter');
	const preview = page.getByRole('region', {name: 'preview of notes.txt'});
	await expect(preview).toBeFocused();
	await page.keyboard.press('Shift+F6');
	await expect(message(page)).toBeFocused();
	await page.keyboard.press('F6');
	await expect(preview).toBeFocused();
});

test('#74 fixed chords still belong to find, files, the composer, approvals, Undo and the terminal', async ({
	workspace: {page},
}) => {
	const composer = message(page);
	await composer.focus();
	const find = page.getByRole('searchbox', {name: 'find in conversation'});
	await pressMod(page, 'f');
	await expect(find).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(find).toBeHidden();
	await expect(composer).toBeFocused();

	const files = page.getByRole('combobox', {
		name: 'find a file in this project',
	});
	await pressMod(page, 'p');
	await expect(files).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(files).toBeHidden();
	await expect(composer).toBeFocused();

	await composer.fill('Keyboard fixture');
	await pressMod(page, 's');
	await expect(composer).toHaveValue('');
	await pressMod(page, 's');
	await expect(composer).toHaveValue('Keyboard fixture');
	await pressMod(page, 'a');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('Shift+Enter');
	await page.keyboard.insertText('second line');
	await expect(composer).toHaveValue('Keyboard fixture\nsecond line');
	const approval = page.getByRole('alertdialog', {name: 'approval required'});
	await expect(approval).toHaveCount(0);
	await page.keyboard.press('Enter');
	await expect(approval).toBeFocused();
	await page.keyboard.press('9');
	await expect(approval).toBeFocused();
	await page.keyboard.press('2');
	await expect(approval).toHaveCount(0);
	await expect(turnEnded(page)).toBeVisible();
	await expect(composer).toBeFocused();

	const selected = page.locator('.thread-row[data-selected="true"]');
	const id = await selected.getAttribute('data-thread-id');
	expect(id).toBeTruthy();
	await page.getByRole('button', {name: 'thread actions', exact: true}).click();
	await page
		.getByRole('dialog', {name: 'thread actions', exact: true})
		.getByRole('button', {name: 'archive thread…', exact: true})
		.click();
	await page
		.getByRole('dialog', {name: 'archive thread', exact: true})
		.getByRole('button', {name: 'archive thread', exact: true})
		.click();
	const undo = page.getByRole('button', {name: /^undo: thread archived/});
	await expect(undo).toBeVisible();
	await pressMod(page, 'z');
	await expect(undo).toHaveCount(0);
	await expect(selected).toHaveAttribute('data-thread-id', id ?? '');

	await newThreadButton(page).focus();
	await terminalButton(page).click();
	await terminal(page).getByRole('button', {name: 'start terminal'}).click();
	await expect(
		terminal(page).getByRole('button', {name: 'stop', exact: true}),
	).toBeEnabled();
	await terminalInput(page).focus();
	await pressMod(page, 'p');
	await expect(terminalInput(page)).toBeFocused();
	await expect(files).toBeHidden();

	await pressMod(page, 'f');
	const terminalFind = terminal(page).getByRole('searchbox');
	await expect(terminalFind).toBeFocused();
	await expect(find).toBeHidden();
	await page.keyboard.press('F6');
	await expect(newThreadButton(page)).toBeFocused();
	await page.keyboard.press('Shift+F6');
	await expect(terminalInput(page)).toBeFocused();
	await pressMod(page, 'f');
	await expect(terminalFind).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(terminalFind).toBeHidden();
	await expect(terminalInput(page)).toBeFocused();
	await page.keyboard.press('Control+Shift+Tab');
	await expect(
		page.getByRole('button', {name: 'focus your terminal'}),
	).toBeFocused();
});

test.describe('native browser keyboard', () => {
	test.skip(
		process.env.NANOCODER_E2E_VISIBLE !== '1',
		'Native WebContents focus requires a visible window',
	);
	test('#74 native browser focus keeps plain F6 and leaves on the explicit modifier chord', async ({
		workspace: {app, page},
	}) => {
		const server = createServer((_request, response) => {
			response.writeHead(200, {'Content-Type': 'text/html'});
			response.end(`<!doctype html><title>native keyboard fixture</title>
			<label>Native input <input></label>
			<script>
				document.addEventListener('keydown', event => {
					if (event.key !== 'F6') return;
					event.preventDefault();
					document.title += ':' + [
						event.ctrlKey && 'Ctrl', event.metaKey && 'Meta',
						event.shiftKey && 'Shift', event.key
					].filter(Boolean).join('+');
				});
			</script>`);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		try {
			const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
			await pressMod(page, commands.browser.initial);
			await address(page).fill(url);
			await address(page).press('Enter');
			const readView = () =>
				app.evaluate(({BrowserWindow, WebContentsView, webContents}, url) => {
					const view =
						BrowserWindow.getAllWindows()[0].contentView.children.find(
							child =>
								child instanceof WebContentsView &&
								child.webContents.getURL() === url,
						);
					if (!(view instanceof WebContentsView)) return null;
					return {
						title: view.webContents.getTitle(),
						visible: view.getVisible(),
						focused: webContents.getFocusedWebContents() === view.webContents,
					};
				}, url);
			await expect
				.poll(readView)
				.toMatchObject({title: 'native keyboard fixture', visible: true});
			const focusView = async () => {
				await app.evaluate(async ({webContents}, url) => {
					const view = webContents
						.getAllWebContents()
						.find(c => c.getURL() === url);
					if (!view) throw new Error('Missing browser fixture');
					view.focus();
					await view.executeJavaScript(
						'document.querySelector("input").focus()',
					);
				}, url);
				await expect.poll(readView).toMatchObject({focused: true});
			};
			const sendKey = (
				keyCode: 'F6' | 'F',
				modifiers: ('meta' | 'control' | 'shift')[] = [],
			) =>
				app.evaluate(
					({webContents}, {url, keyCode, modifiers}) => {
						const view = webContents.getFocusedWebContents();
						if (!view || view.getURL() !== url)
							throw new Error('Browser fixture lost native focus');
						for (const type of ['keyDown', 'keyUp'] as const)
							view.sendInputEvent({type, keyCode, modifiers});
					},
					{url, keyCode, modifiers},
				);

			await newThreadButton(page).focus();
			await message(page).focus();
			await focusView();
			await sendKey('F6');
			await sendKey('F6', ['shift']);
			const pageTitle = 'native keyboard fixture:F6:Shift+F6';
			await expect
				.poll(readView)
				.toMatchObject({title: pageTitle, focused: true});

			const modifier = mac ? 'meta' : 'control';
			await sendKey('F', [modifier]);
			const find = page.getByRole('searchbox', {name: 'find in page'});
			await expect(find).toBeFocused();
			await find.press('Escape');
			await expect(find).toBeHidden();
			await expect.poll(readView).toMatchObject({focused: true});

			await sendKey('F6', [modifier]);
			await expect(newThreadButton(page)).toBeFocused();
			await expect
				.poll(readView)
				.toMatchObject({title: pageTitle, focused: false});

			await focusView();
			await sendKey('F6', [modifier, 'shift']);
			await expect(message(page)).toBeFocused();
			await expect
				.poll(readView)
				.toMatchObject({title: pageTitle, focused: false});
		} finally {
			server.closeAllConnections();
			await new Promise<void>(resolve => server.close(() => resolve()));
		}
	});
});
