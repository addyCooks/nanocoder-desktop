import {execFileSync} from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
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
import type {DesktopApi} from '@/shared/desktop-api';
import {choose} from './qa/dropdown';
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {visibleTextContrast} from './qa/ui-contrast';
import {openWorkbenchTab, workbenchToggle} from './qa/workbench';

const root = path.resolve(import.meta.dirname, '..');
let work: string;
let project: string;
let profile: string;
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

const put = (name: string, content: string | Buffer) => {
	mkdirSync(path.dirname(path.join(project, name)), {recursive: true});
	writeFileSync(path.join(project, name), content);
};

async function start(
	options: {repository?: boolean; fake?: 'files' | 'files-timeline'} = {},
) {
	work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'nd-files-')));
	project = path.join(work, 'project');
	profile = path.join(work, 'profile');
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
	put('.fake-nanocoder', options.fake ?? 'files');
	put('.gitignore', 'build/\n');
	put('README.md', '# demo\n');
	put('src/a.ts', 'export const a = 1;\n');
	put('src/lib/b.ts', 'export const b = 2;\n');
	put('build/out.js', 'ignored\n');
	put('data/blob.bin', Buffer.from([0, 1, 2, 3]));
	put('data/latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
	if (options.repository !== false) {
		git('-c', 'init.defaultBranch=main', 'init', '-q');
		git('config', 'core.autocrlf', 'false');
		// The agent's marker file is test scaffolding, not a change to review.
		mkdirSync(path.join(project, '.git/info'), {recursive: true});
		writeFileSync(path.join(project, '.git/info/exclude'), '.fake-nanocoder\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'initial');
	}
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
	await app.evaluate(({dialog, shell}, folder) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [folder],
		})) as typeof dialog.showOpenDialog;
		dialog.showMessageBox = (async () => ({
			response: 0,
			checkboxChecked: false,
		})) as typeof dialog.showMessageBox;
		const state = globalThis as unknown as {
			opened: string[];
			revealed: string[];
		};
		state.opened = [];
		state.revealed = [];
		shell.openPath = async file => {
			state.opened.push(file);
			return '';
		};
		shell.showItemInFolder = file => {
			state.revealed.push(file);
		};
	}, project);
	await page
		.getByRole('button', {name: 'open a project folder', exact: true})
		.click();
	await expect(
		page.getByRole('textbox', {name: 'message', exact: true}),
	).toBeEnabled();
}

test.afterEach(async () => {
	try {
		await app?.close();
	} finally {
		rmSync(work, {recursive: true, force: true});
	}
});

const changeFilter = () => page.getByRole('combobox', {name: 'filter changes'});
const tree = () => page.getByRole('tree', {name: 'project files'});
const item = (name: string | RegExp) => tree().getByRole('treeitem', {name});
const composer = () =>
	page.getByRole('textbox', {name: 'message', exact: true});
const chips = () =>
	page.getByRole('list', {name: 'attached to your next message'});

async function openFiles() {
	await workbenchToggle(page).click();
	await expect(tree()).toBeVisible();
}

async function send(text: string) {
	await composer().fill(text);
	await page.getByRole('button', {name: 'send', exact: true}).click();
	await expect(
		page
			.getByRole('list', {name: 'conversation'})
			.getByText('files fixture done'),
	).toBeVisible();
}

async function projectId(): Promise<string> {
	return page.evaluate(async () => {
		const result = await (
			window as unknown as {desktop: DesktopApi}
		).desktop.listProjects({});
		if (!result.ok) throw new Error('no projects');
		return result.value[0].id;
	});
}

test('workbench tabs follow visual direction and all five toolbar targets fit the minimum width', async () => {
	await start();
	await openFiles();
	await page.getByRole('separator', {name: 'resize side panel'}).press('Home');
	await page.evaluate(async () => {
		document.documentElement.dataset.bodyFont = 'Montserrat';
		await document.fonts.load('13px Montserrat');
	});
	const panel = page.locator('.shell-workbench');
	await expect(panel).toHaveCSS('width', '280px');
	const files = panel.getByRole('tab', {name: 'files'});
	const review = panel.getByRole('tab', {name: 'review'});
	const browser = panel.getByRole('tab', {name: 'browser'});
	const refresh = panel.getByRole('button', {name: 'refresh'});
	const close = panel.getByRole('button', {name: 'close panel'});
	for (const dir of ['ltr', 'rtl']) {
		await panel.evaluate((node, dir) => node.setAttribute('dir', dir), dir);
		for (const target of [files, review, browser, refresh, close]) {
			const result = await target.evaluate(node => {
				const {left, right, top, bottom} = node.getBoundingClientRect();
				const points = [left + 2, (left + right) / 2, right - 2];
				return {
					label: node.textContent || node.getAttribute('aria-label'),
					left,
					right,
					hits: points.map(x =>
						node.contains(document.elementFromPoint(x, (top + bottom) / 2)),
					),
				};
			});
			expect(result.hits, JSON.stringify(result)).toEqual([true, true, true]);
		}
		const left = dir === 'rtl' ? browser : files;
		const right = dir === 'rtl' ? files : browser;
		await review.click();
		await review.press('ArrowLeft');
		await expect(left).toBeFocused();
		await review.click();
		await review.press('ArrowRight');
		await expect(right).toBeFocused();
		await right.press('End');
		await expect(browser).toBeFocused();
		await browser.press('Home');
		await expect(files).toBeFocused();
	}
	await refresh.click();
	await close.click();
	await expect(panel).toHaveCount(0);
});

test('SP-07 FILE-01 FILE-02 the tree lists one folder at a time and never shows .git', async () => {
	await start();
	await openFiles();
	await expect(item('src')).toBeVisible();
	await expect(item('README.md')).toBeVisible();
	await expect(
		tree().getByRole('treeitem', {name: '.git', exact: true}),
	).toHaveCount(0);
	await expect(item('.gitignore')).toBeVisible();
	// Nothing inside a closed folder has been listed yet.
	await expect(item('a.ts')).toHaveCount(0);
	await item('src').click();
	await expect(item('a.ts')).toBeVisible();
	await expect(item('lib')).toBeVisible();
	await expect(item('b.ts')).toHaveCount(0);
	await expect(item('src')).toHaveAttribute('aria-expanded', 'true');
	await expect(item('a.ts')).toHaveAttribute('aria-level', '2');
	await expect(item('src')).toHaveAttribute('aria-level', '1');
	// Folders come before files, and Git's ignored folders are marked.
	const names = await tree().getByRole('treeitem').allInnerTexts();
	expect(
		names
			.slice(0, 3)
			.map(name => name.replace(/[▸▾·]|\s/gu, '').replace(/,.*/u, '')),
	).toEqual(['build', 'data', 'src']);
	await expect(item(/build/)).toContainText('ignored by Git');
});

test('SP-07 FILE-04 a text file previews with highlighting, and binary and non-UTF-8 files give metadata only', async () => {
	await start();
	await openFiles();
	await item('src').click();
	await item('a.ts').click();
	const preview = page.getByRole('region', {name: 'preview of a.ts'});
	await expect(preview).toBeVisible();
	await expect(preview.locator('.cm-content')).toContainText(
		'export const a = 1;',
	);
	// Plain text would pass the check above; a keyword token with its own colour proves highlighting.
	const keyword = preview.locator('.cm-line span', {hasText: /^export$/});
	await expect(keyword.first()).toBeVisible();
	const colours = await keyword.first().evaluate(element => ({
		token: getComputedStyle(element).color,
		line: getComputedStyle(element.closest('.cm-line') as Element).color,
	}));
	expect(colours.token).not.toBe(colours.line);
	await expect(
		preview.getByRole('textbox', {name: 'contents of src/a.ts'}),
	).toHaveAttribute('aria-readonly', 'true');
	// The editor stays inside a shadow root, so the page keeps its strict stylesheet policy.
	await expect(preview.locator('.code-view-host')).toBeVisible();
	expect(
		await page.evaluate(() => document.head.querySelectorAll('style').length),
	).toBe(0);
	await item('data').click();
	await item('blob.bin').click();
	await expect(page.getByText('not previewed: binary file')).toBeVisible();
	await item('latin1.txt').click();
	await expect(
		page.getByText('not previewed: unsupported text encoding'),
	).toBeVisible();
	await expect(page.getByText(/Latin-1/)).toBeVisible();
	await expect(page.locator('.cm-content')).toHaveCount(0);
});

test('SP-07 FILE-11 the tree is fully operable from the keyboard with tree semantics', async () => {
	await start();
	await openFiles();
	await item('build').focus();
	await page.keyboard.press('ArrowDown');
	await expect(item('data')).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(item('src')).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await expect(item('src')).toHaveAttribute('aria-expanded', 'true');
	await expect(item('lib')).toBeVisible();
	await page.keyboard.press('ArrowRight');
	await expect(item('lib')).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(item('a.ts')).toBeFocused();
	await expect(item('a.ts')).toHaveCSS('outline-width', '2px');
	await page.keyboard.press('Enter');
	await expect(
		page.getByRole('region', {name: 'preview of a.ts'}),
	).toBeVisible();
	await page.keyboard.press('ArrowLeft');
	await expect(item('src')).toBeFocused();
	await page.keyboard.press('ArrowLeft');
	await expect(item('src')).toHaveAttribute('aria-expanded', 'false');
	await page.keyboard.press('End');
	await expect(item('README.md')).toBeFocused();
	await page.keyboard.press('Home');
	await expect(item('build')).toBeFocused();
	// Exactly one row is in the tab order at a time (roving tabindex).
	expect(await tree().locator('[role="treeitem"][tabindex="0"]').count()).toBe(
		1,
	);
});

test('SEC-03 FILE-10 a link that leaves the project is listed as outside and cannot be opened or previewed', async () => {
	await start();
	const outside = path.join(work, 'outside');
	mkdirSync(outside);
	writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
	try {
		symlinkSync(outside, path.join(project, 'escape'), 'junction');
		symlinkSync(
			path.join(outside, 'secret.txt'),
			path.join(project, 'secret-link.txt'),
			'file',
		);
	} catch {
		test.skip(true, 'this account cannot create links');
	}
	await openFiles();
	await expect(item(/^escape/)).toContainText('outside project');
	await item(/^escape/).click();
	await item(/secret-link\.txt/).click();
	await expect(page.getByText('top secret')).toHaveCount(0);
	await expect(item(/^escape/)).not.toHaveAttribute('aria-expanded', 'true');
	// The same refusals hold when the bridge is called directly.
	const id = await projectId();
	const results = await page.evaluate(async id => {
		const files = (window as unknown as {desktop: DesktopApi}).desktop.files;
		return {
			list: await files.list({projectId: id, path: 'escape'}),
			preview: await files.preview({projectId: id, path: 'secret-link.txt'}),
			parent: await files.list({projectId: id, path: '..'}),
			absolute: await files.preview({projectId: id, path: '/etc/passwd'}),
			git: await files.list({projectId: id, path: '.git'}),
		};
	}, id);
	expect(results.list).toMatchObject({
		ok: false,
		error: {code: 'OUTSIDE_ROOT'},
	});
	expect(results.preview).toMatchObject({
		ok: true,
		value: {kind: 'metadata', reason: 'outside-project'},
	});
	expect(results.parent).toMatchObject({
		ok: false,
		error: {code: 'VALIDATION'},
	});
	expect(results.absolute).toMatchObject({
		ok: false,
		error: {code: 'VALIDATION'},
	});
	expect(results.git).toMatchObject({ok: false, error: {code: 'DENIED'}});
	expect(JSON.stringify(results)).not.toContain('top secret');
});

test('FILE-05 files changed outside the app appear without a manual refresh', async () => {
	await start();
	await openFiles();
	await expect(item('README.md')).toBeVisible();
	writeFileSync(path.join(project, 'created-outside.txt'), 'new\n');
	await expect(item('created-outside.txt')).toBeVisible();
	rmSync(path.join(project, 'created-outside.txt'));
	await expect(item('created-outside.txt')).toHaveCount(0);
	// Manual refresh always works as well.
	writeFileSync(path.join(project, 'second.txt'), 'x\n');
	await page.getByRole('button', {name: 'refresh', exact: true}).click();
	await expect(item('second.txt')).toBeVisible();
});

test('FILE-06 FILE-07 open in editor and reveal hand the contained real path to the system', async () => {
	await start();
	await openFiles();
	await item('src').click();
	await item('a.ts').click();
	const actions = page.getByRole('group', {name: 'file actions'});
	await actions.getByRole('button', {name: 'open in editor'}).click();
	await actions.getByRole('button', {name: 'reveal'}).click();
	await expect
		.poll(() =>
			app.evaluate(() => (globalThis as unknown as {opened: string[]}).opened),
		)
		.toEqual([path.join(project, 'src/a.ts')]);
	await expect
		.poll(() =>
			app.evaluate(
				() => (globalThis as unknown as {revealed: string[]}).revealed,
			),
		)
		.toEqual([path.join(project, 'src/a.ts')]);
	const refused = await page.evaluate(
		async id => {
			const files = (window as unknown as {desktop: DesktopApi}).desktop.files;
			return [
				await files.openInEditor({projectId: id, path: '../outside'}),
				await files.reveal({projectId: id, path: '/etc/hosts'}),
				await files.openInEditor({projectId: id, path: '.git/config'}),
			];
		},
		await projectId(),
	);
	for (const result of refused) expect(result.ok).toBe(false);
	expect(
		await app.evaluate(
			() => (globalThis as unknown as {opened: string[]}).opened,
		),
	).toHaveLength(1);
});

test('SP-09 FILE-08 CHAT-16 an attached file reaches Nanocoder through the checked read and is forgotten after the send', async () => {
	await start();
	await openFiles();
	await item('src').click();
	await item('a.ts').click();
	await page
		.getByRole('group', {name: 'file actions'})
		.getByRole('button', {name: 'attach to chat'})
		.click();
	await expect(chips().getByText('src/a.ts')).toBeVisible();
	// The same file is not attached twice.
	await item('a.ts').focus();
	await page.keyboard.press('Shift+Enter');
	await expect(chips().getByRole('listitem')).toHaveCount(1);
	await send('please look at this file');
	await expect(
		page.getByText('read src/a.ts: export const a = 1;'),
	).toBeVisible();
	await expect(page.getByText('attached: src/a.ts')).toBeVisible();
	await expect(chips()).toHaveCount(0);
	// Attached context is not stored with the thread.
	const stored = readdirSync(profile)
		.filter(name => name.startsWith('desktop.sqlite'))
		.map(name => readFileSync(path.join(profile, name)).toString('latin1'))
		.join('');
	expect(stored).not.toContain('export const a = 1;');
});

test('adding an overflowing chip reveals it inside the list and preserves file-tree focus', async () => {
	await start();
	const names = Array.from(
		{length: 8},
		(_, i) =>
			`attachment-${i}-with-a-long-name-that-fills-a-row-in-the-draft.txt`,
	);
	for (const name of names) put(name, name);
	await openFiles();
	for (const name of names.slice(0, -1)) {
		await item(name).press('Shift+Enter');
	}
	const list = chips();
	await expect(list.getByRole('listitem')).toHaveCount(names.length - 1);
	expect(
		await list.evaluate(node => node.scrollHeight > node.clientHeight),
	).toBe(true);
	await list.evaluate(node => {
		node.scrollTop = 0;
	});
	const newest = item(names[names.length - 1]);
	await newest.focus();
	const surroundingScroll = () =>
		page
			.locator(
				'html, .shell-conversation-footer, .shell-composer, .shell-stream-scroll',
			)
			.evaluateAll(nodes => nodes.map(node => node.scrollTop));
	const before = await surroundingScroll();
	await newest.press('Shift+Enter');
	await expect(newest).toBeFocused();
	await expect(list.getByRole('listitem')).toHaveCount(names.length);
	expect(await surroundingScroll()).toEqual(before);
	expect(
		await list.evaluate(node => {
			const chip = node.lastElementChild?.getBoundingClientRect();
			const bounds = node.getBoundingClientRect();
			return chip && chip.top >= bounds.top && chip.bottom <= bounds.bottom + 1;
		}),
	).toBe(true);

	await list.evaluate(node => {
		node.scrollTop = 0;
	});
	await composer().fill('keep my place');
	expect(await list.evaluate(node => node.scrollTop)).toBe(0);
	await list.getByRole('button', {name: `remove ${names[0]}`}).click();
	await expect(list.getByRole('listitem')).toHaveCount(names.length - 1);
	expect(await list.evaluate(node => node.scrollTop)).toBe(0);
});

test('SP-09 an attachment can be removed before sending', async () => {
	await start();
	await openFiles();
	await item('README.md').click();
	await page
		.getByRole('group', {name: 'file actions'})
		.getByRole('button', {name: 'attach to chat'})
		.click();
	await expect(chips().getByText('README.md')).toBeVisible();
	await page.getByRole('button', {name: 'remove README.md'}).click();
	await expect(chips()).toHaveCount(0);
	await send('nothing attached');
	await expect(page.getByText(/read README\.md/)).toHaveCount(0);
});

test('SP-08 GIT-02 GIT-03 the review lists the real work tree, including changes made outside the agent', async () => {
	await start();
	writeFileSync(
		path.join(project, 'README.md'),
		'# demo\nedited by the user\n',
	);
	put('notes.txt', 'untracked\n');
	put('src/lib/b.ts', 'export const b = 22;\n');
	git('add', 'src/lib/b.ts');
	await openWorkbenchTab(page, 'review');
	const list = page.getByRole('list', {name: 'changed files'});
	await expect(list.getByRole('button', {name: /README\.md/})).toContainText(
		'unstaged modified',
	);
	await expect(list.getByRole('button', {name: /notes\.txt/})).toContainText(
		'untracked',
	);
	await expect(list.getByRole('button', {name: /b\.ts/})).toContainText(
		'staged modified',
	);
	await choose(changeFilter(), 'staged');
	await expect(list.getByRole('listitem')).toHaveCount(1);
	await choose(changeFilter(), 'unstaged');
	await expect(list.getByRole('listitem')).toHaveCount(2);
	await choose(changeFilter(), 'all');
	await list.getByRole('button', {name: /README\.md/}).click();
	await expect(page.getByText('edited by the user')).toBeVisible();
	const shortcuts = page.getByRole('button', {name: 'diff shortcuts'});
	const guide = page.getByText(/click and shift-click select/);
	await expect(guide).toBeHidden();
	await shortcuts.press('Enter');
	await expect(guide).toBeVisible();
	await shortcuts.press('Space');
	await expect(guide).toBeHidden();
	await expect(page.getByText(/^review is unavailable/)).toHaveCount(0);
	const source = page.getByText('review source', {exact: true});
	await expect(page.getByText(/Git 2\./)).toBeHidden();
	await source.press('Enter');
	await expect(page.getByText(/Git 2\./)).toBeVisible();
	await source.press('Space');
	await expect(page.getByText(/Git 2\./)).toBeHidden();
});

test('diff source Find reveals the header without moving the virtual body or losing selection', async () => {
	await start();
	put(
		'README.md',
		Array.from({length: 400}, (_, i) => `body line ${i + 1}\n`).join(''),
	);
	await openWorkbenchTab(page, 'review');
	const diff = page.getByRole('region', {name: 'diff', exact: true});
	const summary = diff.getByText('unstaged source', {exact: true});
	await expect(summary).toHaveAccessibleName('unstaged source');
	const headers = diff.locator('.diff-source pre');
	await summary.press('Enter');
	await expect(headers).toBeVisible();
	await summary.press('Space');
	await expect(headers).toBeHidden();

	const lines = diff.getByRole('listbox');
	await lines.getByRole('option', {name: /added line 1:/}).click();
	const find = diff.getByRole('button', {name: 'find', exact: true});
	await find.click();
	const query = diff.getByRole('searchbox');
	const top = await lines.evaluate(element => {
		element.scrollTop = 800;
		return element.scrollTop;
	});
	expect(top).toBeGreaterThan(0);
	await query.fill('diff --git');
	await expect(headers.locator('mark.find-hit--active')).toBeInViewport();
	await expect(query).toBeFocused();
	await expect(lines.locator('.diff-row--file')).toHaveCount(0);
	expect(await lines.evaluate(element => element.scrollTop)).toBe(top);
	await query.press('Escape');
	await expect(headers).toBeHidden();
	await expect(find).toBeFocused();
	expect(await lines.evaluate(element => element.scrollTop)).toBe(top);
	await expect(
		lines.getByRole('option', {selected: true}),
	).toHaveAccessibleName(/added line 1:/);

	await summary.press('Enter');
	await find.click();
	await expect(headers.locator('mark.find-hit--active')).toBeInViewport();
	await query.fill('body line 350');
	await expect(lines.locator('mark.find-hit--active')).toBeInViewport();
	await query.press('Escape');
	await expect(headers).toBeVisible();
});

test('diff source Find keeps a header-only mode change searchable in the body', async () => {
	await start();
	git('config', 'core.filemode', 'false');
	git('update-index', '--chmod=+x', 'README.md');
	await openWorkbenchTab(page, 'review');
	const diff = page.getByRole('region', {name: 'diff', exact: true});
	await expect(
		diff.getByRole('option', {name: /new mode 100755/}),
	).toBeVisible();
	await expect(diff.locator('.diff-source')).toHaveCount(0);
	await diff.getByRole('button', {name: 'find', exact: true}).click();
	await diff.getByRole('searchbox').fill('100755');
	await expect(
		diff.getByRole('listbox').locator('mark.find-hit--active'),
	).toBeInViewport();
});

test('SP-08 GIT-05 GIT-04 after a turn the files its tools edited are labelled, with the real diff', async () => {
	await start();
	writeFileSync(path.join(project, 'README.md'), '# demo\nuser edit\n');
	await openWorkbenchTab(page, 'review');
	await send('please edit src/a.ts now');
	const list = page.getByRole('list', {name: 'changed files'});
	await expect(list.getByRole('button', {name: /src\/a\.ts/})).toContainText(
		'touched in the last turn',
	);
	// The user's own edit is shown too, but is not claimed by the agent.
	await expect(
		list.getByRole('button', {name: /README\.md/}),
	).not.toContainText('touched');
	await choose(changeFilter(), 'touched');
	await expect(list.getByRole('listitem')).toHaveCount(1);
	await list.getByRole('button', {name: /src\/a\.ts/}).click();
	const lines = page.getByRole('listbox', {
		name: /unstaged changes in src\/a\.ts/,
	});
	await expect(
		lines.getByRole('option', {name: /added line 2: agent edit/}),
	).toBeVisible();
	await page.getByText('review source', {exact: true}).click();
	await expect(page.getByText(/the last turn edited 1 file/)).toBeVisible();
});

test('GIT-09 GIT-10 a touched file shows only the agent lines when Nanocoder offers its snapshots, and every change on request', async () => {
	await start({fake: 'files-timeline'});
	writeFileSync(
		path.join(project, 'src/a.ts'),
		'export const a = 1;\nuser edit\n',
	);
	await openWorkbenchTab(page, 'review');
	await send('please edit src/a.ts now');
	const list = page.getByRole('list', {name: 'changed files'});
	await list.getByRole('button', {name: /src\/a\.ts/}).click();
	const agent = page.getByRole('listbox', {
		name: /agent changes in src\/a\.ts/,
	});
	await expect(
		agent.getByRole('option', {name: /added line 3: agent edit/}),
	).toBeVisible();
	await expect(agent.getByRole('option', {name: /added line 2/})).toHaveCount(
		0,
	);
	await page.getByRole('button', {name: 'every change'}).click();
	const all = page.getByRole('listbox', {
		name: /unstaged changes in src\/a\.ts/,
	});
	await expect(
		all.getByRole('option', {name: /added line 2: user edit/}),
	).toBeVisible();
	await page.getByRole('button', {name: 'agent changes'}).click();
	await expect(agent).toBeVisible();
});

test('GIT-10 without the snapshot method the review shows every change and still labels the file', async () => {
	await start({fake: 'files'});
	writeFileSync(
		path.join(project, 'src/a.ts'),
		'export const a = 1;\nuser edit\n',
	);
	await openWorkbenchTab(page, 'review');
	await send('please edit src/a.ts now');
	const list = page.getByRole('list', {name: 'changed files'});
	await list.getByRole('button', {name: /src\/a\.ts/}).click();
	await expect(page.getByRole('button', {name: 'every change'})).toHaveCount(0);
	const all = page.getByRole('listbox', {
		name: /unstaged changes in src\/a\.ts/,
	});
	await expect(
		all.getByRole('option', {name: /added line 2: user edit/}),
	).toBeVisible();
	await expect(
		page.getByText(/did not confirm the timeline\/read extension/),
	).toBeVisible();
});

test('SP-09 GIT-07 CHAT-16 a comment on selected diff lines reaches only the next prompt and is never stored', async () => {
	await start();
	await send('please edit src/a.ts now');
	await workbenchToggle(page).click();
	await item('README.md').focus();
	await page.keyboard.press('Shift+Enter');
	await page.getByRole('tab', {name: 'review'}).click();
	await page
		.getByRole('list', {name: 'changed files'})
		.getByRole('button', {name: /src\/a\.ts/})
		.click();
	const lines = page.getByRole('listbox', {name: /changes in src\/a\.ts/});
	await lines.getByRole('option', {name: /unchanged line 1/}).click();
	await lines
		.getByRole('option', {name: /added line 2: agent edit/})
		.click({modifiers: ['Shift']});
	const form = page.getByRole('form', {name: 'review comment'});
	await expect(form.getByText(/lines 1 to 2/)).toBeVisible();
	const secret = 'unique-review-comment-7f3a';
	await form.getByRole('textbox').fill(`${secret}: why this change?`);
	const add = form.getByRole('button', {name: 'add to next message'});
	await expect(chips().getByText('README.md')).toBeVisible();
	await expect(page.locator('.overlay-toast')).toHaveCount(0);
	await add.click();
	await expect(chips().getByText('src/a.ts:1-2 (comment)')).toBeVisible();
	await composer().fill('please address the comment');
	await page.getByRole('button', {name: 'send', exact: true}).click();
	await expect(
		page.getByText(
			new RegExp(
				`comment received: Review comment on src/a\\.ts, lines 1-2 \\(unstaged changes\\)`,
			),
		),
	).toBeVisible();
	await expect(page.getByText(/\+agent edit/).first()).toBeVisible();
	await expect(chips()).toHaveCount(0);
	await app.close();
	const stored = readdirSync(profile)
		.filter(name => name.startsWith('desktop.sqlite'))
		.map(name => readFileSync(path.join(profile, name)).toString('latin1'))
		.join('');
	expect(stored).not.toContain(secret);
});

test('SP-09 GIT-07 a diff line range can be chosen from the keyboard', async () => {
	await start();
	await send('please edit src/a.ts now');
	await openWorkbenchTab(page, 'review');
	await page
		.getByRole('list', {name: 'changed files'})
		.getByRole('button', {name: /src\/a\.ts/})
		.click();
	const lines = page.getByRole('listbox', {name: /changes in src\/a\.ts/});
	await lines.getByRole('option', {name: /unchanged line 1/}).click();
	await page.keyboard.press('Shift+ArrowDown');
	await expect(
		page.getByRole('form', {name: 'review comment'}).getByText(/lines 1 to 2/),
	).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('form', {name: 'review comment'})).toHaveCount(0);
});

test('SP-08 GIT-04 one text change opens inline with signed counts in its row', async () => {
	await start();
	writeFileSync(path.join(project, 'README.md'), '# demo\nvisible now\n');
	await openWorkbenchTab(page, 'review');
	const lines = page.getByRole('listbox', {
		name: /unstaged changes in README\.md/,
	});
	await expect(lines).toBeVisible();
	await expect(lines).toBeInViewport();
	await expect(
		lines.getByRole('option', {name: /added line 2: visible now/}),
	).toBeVisible();
	const row = page.getByRole('button', {name: /README\.md/, expanded: true});
	await expect(row.locator('.diff-counts')).toHaveText('+1 −0');
	await expect(row.locator('+ section')).toContainText('visible now');
});

test('SP-09 GIT-07 file arrows swap the diff without leaving the list and restore each file draft and range', async () => {
	await start();
	writeFileSync(path.join(project, 'README.md'), '# demo\nreadme edit\n');
	writeFileSync(path.join(project, 'src/a.ts'), 'export const a = 2;\n');
	await openWorkbenchTab(page, 'review');
	const list = page.getByRole('list', {name: 'changed files'});
	const readme = list.getByRole('button', {name: /README\.md/});
	const source = list.getByRole('button', {name: /src\/a\.ts/});
	await expect(source.locator('.diff-counts')).toHaveText('+1 −1');
	await readme.click();
	await expect(readme.locator('+ section')).toBeVisible();
	await page.getByRole('option', {name: /added line 2: readme edit/}).click();
	await page
		.getByRole('form', {name: 'review comment'})
		.getByRole('textbox')
		.fill('readme draft');
	await readme.focus();
	await page.keyboard.press('ArrowDown');
	await expect(source).toBeFocused();
	await expect(
		page.getByRole('listbox', {name: /unstaged changes in src\/a\.ts/}),
	).toBeVisible();
	await page
		.getByRole('option', {name: /added line 1: export const a = 2;/})
		.click();
	await page
		.getByRole('form', {name: 'review comment'})
		.getByRole('textbox')
		.fill('source draft');
	await source.focus();
	await page.keyboard.press('ArrowUp');
	await expect(readme).toBeFocused();
	await expect(
		page.getByRole('form', {name: 'review comment'}).getByRole('textbox'),
	).toHaveValue('readme draft');
	await expect(
		page
			.getByRole('form', {name: 'review comment'})
			.getByText('comment on README.md, line 2', {exact: true}),
	).toBeVisible();
});

test('SP-08 GIT-04 long lines scroll horizontally and binary changes keep their metadata state', async () => {
	await start();
	const marker = 'FAKE_LONG_LINE_END_MARKER';
	writeFileSync(
		path.join(project, 'README.md'),
		`# demo\n${'x'.repeat(500)}${marker}\n`,
	);
	put('data/blob.bin', Buffer.from([9, 0, 8, 1]));
	await openWorkbenchTab(page, 'review');
	const list = page.getByRole('list', {name: 'changed files'});
	await list.getByRole('button', {name: /README\.md/}).click();
	const lines = page.getByRole('listbox', {
		name: /unstaged changes in README\.md/,
	});
	await expect(
		lines.getByRole('option', {name: new RegExp(marker)}),
	).toBeVisible();
	const horizontal = await lines.evaluate(element => {
		const before = element.scrollWidth > element.clientWidth;
		element.scrollLeft = element.scrollWidth;
		return {before, after: element.scrollLeft};
	});
	expect(horizontal.before).toBe(true);
	expect(horizontal.after).toBeGreaterThan(0);
	await list.getByRole('button', {name: /data\/blob\.bin/}).click();
	await expect(page.getByText(/binary file/i)).toBeVisible();
	await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('SP-09 GIT-04 GIT-07 a 5,000-row diff stays virtual and comments use full-model coordinates', async () => {
	await start();
	const oldText = Array.from(
		{length: 2_505},
		(_, index) => `old line ${index + 1}`,
	).join('\n');
	const newText = Array.from(
		{length: 2_505},
		(_, index) => `new line ${index + 1}`,
	).join('\n');
	put('src/large.ts', `${oldText}\n`);
	git('add', 'src/large.ts');
	git('commit', '-q', '-m', 'add large fake fixture');
	put('src/large.ts', `${newText}\n`);
	await openWorkbenchTab(page, 'review');
	const lines = page.getByRole('listbox', {
		name: /unstaged changes in src\/large\.ts/,
	});
	await expect(lines).toBeVisible();
	const first = lines.getByRole('option').first();
	await expect(first).toHaveAttribute('aria-posinset', '1');
	await expect(first).toHaveAttribute('aria-setsize', '4995');
	await expect.poll(() => lines.getByRole('option').count()).toBeLessThan(80);
	await expect(lines.locator('[aria-posinset="4995"]')).toHaveCount(0);
	await expect(page.getByText('15 more lines not shown.')).toBeVisible();
	writeFileSync(path.join(project, 'README.md'), '# demo\nsecond change\n');
	writeFileSync(path.join(project, 'src/a.ts'), 'export const a = 2;\n');
	put('notes.txt', 'fourth change\n');
	const changedFiles = page.getByRole('list', {name: 'changed files'});
	await expect(changedFiles.getByRole('listitem')).toHaveCount(4);
	expect((await changedFiles.boundingBox())?.height ?? 0).toBeGreaterThan(40);
	await first.focus();
	await page.keyboard.press('End');
	const last = lines.locator('[aria-posinset="4995"]');
	await expect(last).toBeFocused();
	await expect(last).toHaveAttribute('aria-posinset', '4995');
	await expect(last).toHaveAttribute('aria-setsize', '4995');
	await expect(last).toHaveAccessibleName(/added line 2490: new line 2490/);
	expect(await lines.getByRole('option').count()).toBeLessThan(80);
	await expect(lines.locator('[aria-posinset="4996"]')).toHaveCount(0);
	await expect(lines.getByRole('option', {name: /new line 2491/})).toHaveCount(
		0,
	);
	await page.keyboard.press('Home');
	await page.keyboard.press('Shift+End');
	const form = page.getByRole('form', {name: 'review comment'});
	await expect(form.getByText(/lines 1 to 2505/)).toBeVisible();
	const submit = form.getByRole('button', {name: 'add to next message'});
	await submit.scrollIntoViewIfNeeded();
	expect(
		await submit.evaluate(element => {
			const rect = element.getBoundingClientRect();
			const hit = document.elementFromPoint(
				rect.x + rect.width / 2,
				rect.y + rect.height / 2,
			);
			return hit === element || element.contains(hit);
		}),
	).toBe(true);
	await form.getByRole('textbox').fill('fake full-range comment');
	await expect(submit).toBeDisabled();
	await expect(form.getByRole('alert')).toContainText('select a smaller range');
	await form.getByRole('alert').scrollIntoViewIfNeeded();
	await expect(form.getByRole('alert')).toBeInViewport();
	await last.focus();
	await lines.evaluate(element => {
		element.scrollTop = 0;
	});
	await page.keyboard.press('Escape');
	await expect(last).toBeFocused();
	await page.keyboard.press('Home');
	await page.keyboard.press('Shift+ArrowDown');
	await expect(
		form.getByText('comment on src/large.ts, lines 1 to 2', {exact: true}),
	).toBeVisible();
	await expect(submit).toBeEnabled();
	await submit.click();
	await expect(chips().getByText('src/large.ts:1-2 (comment)')).toBeVisible();
	await send('review the bounded fake comment');
	await expect(
		page.getByText(
			/comment received: Review comment on src\/large\.ts, lines 1-2/,
		),
	).toBeVisible();
});

test('terminal dock keeps the transcript and composer usable in short windows', async () => {
	await start({repository: false});
	await send('Check the fixture layout.');
	const message = composer();
	const draft = Array(10).fill('draft kept while resizing').join('\n');
	await message.fill(draft);
	const open = page.getByRole('button', {name: 'open terminal', exact: true});
	const close = page.getByRole('button', {name: 'close terminal panel'});
	const resize = page.getByRole('separator', {name: 'resize bottom panel'});
	const panel = page.getByRole('region', {name: 'your project terminal'});
	const height = () =>
		panel.evaluate(element => element.getBoundingClientRect().height);
	const expectUsable = async () => {
		// Intersection includes the clip from the independently scrollable composer footer.
		// Check before a click or focus can scroll a control into view.
		await expect(message).toBeInViewport({ratio: 1});
		await expect(message).toHaveValue(draft);
		const form = page.getByRole('form', {name: 'composer'});
		const controls = form.getByRole('button').or(form.getByRole('combobox'));
		for (const control of await controls.all())
			await expect(control).toBeInViewport({ratio: 1});
		await expect(close).toBeInViewport({ratio: 1});
		const transcript = page.getByRole('region', {
			name: 'conversation',
			exact: true,
		});
		await expect(transcript).toBeInViewport({ratio: 1});
		await expect
			.poll(() => transcript.evaluate(element => element.clientHeight))
			.toBeGreaterThanOrEqual(32);
	};
	for (const width of [640, 1024]) {
		await page.setViewportSize({width, height: 480});
		await open.click();
		await expectUsable();
		await close.click();
		await expect(open).toBeFocused();
	}

	await page.setViewportSize({width: 1240, height: 900});
	await open.click();
	await expect.poll(height).toBe(360);
	await resize.focus();
	await resize.press('Home');
	const minimum = Number(await resize.getAttribute('aria-valuemin'));
	await expect.poll(height).toBe(minimum);
	await resize.press('ArrowUp');
	await expect.poll(height).toBe(minimum + 16);
	await resize.press('ArrowDown');
	await expect.poll(height).toBe(minimum);
	await resize.press('Enter');
	await expect.poll(height).toBe(360);
	await resize.press('End');
	const maximum = Number(await resize.getAttribute('aria-valuemax'));
	await expect.poll(height).toBe(maximum);
	await page.setViewportSize({width: 640, height: 480});
	await expect.poll(height).toBeLessThan(maximum);
	await expectUsable();
	await expect(resize).toBeFocused();
	await resize.press('ArrowUp');
	await page.setViewportSize({width: 1240, height: 900});
	await expect.poll(height).toBe(maximum);

	const bounds = await resize.boundingBox();
	if (!bounds) throw new Error('Missing terminal separator');
	const x = bounds.x + bounds.width / 2;
	const y = bounds.y + bounds.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	// Deliver a drag away and back before React paints the intermediate height.
	await resize.evaluate((handle, y) => {
		for (const clientY of [y + 16, y])
			handle.dispatchEvent(
				new PointerEvent('pointermove', {bubbles: true, clientY}),
			);
	}, y);
	await page.mouse.up();
	await expect.poll(height).toBe(maximum);
});

test('GIT-04 review remains keyboard reachable above a maximised terminal', async () => {
	await start();
	put('README.md', '# demo\ncompact fake edit\n');
	await openWorkbenchTab(page, 'review');
	await page.getByRole('button', {name: 'open terminal', exact: true}).click();
	await page.setViewportSize({width: 1240, height: 600});
	const resize = page.getByRole('separator', {name: 'resize bottom panel'});
	await resize.focus();
	await page.keyboard.press('End');
	const row = page.getByRole('option', {
		name: /added line 2: compact fake edit/,
	});
	await row.focus();
	await expect(row).toBeFocused();
	await expect(row).toBeInViewport();
	await row.press('Enter');
	await expect(page.getByRole('form', {name: 'review comment'})).toHaveCount(1);
});

test('GIT-07 a one-line excerpt over the IPC character cap cannot attach', async () => {
	await start();
	put('README.md', `# demo\n${'x'.repeat(20_001)}\n`);
	await openWorkbenchTab(page, 'review');
	await page
		.getByRole('listbox')
		.getByRole('option', {name: /^added line 2:/})
		.click();
	const form = page.getByRole('form', {name: 'review comment'});
	await form.getByRole('textbox').fill('fake oversized excerpt');
	await expect(form.getByRole('alert')).toContainText('20,000 characters');
	await expect(
		form.getByRole('button', {name: 'add to next message'}),
	).toBeDisabled();
	await expect(chips()).toHaveCount(0);
});

test('GIT-07 drafts survive tabs while offscreen edits invalidate saved ranges', async () => {
	await start();
	put('README.md', '# demo\nreadme edit\n');
	put('src/a.ts', 'export const a = 2;\n');
	await openWorkbenchTab(page, 'review');
	const list = page.getByRole('list', {name: 'changed files'});
	const readme = list.getByRole('button', {name: /README\.md/});
	const source = list.getByRole('button', {name: /src\/a\.ts/});
	await readme.click();
	await page.getByRole('option', {name: /added line 2: readme edit/}).click();
	const form = page.getByRole('form', {name: 'review comment'});
	await form.getByRole('textbox').fill('keep my fake draft');
	await page.getByRole('tab', {name: 'files', exact: true}).click();
	await page.getByRole('tab', {name: 'review'}).click();
	await expect(form.getByRole('textbox')).toHaveValue('keep my fake draft');
	await source.click();
	put('README.md', '# demo\ninserted above\nreadme edit\n');
	await page
		.getByRole('group', {name: 'filter changes'})
		.getByRole('button', {name: 'refresh', exact: true})
		.click();
	await readme.click();
	await expect(
		page.getByRole('option', {name: /added line 3: readme edit/}),
	).toBeVisible();
	await expect(form).toHaveCount(0);
	await page.getByRole('option', {name: /added line 3: readme edit/}).click();
	await expect(form.getByRole('textbox')).toHaveValue('keep my fake draft');
});

test('GIT-03 mixed staged and unstaged files honour the active filter for click and arrows', async () => {
	await start();
	for (const name of ['README.md', 'src/a.ts']) {
		put(name, 'staged fake line\n');
		git('add', name);
		put(name, 'unstaged fake line\n');
	}
	await openWorkbenchTab(page, 'review');
	const filters = page.getByRole('group', {name: 'filter changes'});
	await choose(
		filters.getByRole('combobox', {name: 'filter changes'}),
		'staged',
	);
	const list = page.getByRole('list', {name: 'changed files'});
	const rows = list.locator('button.review-entry');
	const first = rows.first();
	await first.click();
	await expect(page.getByRole('listbox')).toHaveAccessibleName(
		/^staged changes in README/,
	);
	await first.focus();
	await page.keyboard.press('ArrowDown');
	await expect(rows.last()).toBeFocused();
	await expect(page.getByRole('listbox')).toHaveAccessibleName(
		/^staged changes in src/,
	);
	await filters.getByRole('button', {name: 'refresh', exact: true}).click();
	await expect(page.getByRole('listbox')).toHaveAccessibleName(
		/^staged changes in src/,
	);
});

test('GIT-04 clean Files hydration does not consume the Review-open sole-change selection', async () => {
	await start();
	await openFiles();
	put('README.md', '# demo\nafter files opened\n');
	await page.getByRole('button', {name: 'refresh', exact: true}).click();
	await page.getByRole('tab', {name: 'review'}).click();
	await expect(
		page.getByRole('listbox', {name: /unstaged changes in README/}),
	).toBeVisible();
});

test('GIT-07 same relative paths in different projects never share ranges or drafts', async () => {
	await start();
	put('README.md', '# demo\nfirst project edit\n');
	await openWorkbenchTab(page, 'review');
	await page
		.getByRole('option', {name: /added line 2: first project edit/})
		.click();
	const form = page.getByRole('form', {name: 'review comment'});
	await form.getByRole('textbox').fill('first project draft');
	const second = path.join(work, 'second-project');
	mkdirSync(second);
	writeFileSync(path.join(second, '.fake-nanocoder'), 'files');
	writeFileSync(path.join(second, 'README.md'), '# second\n');
	execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q', second]);
	execFileSync('git', ['-C', second, 'config', 'core.autocrlf', 'false']);
	mkdirSync(path.join(second, '.git/info'), {recursive: true});
	writeFileSync(path.join(second, '.git/info/exclude'), '.fake-nanocoder\n');
	execFileSync('git', [
		'-C',
		second,
		'-c',
		'core.hooksPath=',
		'add',
		'README.md',
	]);
	execFileSync('git', [
		'-C',
		second,
		'-c',
		'core.hooksPath=',
		'-c',
		'user.name=Test',
		'-c',
		'user.email=test@example.com',
		'commit',
		'-qm',
		'test: baseline',
	]);
	writeFileSync(
		path.join(second, 'README.md'),
		'# second\nsecond project edit\n',
	);
	await app.evaluate(({dialog}, folder) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [folder],
		})) as typeof dialog.showOpenDialog;
	}, second);
	await page.getByRole('button', {name: 'switch project', exact: true}).click();
	await page.getByRole('button', {name: /add project folder/}).click();
	await expect(
		page.getByRole('option', {name: /added line 2: second project edit/}),
	).toBeVisible();
	await expect(form).toHaveCount(0);
	await page
		.getByRole('option', {name: /added line 2: second project edit/})
		.click();
	await form.getByRole('textbox').fill('second project draft');
	await page.getByRole('button', {name: 'switch project', exact: true}).click();
	await page.getByRole('button', {name: 'open project', exact: true}).click();
	await expect(form.getByRole('textbox')).toHaveValue('first project draft');
	await expect(
		form.getByText('comment on README.md, line 2', {exact: true}),
	).toBeVisible();
});

test('GIT-04 virtual scrolling preserves tab entry, DOM order and horizontal extent without a selection', async () => {
	await start();
	put(
		'src/large.ts',
		`fake long line ${'x'.repeat(800)}\n${Array.from({length: 1_000}, (_, index) => `fake line ${index}`).join('\n')}\n`,
	);
	await openWorkbenchTab(page, 'review');
	const lines = page.getByRole('listbox');
	await expect(lines).toBeVisible();
	const width = await lines.evaluate(element => element.scrollWidth);
	await lines.evaluate(element => {
		element.scrollTop = element.scrollHeight;
	});
	await expect.poll(() => lines.getByRole('option').count()).toBeLessThan(80);
	await expect(lines.locator('[tabindex="0"]')).toHaveCount(1);
	expect(await lines.evaluate(element => element.scrollWidth)).toBe(width);
	await lines.evaluate(element => {
		element.scrollLeft = 120;
	});
	const position = () =>
		lines.evaluate(element => [element.scrollTop, element.scrollLeft]);
	const before = await position();
	expect(before[0]).toBeGreaterThan(0);
	expect(before[1]).toBeGreaterThan(0);
	await page.getByRole('tab', {name: 'files', exact: true}).click();
	await page.getByRole('tab', {name: 'review', exact: true}).click();
	await expect.poll(position).toEqual(before);
	const order = await lines
		.getByRole('option')
		.evaluateAll(elements =>
			elements.map(element => Number(element.getAttribute('aria-posinset'))),
		);
	expect(order).toEqual([...order].sort((a, b) => a - b));
	await page.getByRole('button', {name: 'open in editor', exact: true}).focus();
	await page.keyboard.press('Tab');
	await expect(lines.locator('[tabindex="0"]')).toBeFocused();
});

test('GIT-13 a project that is not a Git repository shows review as unavailable while files still work', async () => {
	await start({repository: false});
	await workbenchToggle(page).click();
	await expect(item('README.md')).toBeVisible();
	await page.getByRole('tab', {name: 'review'}).click();
	await expect(
		page.getByText('review is unavailable', {exact: true}),
	).toBeVisible();
	await expect(page.getByText(/not a Git repository/)).toBeVisible();
	await page.getByRole('tab', {name: 'files'}).click();
	await expect(item('README.md')).toBeVisible();
});

test('GIT-14 the page can only read from Git, so no destructive action is reachable', async () => {
	await start();
	await openWorkbenchTab(page, 'review');
	// The proof: the review namespace is the page's only route to Git, and it
	// has three read methods. Main refuses every other Git subcommand as well
	// (source/main/git/run.spec.ts), so a new write method would fail both.
	const keys = await page.evaluate(() =>
		Object.keys(
			(window as unknown as {desktop: {review: object}}).desktop.review,
		),
	);
	expect(keys.sort()).toEqual(['agentDiff', 'diff', 'status']);
	// A smoke check only, not proof: no control is labelled with an obvious write verb.
	const labels = (await page.getByRole('button').allInnerTexts())
		.join('\n')
		.toLowerCase();
	for (const word of [
		'stage',
		'discard',
		'commit',
		'reset',
		'checkout',
		'stash',
		'push',
	])
		expect(labels, word).not.toMatch(new RegExp(`(^|\\n)${word}\\b`));
});

test('A11Y-01 the panels have no contrast gaps in either theme', async () => {
	await start();
	await send('please edit src/a.ts now');
	await openFiles();
	await item('src').click();
	await item('a.ts').click();
	for (const theme of ['dark', 'light']) {
		await page.evaluate(theme => {
			document.documentElement.dataset.theme = theme;
		}, theme);
		expect(await visibleTextContrast(page, theme)).toEqual([]);
		await page.getByRole('tab', {name: 'review'}).click();
		await page
			.getByRole('list', {name: 'changed files'})
			.getByRole('button', {name: /src\/a\.ts/})
			.click();
		await expect(page.getByRole('listbox')).toBeVisible();
		expect(await visibleTextContrast(page, theme)).toEqual([]);
		await page.getByRole('tab', {name: 'files'}).click();
	}
	expect(existsSync(project)).toBe(true);
});
