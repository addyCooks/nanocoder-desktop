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
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';

const newThreadKey = process.platform === 'darwin' ? 'Meta+n' : 'Control+n';

test('the new thread shortcut refuses without a project and focuses the inline draft with one', async () => {
	const root = path.resolve(import.meta.dirname, '..');
	const work = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-new-thread-shortcut-')),
	);
	const project = path.join(work, 'project');
	const cli = path.join(work, 'nanocoder/dist/cli.js');
	mkdirSync(project);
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
		const addedRow = async (before: string[]) => {
			await expect.poll(rowIds).toHaveLength(before.length + 1);
			const added = (await rowIds()).filter(id => !before.includes(id));
			expect(added).toHaveLength(1);
			return added[0] ?? '';
		};
		const selectedRow = (id: string) =>
			page.locator(`.thread-row[data-thread-id="${id}"]`);
		const message = page.getByRole('textbox', {name: 'message', exact: true});
		const newThreadButton = page.getByRole('button', {
			name: 'new thread',
			exact: true,
		});
		const draft = 'draft for the second new thread';

		await expect.poll(rowIds).toHaveLength(1);
		await expect(newThreadButton).toBeEnabled();
		const beforeFirst = await rowIds();
		await page.keyboard.press(newThreadKey);
		await expect(message).toBeFocused();
		await expect(dialog).toHaveCount(0);
		expect(await rowIds()).toEqual(beforeFirst);
		await message.fill('original draft');
		await page.keyboard.press(newThreadKey);
		const first = await addedRow(beforeFirst);
		await expect(selectedRow(first)).toHaveAttribute('data-selected', 'true');
		await expect(
			page.locator('.thread-row[data-selected="true"] .thread-title'),
		).toHaveText('new thread');

		await expect(newThreadButton).toBeEnabled();
		await message.fill('first draft');
		const beforeSecond = await rowIds();
		await page.keyboard.press(newThreadKey);
		const second = await addedRow(beforeSecond);
		await expect(selectedRow(second)).toHaveAttribute('data-selected', 'true');
		await expect(message).toBeFocused();
		await message.fill(draft);
		await page
			.locator(`.thread-row[data-thread-id="${first}"] .thread-open`)
			.click();
		await expect(selectedRow(first)).toHaveAttribute('data-selected', 'true');
		await expect(message).toHaveValue('first draft');
		await page
			.locator(`.thread-row[data-thread-id="${second}"] .thread-open`)
			.click();
		await expect(selectedRow(second)).toHaveAttribute('data-selected', 'true');
		await expect(message).toHaveValue(draft);
	} finally {
		await test.step('close the hidden app', () => app.close(), {
			timeout: 5_000,
		});
		rmSync(work, {recursive: true, force: true});
	}
});
