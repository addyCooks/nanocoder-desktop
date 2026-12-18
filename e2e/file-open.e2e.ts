import {execFileSync} from 'node:child_process';
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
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
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {visibleTextContrast} from './qa/ui-contrast';
import {openWorkbenchTab, workbenchToggle} from './qa/workbench';

const root = path.resolve(import.meta.dirname, '..');
const shortcut = process.platform === 'darwin' ? 'Meta+p' : 'Control+p';

let work: string;
let project: string;
let app: ElectronApplication;
let page: Page;

const git = (...args: string[]) =>
	execFileSync('git', ['-c', 'core.hooksPath=', ...args], {
		cwd: project,
		encoding: 'utf8',
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'Test',
			GIT_AUTHOR_EMAIL: 'test@example.com',
			GIT_COMMITTER_NAME: 'Test',
			GIT_COMMITTER_EMAIL: 'test@example.com',
		},
	});

const put = (name: string, content: string) => {
	mkdirSync(path.dirname(path.join(project, name)), {recursive: true});
	writeFileSync(path.join(project, name), content);
};

async function start({outsideLink = false} = {}) {
	work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'nd-file-open-')));
	project = path.join(work, 'project');
	const fakeCli = path.join(work, 'nanocoder/dist/cli.js');
	mkdirSync(path.dirname(fakeCli), {recursive: true});
	mkdirSync(project);
	writeFileSync(
		path.join(work, 'nanocoder/package.json'),
		JSON.stringify({
			name: '@nanocollective/nanocoder',
			version: '9.9.9',
			type: 'module',
			bin: {nanocoder: 'dist/cli.js'},
		}),
	);
	copyFileSync(
		path.join(root, 'source/main/nanocoder/fixtures/fake-nanocoder.mjs'),
		fakeCli,
	);
	put('.fake-nanocoder', 'files');
	put('README.md', '# demo\n');
	put('src/a.ts', 'export const a = 1;\n');
	put(
		'src/long.ts',
		Array.from(
			{length: 80},
			(_, i) => `export const line${i + 1} = ${i + 1};`,
		).join('\n'),
	);
	put('docs/plan.md', '# plan\n\nstep 1\nstep 2\nstep 3\n');
	if (outsideLink) {
		const outside = path.join(work, 'outside');
		mkdirSync(outside);
		writeFileSync(path.join(outside, 'outside-only.ts'), 'export {};\n');
		symlinkSync(
			outside,
			path.join(project, 'outside-link'),
			process.platform === 'win32' ? 'junction' : 'dir',
		);
	}

	git('-c', 'init.defaultBranch=main', 'init', '-q');
	git('config', 'core.autocrlf', 'false');
	mkdirSync(path.join(project, '.git/info'), {recursive: true});
	writeFileSync(
		path.join(project, '.git/info/exclude'),
		'.fake-nanocoder\noutside-link\n',
	);
	git('add', '-A');
	git('commit', '-q', '-m', 'initial');

	app = await electron.launch({
		cwd: root,
		args: [root, `--user-data-dir=${path.join(work, 'profile')}`],
		env: qaEnvironment(process.env, {
			cliPath: fakeCli,
			nodePath: process.execPath,
		}),
	});
	page = await app.firstWindow();
	await page.setViewportSize({width: 1240, height: 900});
	await app.evaluate(({dialog}, folder) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [folder],
		})) as typeof dialog.showOpenDialog;
		dialog.showMessageBox = (async () => ({
			response: 0,
			checkboxChecked: false,
		})) as typeof dialog.showMessageBox;
	}, project);
	await page
		.getByRole('button', {name: 'open a project folder', exact: true})
		.click();
	await expect(
		page.getByRole('textbox', {name: 'message', exact: true}),
	).toBeEnabled();
}

test.afterEach(async () => {
	await app?.close();
	if (work) rmSync(work, {recursive: true, force: true});
});

const fileSearch = () =>
	page.getByRole('combobox', {
		name: 'find a file in this project',
		exact: true,
	});

async function sendMessage(text: string) {
	const showChat = page.getByRole('button', {
		name: 'exit full screen',
		exact: true,
	});
	if (await showChat.isVisible()) await showChat.click();
	const box = page.getByRole('textbox', {name: 'message'});
	await box.fill(text);
	await box.press('Enter');
	await expect(page.getByRole('textbox', {name: 'message'})).toBeEnabled();
}

test('FILE-03 transcript tool locations open preview at line or review diff, and outside paths stay plain', async () => {
	await start();

	// Unchanged file tool location opens File preview scrolled/highlighted at line 45.
	await sendMessage('read src/long.ts:45');
	await expect(
		page
			.getByRole('list', {name: 'conversation'})
			.getByText('files fixture done'),
	).toBeVisible();
	await page
		.locator('details summary', {hasText: 'read_file: src/long.ts'})
		.click();

	const openLong = page.getByRole('button', {
		name: 'open src/long.ts at line 45',
	});
	await expect(openLong).toBeVisible();
	// Refused outside path remains plain text, never a button.
	await expect(page.getByText('/outside/nope.txt:1')).toBeVisible();
	await expect(
		page.getByRole('button', {name: /outside\/nope\.txt/i}),
	).toHaveCount(0);

	await openLong.click();
	const preview = page.locator('.file-preview');
	await expect(preview).toBeVisible();
	await page
		.getByLabel('file details for long.ts', {exact: true})
		.press('Enter');
	await expect(page.locator('.file-preview-path')).toHaveText('src/long.ts');
	await expect(page.locator('.file-preview-meta')).toContainText('line 45');
	await expect(preview.locator('.cm-scroller')).toHaveCSS(
		'scrollbar-width',
		'thin',
	);
	await expect(preview.locator('.cm-target-line')).toContainText('line45');

	// Plan file URI inside the project opens preview at its line; external URI stays plain.
	await sendMessage('plan docs/plan.md:4');
	const openPlan = page.getByRole('button', {
		name: 'open docs/plan.md at line 4',
	});
	await expect(openPlan).toBeVisible();
	await expect(
		page.getByText('plan file not opened: https://example.com/plan.md'),
	).toBeVisible();
	await openPlan.click();
	await page.getByLabel('file details for plan.md', {exact: true}).click();
	await expect(page.locator('.file-preview-path')).toHaveText('docs/plan.md');
	await expect(page.locator('.file-preview-meta')).toContainText('line 4');

	// Changed file tool location opens Review diff instead of plain preview.
	await sendMessage('edit src/a.ts');
	await page
		.locator('details summary', {hasText: 'edit_file: src/a.ts'})
		.click();
	const openEdit = page.getByRole('button', {name: 'open src/a.ts'});
	await expect(openEdit).toBeVisible();
	await openEdit.click();
	await expect(
		page.getByRole('tab', {name: /review/i, selected: true}),
	).toBeVisible();
	await expect(page.locator('.review-diff')).toContainText('agent edit');

	// A line outside the displayed diff shows a fallback notice rather than jumping silently.
	const readASummaries = page.locator('details summary', {
		hasText: 'read_file: src/a.ts',
	});
	await sendMessage('read src/a.ts:99');
	await expect(readASummaries).toHaveCount(1);
	await readASummaries.last().click();
	await page.getByRole('button', {name: 'open src/a.ts at line 99'}).click();
	await expect(
		page.getByRole('tab', {name: /review/i, selected: true}),
	).toBeVisible();
	await expect(page.locator('.review-diff')).toContainText(
		'line 99 is outside the displayed diff.',
	);

	// A new-side line inside the diff focuses its row and clears the fallback notice.
	await sendMessage('read src/a.ts:2');
	await expect(readASummaries).toHaveCount(2);
	await readASummaries.last().click();
	await page.getByRole('button', {name: 'open src/a.ts at line 2'}).click();
	await expect(
		page.locator('.review-diff').getByText('outside the displayed diff'),
	).toHaveCount(0);
	await expect(
		page.locator('.diff-row[tabindex="0"]', {hasText: 'agent edit'}),
	).toBeVisible();

	// Growing the already-open diff (with an active Find match at line 1 and a wide
	// line that triggers a horizontal scrollbar) still scrolls line 202 into view.
	await page
		.locator('.review-diff')
		.getByRole('button', {name: 'find'})
		.click();
	await page
		.locator('.review-diff .find-bar input[type="search"]')
		.fill('export const a');
	await expect(
		page.locator('.review-diff .find-bar [role="status"]'),
	).toContainText('1 of 1');
	put(
		'src/a.ts',
		[
			'export const a = 1;',
			`export const wide = '${'w'.repeat(240)}';`,
			...Array.from(
				{length: 204},
				(_, i) => `export const extra${i + 3} = ${i + 3};`,
			),
		].join('\n') + '\n',
	);
	await sendMessage('read src/a.ts:202');
	await expect(readASummaries).toHaveCount(3);
	await readASummaries.last().click();
	await page.getByRole('button', {name: 'open src/a.ts at line 202'}).click();
	const targetA = page.locator('.diff-row[tabindex="0"]', {
		hasText: 'extra202',
	});
	await expect(targetA).toBeVisible();
	await expect(page.locator('.diff-lines')).toHaveCSS(
		'scrollbar-width',
		'thin',
	);
	await expect(async () => {
		const inView = await page.evaluate(() => {
			const scroller = document.querySelector<HTMLElement>('.diff-lines');
			const row = document.querySelector<HTMLElement>(
				'.diff-row[tabindex="0"]',
			);
			if (!scroller || !row || scroller.scrollTop <= 0) return false;
			const s = scroller.getBoundingClientRect();
			const contentTop = s.top + scroller.clientTop;
			const contentBottom = contentTop + scroller.clientHeight;
			const r = row.getBoundingClientRect();
			return (
				row.textContent?.includes('extra202') === true &&
				scroller.scrollWidth > scroller.clientWidth &&
				r.top >= contentTop - 1 &&
				r.bottom <= contentBottom + 1
			);
		});
		expect(inView).toBe(true);
	}).toPass({timeout: 5_000});

	// First-opening a different long changed file at line 202 preserves its tab stop and scrolls into view.
	put(
		'src/big.ts',
		Array.from(
			{length: 210},
			(_, i) => `export const big${i + 1} = ${i + 1};`,
		).join('\n') + '\n',
	);
	await sendMessage('read src/big.ts:202');
	const readBig = page.locator('details summary', {
		hasText: 'read_file: src/big.ts',
	});
	await expect(readBig).toHaveCount(1);
	await readBig.click();
	await page.getByRole('button', {name: 'open src/big.ts at line 202'}).click();
	const targetBig = page.locator('.diff-row[tabindex="0"]', {
		hasText: 'big202',
	});
	await expect(targetBig).toBeVisible();
	await expect(async () => {
		const inView = await page.evaluate(() => {
			const scroller = document.querySelector<HTMLElement>('.diff-lines');
			const row = document.querySelector<HTMLElement>(
				'.diff-row[tabindex="0"]',
			);
			if (!scroller || !row || scroller.scrollTop <= 0) return false;
			const s = scroller.getBoundingClientRect();
			const contentTop = s.top + scroller.clientTop;
			const contentBottom = contentTop + scroller.clientHeight;
			const r = row.getBoundingClientRect();
			return (
				row.textContent?.includes('big202') === true &&
				r.top >= contentTop - 1 &&
				r.bottom <= contentBottom + 1
			);
		});
		expect(inView).toBe(true);
	}).toPass({timeout: 5_000});
});

test('FILE-01 TERM-01 Cmd/Ctrl+P file picker opens previews, restores focus on Escape, skips .git and ignores terminal input', async () => {
	await start({outsideLink: true});

	const composer = page.getByRole('textbox', {name: 'message'});
	await composer.focus();
	await page.keyboard.press(shortcut);

	const dialog = page.locator('#workbench-panel-files');
	await expect(dialog).toBeVisible();
	const search = dialog.getByRole('combobox', {
		name: 'find a file in this project',
	});
	await expect(search).toBeFocused();

	// Escape closes picker and restores focus to the composer.
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(composer).toBeFocused();

	// Open again, verify .git and outside symlinks never appear, and Enter opens preview.
	await page.keyboard.press(shortcut);
	await expect(dialog).toBeVisible();
	await search.fill('HEAD');
	await expect(
		dialog.getByText('no matching files in this project.'),
	).toBeVisible();
	await search.fill('outside-only');
	await expect(
		dialog.getByText('no matching files in this project.'),
	).toBeVisible();

	await search.fill('long.ts');
	await expect(dialog.getByRole('option', {name: /long\.ts/i})).toBeVisible();
	await search.press('Enter');
	await expect(page.locator('.file-preview')).toBeFocused();
	await expect(page.locator('.file-preview-path')).toHaveText('src/long.ts');

	// While terminal owns input, Cmd/Ctrl+P must not open the file picker.
	await openWorkbenchTab(page, 'terminal');
	const terminalArea = page.locator('.terminal-panel textarea').first();
	await expect(terminalArea).toBeAttached();
	await terminalArea.focus();
	await page.keyboard.press(shortcut);
	await expect(terminalArea).toBeFocused();
});

test('the workbench reopens the last tab, returns focus on close and opens Files directly by shortcut', async () => {
	await start();
	const toggle = workbenchToggle(page);
	const files = page.getByRole('tab', {name: 'files', exact: true});
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await toggle.click();
	await expect(page.getByRole('tab', {name: 'New tab'})).toHaveAttribute(
		'aria-selected',
		'true',
	);
	await openWorkbenchTab(page, 'files');
	await expect(files).toHaveAttribute('aria-selected', 'true');

	for (const name of ['review', 'browser'] as const) {
		const tab = page.getByRole('tab', {name, exact: true});
		await openWorkbenchTab(page, name);
		await page.getByRole('button', {name: 'close panel'}).click();
		await expect(tab).toBeHidden();
		await expect(toggle).toBeFocused();
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await toggle.press('Enter');
		await expect(tab).toHaveAttribute('aria-selected', 'true');
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	}

	await toggle.click();
	await expect(toggle).toBeFocused();
	await page.keyboard.press(shortcut);
	await expect(files).toHaveAttribute('aria-selected', 'true');
	const search = fileSearch();
	await expect(search).toBeFocused();
	await search.press('Escape');
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await expect(toggle).toBeFocused();
});

test('quick open returns to Browser and Review controls and forgets an abandoned search', async () => {
	await start();
	await openWorkbenchTab(page, 'browser');
	const address = page.locator('.browser-toolbar .browser-address');
	const search = fileSearch();
	await address.focus();
	await page.keyboard.press(shortcut);
	await expect(search).toBeFocused();
	await search.press('Escape');
	await expect(address).toBeFocused();

	await openWorkbenchTab(page, 'review');
	const refresh = page
		.getByRole('group', {name: 'filter changes'})
		.getByRole('button', {name: 'refresh'});
	await refresh.focus();
	await page.keyboard.press(shortcut);
	await expect(search).toBeFocused();
	await search.press('Escape');
	await expect(refresh).toBeFocused();

	await page.keyboard.press(shortcut);
	await expect(search).toBeFocused();
	const filesTab = page.getByRole('tab', {name: 'files'});
	await filesTab.focus();
	await search.focus();
	await search.press('Escape');
	await expect(filesTab).toBeFocused();
});

test('quick-open restores the focused file-tree row after displaying results', async () => {
	await start();
	await openWorkbenchTab(page, 'files');
	const row = page.getByRole('treeitem', {name: /src/}).first();
	await row.focus();
	await page.keyboard.press(shortcut);
	const search = fileSearch();
	await search.fill('a.ts');
	await expect(
		page.getByRole('listbox', {name: 'matching project files'}),
	).toBeVisible();
	await search.press('Escape');
	await expect(row).toBeFocused();
});

test('FILE-01 SEC-04 Cmd/Ctrl+P limits results without a reminder', async () => {
	await start();
	for (let i = 0; i < 205; i++)
		put(
			`many/file-${String(i).padStart(3, '0')}.ts`,
			`export const n = ${i};\n`,
		);

	await page.getByRole('textbox', {name: 'message'}).focus();
	await page.keyboard.press(shortcut);
	const dialog = page.locator('#workbench-panel-files');
	await expect(dialog).toBeVisible();
	await dialog
		.getByRole('combobox', {name: 'find a file in this project'})
		.fill('many/file-');
	await expect(dialog.getByRole('option')).toHaveCount(200);
	await expect(dialog.locator('.file-picker-notice')).toHaveCount(0);
});

test('UI-10 inline search keeps the explorer beside a long nested preview', async () => {
	await start();
	const name =
		'reconciliation-summary-for-cross-region-batch-processing-with-audit-metadata.ts';
	const path = `src/international-reconciliation-services/${name}`;
	put(path, 'export const reconciled = true;\n');
	await page.setViewportSize({width: 1240, height: 400});
	await page.keyboard.press(shortcut);
	const search = fileSearch();
	await page.getByRole('separator', {name: 'resize side panel'}).press('Home');
	await expect(page.locator('.shell-workbench')).toHaveCSS('width', '440px');
	await search.fill('reconciliation-summary');
	const result = page.getByRole('option', {name: path, exact: true});
	await expect(result).toHaveAttribute('title', path);
	const filename = result.locator('.file-picker-name');
	await expect(filename).toHaveText(name);
	expect(
		await filename.evaluate(node => {
			const text = node.ownerDocument.createRange();
			text.selectNodeContents(node);
			const box = node.getBoundingClientRect();
			const lines = [...text.getClientRects()];
			return (
				lines.length > 1 &&
				lines.every(
					line => line.left >= box.left - 1 && line.right <= box.right + 1,
				)
			);
		}),
	).toBe(true);
	await search.press('Enter');
	const preview = page.getByRole('region', {name: `preview of ${name}`});
	await expect(preview).toBeFocused();
	await page.setViewportSize({width: 1240, height: 800});
	await expect
		.poll(() =>
			preview.evaluate(node => {
				const editor = node.querySelector('.code-view');
				return (
					editor &&
					Math.abs(
						node.getBoundingClientRect().bottom -
							editor.getBoundingClientRect().bottom,
					)
				);
			}),
		)
		.toBeLessThanOrEqual(1);
	// The open file fills the window, so a short window is what makes its details scroll.
	await page.setViewportSize({width: 900, height: 240});
	const details = page.getByLabel(`file details for ${name}`, {exact: true});
	await details.press('Enter');
	await expect(page.locator('.file-preview-path')).toHaveText(path);
	await expect(page.locator('.file-preview-meta')).toContainText(
		'32 B · UTF-8',
	);
	const metadata = page.getByRole('region', {name: 'file metadata'});
	await expect
		.poll(() =>
			metadata.evaluate(node => node.scrollHeight > node.clientHeight),
		)
		.toBe(true);
	await details.press('Tab');
	await expect(metadata).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect
		.poll(() => metadata.evaluate(node => node.scrollTop))
		.toBeGreaterThan(0);
	await metadata.press('ArrowUp');
	await expect.poll(() => metadata.evaluate(node => node.scrollTop)).toBe(0);
	await page.setViewportSize({width: 1240, height: 800});
	const layout = async () => {
		const header = await page.locator('.file-preview-header').boundingBox();
		const explorer = await page.locator('.files-explorer').boundingBox();
		const document = await preview.boundingBox();
		return (
			header &&
			explorer &&
			document &&
			explorer.x + explorer.width <= header.x + 1 &&
			explorer.x + explorer.width <= document.x + 1 &&
			Math.abs(header.x - document.x) < 1 &&
			Math.abs(header.width - document.width) < 1 &&
			Math.abs(explorer.y - header.y) < 1 &&
			explorer.height >= 100 &&
			document.height >= 100 &&
			header.y + header.height <= document.y + 1
		);
	};
	await expect.poll(layout).toBe(true);
	const close = page.getByRole('button', {name: 'close preview'});
	await close.press('Enter');
	await expect(search).toBeFocused();
	const readme = page.getByRole('treeitem', {name: /README.md/});
	await readme.press('Enter');
	await close.press('Space');
	await expect(readme).toBeFocused();
});

test('FILE-05 collapsed folders refresh when re-expanded after on-disk changes', async () => {
	await start();
	await openWorkbenchTab(page, 'files');
	const srcRow = page.getByRole('treeitem', {name: /src/});
	await expect(srcRow).toBeVisible();

	// Expand src, verify a.ts is listed, then collapse src.
	await srcRow.click();
	await expect(page.getByRole('treeitem', {name: /a\.ts/})).toBeVisible();
	await srcRow.click();
	await expect(page.getByRole('treeitem', {name: /a\.ts/})).toBeHidden();

	// Add a file inside src while it is collapsed and wait for the watcher debounce.
	put('src/fresh.ts', 'export const fresh = true;\n');
	// Wait until the root listing or watcher settles, then re-expand src.
	await expect(async () => {
		await srcRow.click();
		const fresh = page.getByRole('treeitem', {name: /fresh\.ts/});
		const visible = await fresh.isVisible();
		if (!visible) await srcRow.click();
		expect(visible).toBe(true);
	}).toPass({timeout: 5_000});
});

test('A11Y-01 transcript file buttons and file picker pass contrast in both themes', async () => {
	await start();
	await sendMessage('read src/long.ts:45');
	await page
		.locator('details summary', {hasText: 'read_file: src/long.ts'})
		.click();
	await page.getByRole('button', {name: 'open src/long.ts at line 45'}).click();
	await expect(page.locator('.file-preview')).toBeVisible();
	for (const theme of ['dark', 'light']) {
		await page.evaluate(next => {
			document.documentElement.dataset.theme = next;
		}, theme);
		expect(await visibleTextContrast(page, theme)).toEqual([]);
		await page.keyboard.press(shortcut);
		const dialog = page.locator('#workbench-panel-files');
		await dialog.getByRole('combobox').fill('long.ts');
		await expect(dialog.getByRole('option').first()).toBeVisible();
		expect(await visibleTextContrast(page, theme)).toEqual([]);
		await page.keyboard.press('Escape');
		await expect(dialog.getByRole('tree')).toBeVisible();
	}
});
