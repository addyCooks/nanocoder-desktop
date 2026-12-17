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
		mkdtempSync(path.join(tmpdir(), 'nd-start-models-')),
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
	writeFileSync(path.join(root, '.fake-nanocoder'), 'start-models');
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

test('the first thread starts on the provider and model chosen before its first message (DEC-51)', async () => {
	const input = page.getByRole('textbox', {name: 'message', exact: true});
	const model = page.getByRole('combobox', {
		name: 'model for this thread in project project',
		exact: true,
	});
	const provider = page.getByRole('combobox', {
		name: 'provider for this thread in project project',
		exact: true,
	});

	await expectValue(provider, 'a');
	await expectValue(model, 'old');
	await choose(provider, 'b');
	await expectValue(model, 'b-one');
	await choose(model, 'b-two');
	await expectValue(model, 'b-two');

	await input.fill('first thread request');
	await input.press('Enter');
	await expect(
		page.getByRole('heading', {name: 'first thread request'}),
	).toBeVisible();
	await expectValue(provider, 'b');
	await expectValue(model, 'b-two');
	await expect(
		page.getByText('model applies to this thread only.'),
	).toBeVisible();

	await createDraftThread(
		page,
		page.getByRole('button', {name: 'new thread', exact: true}),
	);
	await expectValue(provider, 'a');
	await expectValue(model, 'old');
	await input.fill('second thread request');
	await input.press('Enter');
	await expect(
		page.getByRole('heading', {name: 'second thread request'}),
	).toBeVisible();
	await expectValue(provider, 'a');
	await expectValue(model, 'old');

	await page.locator('.thread-row[data-selected="false"] .thread-open').click();
	await expectValue(provider, 'b');
	await expectValue(model, 'b-two');
});

test('CHAT-10 add a provider and send the first prompt on its model', async () => {
	await app.evaluate(({dialog}) => {
		dialog.showMessageBox = (async () => ({
			response: 1,
			checkboxChecked: false,
		})) as typeof dialog.showMessageBox;
	});
	const model = page.getByRole('combobox', {
		name: 'model for this thread in project project',
		exact: true,
	});
	const provider = page.getByRole('combobox', {name: /^provider for/});
	await expect(page.getByText('Route by task')).toHaveCount(0);
	await model.click();
	await expect(page.getByRole('option', {name: /^Effort/})).toHaveCount(0);
	await model.press('Escape');
	await provider.click();
	await page.getByRole('option', {name: '+ Add provider'}).click();
	const setup = page.getByRole('dialog', {name: 'Add provider'});
	await setup.getByRole('textbox').fill('qwen:7b');
	await setup.getByRole('button', {name: 'Add provider'}).click();
	await setup.getByRole('button', {name: 'Done'}).click();
	await expectValue(provider, 'Ollama');
	await expectValue(model, 'qwen:7b');
	const input = page.getByRole('textbox', {name: 'message', exact: true});
	await input.fill('test new provider');
	await input.press('Enter');
	await expect(
		page.getByRole('heading', {name: 'test new provider'}),
	).toBeVisible();
	await expectValue(provider, 'Ollama');
});
