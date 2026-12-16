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
import {choose, expectValue} from './qa/dropdown';
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {createDraftThread} from './qa/new-thread';

let work: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
	work = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-model-scope-')),
	);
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
	writeFileSync(path.join(root, '.fake-nanocoder'), 'per-session-model');
	copyFileSync(
		'source/main/nanocoder/fixtures/fake-control-nanocoder.mjs',
		cli,
	);
	app = await electron.launch({
		args: ['.', `--user-data-dir=${path.join(work, 'profile')}`],
		env: qaEnvironment(process.env, {cliPath: cli, nodePath: process.execPath}),
	});
	page = await app.firstWindow();
	await app.evaluate(({dialog}, root) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [root],
		})) as typeof dialog.showOpenDialog;
	}, root);
	await page.getByRole('button', {name: 'open a project folder'}).click();
	await expect(
		page.getByRole('textbox', {name: 'message', exact: true}),
	).toBeEnabled();
});

test.afterEach(async () => {
	await app?.close();
	if (work) rmSync(work, {recursive: true, force: true});
});

test('with per-session model state the model control follows the thread in view and changes only that thread (ACP-14 CHAT-10)', async () => {
	const input = page.getByRole('textbox', {name: 'message', exact: true});
	const model = page.getByRole('combobox', {
		name: 'model for this thread in project project',
		exact: true,
	});
	const provider = page.getByRole('combobox', {
		name: 'provider for this thread in project project',
		exact: true,
	});
	await input.fill('first thread request');
	await input.press('Enter');
	await expectValue(model, 'old');
	await expect(
		page.getByText('model applies to this thread only.'),
	).toBeVisible();
	await choose(provider, 'b');
	await expectValue(model, 'confirmed');

	await createDraftThread(
		page,
		page.getByRole('button', {name: 'new thread', exact: true}),
	);
	await expect(
		page.getByRole('button', {
			name: 'model and provider for this thread in project project',
		}),
	).toBeEnabled();
	await input.fill('second thread request');
	await input.press('Enter');
	await expectValue(model, 'old');
	await expectValue(provider, 'a');

	await page.locator('.thread-row[data-selected="false"] .thread-open').click();
	await expectValue(model, 'confirmed');
	await expectValue(provider, 'b');

	await page.locator('.thread-row[data-selected="false"] .thread-open').click();
	await expectValue(model, 'old');
	await expectValue(provider, 'a');
});

test('CHAT-10 main and side chats can choose separate models before sending', async () => {
	const main = page.locator('.gate-composer');
	await main.getByRole('button', {name: /model and provider/}).click();
	const model = main.locator('.composer-model [role=combobox]');
	await expectValue(model, 'old');
	await page.getByRole('button', {name: 'Toggle workbench'}).click();
	await page.locator('.launch-actions').getByText('Side chat').click();
	const side = page.locator('.side-chat');
	const input = side.getByRole('textbox');
	await input.fill('side draft');
	await expect(input).toHaveCSS('outline-style', 'none');
	await side.getByRole('button', {name: 'Choose model'}).click();
	const other = side.locator('.composer-model [role=combobox]');
	await expectValue(other, 'old');
	await choose(other, 'confirmed');
	await expectValue(other, 'confirmed');
	await expectValue(model, 'old');
	await expect(input).toHaveValue('side draft');
	await expect(page.locator('.thread-row')).toHaveCount(0);
	await expect(
		side.getByRole('combobox', {name: 'Side chat mode', exact: true}),
	).toBeEnabled();
});

test('CHAT-04 model changes and blank submissions stay out of the rail until the first prompt', async () => {
	const main = page.locator('.gate-composer');
	const input = main.getByRole('textbox', {name: 'message', exact: true});
	const titles = page.locator('.thread-row .thread-title');
	await main.getByRole('button', {name: /model and provider/}).click();
	const model = main.locator('.composer-model [role=combobox]');
	await expectValue(model, 'old');
	await choose(model, 'confirmed');
	await expectValue(model, 'confirmed');
	await input.fill('   ');
	await input.press('Enter');
	await expect(titles).toHaveCount(0);
	await input.fill('First real question');
	await expect(titles).toHaveCount(0);
	await input.press('Enter');
	await expect(titles).toHaveText(['First real question']);
	await expectValue(model, 'confirmed');
});
