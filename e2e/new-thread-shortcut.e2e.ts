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
import {expect, test} from '@playwright/test';
import type {DesktopApi} from '@/shared/desktop-api';
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';

import {turnEnded} from './qa/turn-state';

const newThreadKey = process.platform === 'darwin' ? 'Meta+n' : 'Control+n';

test('the new thread shortcut refuses without a project and focuses the inline draft with one', async () => {
	const root = path.resolve(import.meta.dirname, '..');
	const work = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-new-thread-shortcut-')),
	);
	const project = path.join(work, 'project');
	const cli = path.join(work, 'nanocoder/dist/cli.js');
	mkdirSync(project);
	writeFileSync(path.join(project, '.fake-nanocoder'), 'files');
	mkdirSync(path.dirname(cli), {recursive: true});
	copyFileSync(
		path.join(root, 'source/main/nanocoder/fixtures/fake-nanocoder.mjs'),
		cli,
	);
	writeFileSync(
		path.join(work, 'nanocoder/package.json'),
		JSON.stringify({
			name: '@nanocollective/nanocoder',
			version: '9.9.9',
			type: 'module',
			bin: {nanocoder: 'dist/cli.js'},
		}),
	);
	const app = await electron.launch({
		cwd: root,
		args: [root, `--user-data-dir=${path.join(work, 'profile')}`],
		env: qaEnvironment(process.env, {cliPath: cli, nodePath: process.execPath}),
	});
	try {
		const page = await app.firstWindow();
		await expect(
			page.getByRole('button', {name: 'open a project folder', exact: true}),
		).toBeVisible();
		await page.keyboard.press(newThreadKey);
		await expect(page.locator('.overlay-toast')).toContainText(
			'select a project first',
		);
		const dialog = page.getByRole('dialog', {name: 'new thread', exact: true});
		await expect(dialog).toHaveCount(0);

		await app.evaluate(({dialog}, folder) => {
			dialog.showOpenDialog = (async () => ({
				canceled: false,
				filePaths: [folder],
			})) as typeof dialog.showOpenDialog;
		}, project);
		await page
			.getByRole('button', {name: 'open a project folder', exact: true})
			.click();
		await expect(
			page.getByRole('textbox', {name: 'message', exact: true}),
		).toBeEnabled();

		const rowIds = () =>
			page
				.locator('.thread-row[data-thread-id]')
				.evaluateAll(rows =>
					rows.map(row => row.getAttribute('data-thread-id') ?? ''),
				);
		const activeThread = () =>
			page.evaluate(async () => {
				const ui = await (
					window as unknown as {desktop: DesktopApi}
				).desktop.getUiState({});
				return ui.ok ? ui.value.activeThreadId : null;
			});
		const message = page.getByRole('textbox', {name: 'message', exact: true});
		const newThreadButton = page.getByRole('button', {
			name: 'new thread',
			exact: true,
		});

		await expect.poll(activeThread).not.toBeNull();
		const original = await activeThread();
		expect(await rowIds()).toEqual([]);
		await message.click();
		await message.pressSequentially('typed');
		await expect(message).toHaveValue('typed');
		expect(await rowIds()).toEqual([]);
		await message.fill('');
		await expect.poll(rowIds).toEqual([]);
		await expect(newThreadButton).toBeEnabled();
		await page.keyboard.press(newThreadKey);
		await expect(message).toBeFocused();
		await expect(dialog).toHaveCount(0);
		expect(await activeThread()).toBe(original);
		expect(await rowIds()).toEqual([]);

		await message.fill('original draft');
		await page.keyboard.press(newThreadKey);
		await expect.poll(activeThread).not.toBe(original);
		await expect(message).toBeFocused();
		await expect(message).toHaveValue('');
		await expect.poll(rowIds).toEqual([]);
		await page.reload();
		await message.fill('after reload');
		await expect(message).toHaveValue('after reload');
		await expect(
			page.getByRole('button', {name: 'send', exact: true}),
		).toBeEnabled();
		await expect.poll(rowIds).toEqual([]);
		await message.press('Enter');
		await expect(turnEnded(page)).toBeAttached();
		await expect(page.locator('.thread-open')).toHaveCount(1);
		await page.locator('.thread-open').first().click({button: 'right'});
		await expect(
			page.getByRole('button', {name: 'remove from desktop…'}),
		).toBeEnabled();
	} finally {
		await test.step('close the hidden app', () => app.close(), {
			timeout: 5_000,
		});
		rmSync(work, {recursive: true, force: true});
	}
});
