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
	options: {
		source?: string;
		repository?: boolean;
		fake?: 'files' | 'files-timeline';
	} = {},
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
	put('src/a.ts', options.source ?? 'export const a = 1;\n');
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
	await openWorkbenchTab(page, 'files');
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

test('A11Y-02 pointer focus stays quiet while keyboard focus remains visible', async () => {
	await start();
	await openFiles();
	const search = page.getByRole('combobox', {
		name: 'find a file in this project',
	});
	for (const theme of ['dark', 'light']) {
		await page.evaluate(theme => {
			document.documentElement.dataset.theme = theme;
		}, theme);
		await search.click();
		const border = () =>
			page
				.locator('.gate-composer')
				.evaluate(el => getComputedStyle(el).borderColor);
		const unfocused = await border();
		await composer().click();
		expect(await border()).toBe(unfocused);
		await search.click();
		await search.press('a');
		await expect(search).toHaveCSS('outline-style', 'none');
		await search.press('Backspace');
		await page.keyboard.press('Shift+Tab');
		await page.keyboard.press('Tab');
		await expect(search).toBeFocused();
		await expect(search).toHaveCSS('outline-width', '2px');
		await expect(search).toHaveCSS('outline-offset', '-2px');
		for (const name of ['resize sidebar', 'resize side panel']) {
			const handle = page.getByRole('separator', {name});
			await handle.hover({position: {x: 3, y: 90}});
			await page.mouse.down();
			try {
				await expect(handle).toHaveAttribute('data-dragging', 'true');
				expect(
					await handle.evaluate(el => getComputedStyle(el, '::after').width),
				).toBe('1px');
			} finally {
				await page.mouse.up();
			}
		}
	}
});

test('workbench tabs follow visual direction and all toolbar targets fit the minimum width', async () => {
	await start();
	await openFiles();
	for (const tab of ['review', 'browser', 'terminal', 'files'] as const)
		await openWorkbenchTab(page, tab);
	await page.getByRole('separator', {name: 'resize side panel'}).press('Home');
	await page.evaluate(async () => {
		document.documentElement.dataset.bodyFont = 'Montserrat';
		await document.fonts.load('13px Montserrat');
	});
	const panel = page.locator('.shell-workbench');
	await expect(panel).toHaveCSS('width', '440px');
	const files = panel.getByRole('tab', {name: 'files'});
	const review = panel.getByRole('tab', {name: 'review'});
	const browser = panel.getByRole('tab', {name: 'browser'});
	const terminal = panel.getByRole('tab', {name: 'terminal'});
	await expect(panel.getByRole('button', {name: 'refresh'})).toHaveCount(0);
	await expect(panel.getByText('tree shortcuts')).toHaveCount(0);
	const close = panel.getByRole('button', {name: 'close panel'});
	for (const dir of ['ltr', 'rtl']) {
		await panel.evaluate((node, dir) => node.setAttribute('dir', dir), dir);
		for (const target of [files, review, browser, terminal, close]) {
			await target.scrollIntoViewIfNeeded();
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
		await expect(terminal).toBeFocused();
		await terminal.press('Home');
		await expect(files).toBeFocused();
	}
	await close.click();
	await expect(panel).toBeHidden();
});

test('SP-07 FILE-01 FILE-02 the tree lists one folder at a time and never shows .git', async () => {
	await start();
	await openFiles();
	await expect(item('src')).toBeVisible();
	await expect(item('README.md')).toBeVisible();
	await expect(item('src').locator('.file-type')).toHaveAttribute(
		'data-kind',
		'folder',
	);
	await expect(item('README.md').locator('.file-type')).toHaveAttribute(
		'data-label',
		'MD',
	);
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
	await expect(item('src').locator('.file-type')).toHaveAttribute(
		'data-kind',
		'open',
	);
	await expect(item('a.ts').locator('.file-type')).toHaveAttribute(
		'data-label',
		'TS',
	);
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
	).toHaveAttribute('aria-readonly', 'false');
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

test('FILE-11 scrolling a long tree keeps the toolbar and preview in place', async () => {
	await start();
	for (let i = 0; i < 100; i++) put(`file-${i}.txt`, 'preview');
	await openFiles();
	const panel = page.locator('.shell-workbench');
	const tab = panel.getByRole('tab', {name: 'files'});
	const last = item('README.md');
	await expect(item('file-99.txt')).toContainText('U');
	for (const expanded of [false, true]) {
		if (expanded) {
			await last.click();
			await expect(page.locator('.file-preview-header')).toBeInViewport({
				ratio: 1,
			});
		}
		await last.focus();
		await expect(last).toBeInViewport();
		await expect(tab).toBeInViewport({ratio: 1});
		expect(
			await panel.evaluate(node => node.scrollHeight - node.clientHeight),
		).toBe(0);
	}
});

test('an open file covers the chat like an editor, and exiting full screen closes it', async () => {
	await start();
	await openFiles();
	const chat = page.locator('.shell-chat-column');
	await expect(composer()).toBeVisible();
	await page.getByRole('button', {name: 'full screen panel'}).click();
	await item('README.md').click();
	const preview = page.getByRole('region', {name: 'preview of README.md'});
	await expect(preview).toBeVisible();
	await expect(chat).toBeHidden();
	await expect(composer()).toBeHidden();
	await expect(tree()).toBeVisible();
	await page.getByRole('button', {name: 'exit full screen'}).click();
	await expect(preview).toHaveCount(0);
	await expect(composer()).toBeFocused();
	await expect(tree()).toBeVisible();
	await expect(
		page.getByRole('button', {name: 'exit full screen'}),
	).toHaveCount(0);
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
	writeFileSync(path.join(project, 'second.txt'), 'x\n');
	await expect(item('second.txt')).toBeVisible();
});

test('FILE-06 SEC-05 program warning stays in its originating view and can be dismissed', async () => {
	await start();
	put('example.jar', 'example');
	await openFiles();
	await item('example.jar').click();
	const open = page.getByRole('button', {name: 'open in editor'});
	const warning = page.getByText(/This file could run as a program/);
	await open.click();
	await expect(warning).toBeVisible();
	await page.getByRole('button', {name: 'New tab', exact: true}).click();
	await expect(warning).toBeHidden();
	await openWorkbenchTab(page, 'files');
	await expect(warning).toBeHidden();
	await open.click();
	await page.getByRole('button', {name: 'Dismiss file message'}).click();
	await expect(warning).toBeHidden();
	expect(
		await app.evaluate(
			() => (globalThis as unknown as {opened: string[]}).opened,
		),
	).toEqual([]);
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
	// The same file is not attached twice.
	await item('a.ts').focus();
	await page.keyboard.press('Shift+Enter');
	await expect(chips().getByText('src/a.ts')).toBeVisible();
	await expect(chips().getByRole('listitem')).toHaveCount(1);
	await send('please look at this file');
	await expect(
		page.getByText('read src/a.ts: export const a = 1;'),
	).toBeVisible();
	const sent = page.getByRole('list', {name: 'Attachments', exact: true});
	await expect(sent.getByRole('listitem')).toHaveCount(1);
	await expect(sent.getByText('a.ts', {exact: true})).toBeVisible();
	await expect(sent.getByText('Code', {exact: true})).toBeVisible();
	await expect(chips()).toHaveCount(0);
	// Attached context is not stored with the thread.
	const stored = readdirSync(profile)
		.filter(name => name.startsWith('desktop.sqlite'))
		.map(name => readFileSync(path.join(profile, name)).toString('latin1'))
		.join('');
	expect(stored).not.toContain('export const a = 1;');
});

test('CHAT-05 sent attachments stay separate from attachment-like prose without enabling file-only sends', async () => {
	await start();
	const note =
		'a-very-long-synthetic-filename-for-an-attachment-in-the-conversation.txt';
	put(note, 'Local fixture notes.');
	await openFiles();
	await item(note).press('Shift+Enter');
	await item('README.md').press('Shift+Enter');
	const prose = 'attached: this is ordinary message text';
	await send(prose);
	const row = page.locator('.gate-message-user').filter({hasText: prose});
	const sent = row.getByRole('list', {name: 'Attachments', exact: true});
	await expect(row.getByText(prose, {exact: true})).toBeVisible();
	await expect(sent.getByRole('listitem')).toHaveCount(2);
	await expect(sent.getByText(note, {exact: true})).toBeVisible();
	await expect(sent.getByText('README.md', {exact: true})).toBeVisible();
	await expect(sent.getByRole('button')).toHaveCount(0);
	await expect(row.getByRole('button', {name: 'copy text'})).toHaveCount(1);
	await expect(chips()).toHaveCount(0);
	await item(note).press('Shift+Enter');
	await expect(chips().getByText(note, {exact: true})).toBeVisible();
	await expect(
		page.getByRole('button', {name: 'send', exact: true}),
	).toBeDisabled();
	await composer().press('Enter');
	await expect(page.locator('.gate-message-user')).toHaveCount(1);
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
	await expect(page.getByText(/^Review unavailable/)).toHaveCount(0);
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

test('GIT-16 keyboard selection stages and unstages only the chosen Git lines', async () => {
	await start({fake: 'files-timeline'});
	put('src/a.ts', 'export const a = 1;\nuser edit\n');
	await send('please edit src/a.ts now');
	await openWorkbenchTab(page, 'review');
	await page
		.getByRole('list', {name: 'changed files'})
		.getByRole('button', {name: /src\/a\.ts/})
		.click();
	const stage = page.getByRole('button', {
		name: 'Stage selected lines',
		exact: true,
	});
	const unstage = page.getByRole('button', {
		name: 'Unstage selected lines',
		exact: true,
	});
	const agent = page.getByRole('listbox', {
		name: /agent changes in src\/a\.ts/,
	});
	await agent.getByRole('option', {name: /agent edit/}).press('End');
	await expect(page.getByRole('form', {name: 'review comment'})).toBeVisible();
	await expect(stage).toHaveCount(0);
	await page.getByRole('button', {name: 'every change'}).click();
	const lines = page.getByRole('listbox', {
		name: /unstaged changes in src\/a\.ts/,
	});
	await lines.getByRole('option', {name: /user edit/}).press('End');
	await expect(
		lines.getByRole('option', {selected: true}),
	).toHaveAccessibleName(/added line 3: agent edit/);
	await page.keyboard.press('Tab');
	await page.keyboard.press('Tab');
	await expect(stage).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.getByText('Cancelled.', {exact: true})).toBeVisible();
	expect(git('diff', '--cached')).toBe('');
	await app.evaluate(({dialog}) => {
		dialog.showMessageBox = (async (_window, options) => ({
			response: options?.title === 'Git actions' ? 1 : 0,
			checkboxChecked: false,
		})) as typeof dialog.showMessageBox;
	});
	await expect(stage).toBeEnabled();
	await stage.press('Enter');
	await expect(
		lines.getByRole('option', {name: /unchanged line 3: agent edit/}),
	).toBeVisible();
	await expect(
		lines.getByRole('option', {name: /added line 2: user edit/}),
	).toBeVisible();
	expect(git('show', ':src/a.ts')).toBe('export const a = 1;\nagent edit\n');
	await page.getByRole('button', {name: 'staged', exact: true}).click();
	const staged = page.getByRole('listbox', {
		name: /^staged changes in src\/a\.ts/,
	});
	await staged.getByRole('option', {name: /agent edit/}).press('End');
	await unstage.press('Enter');
	await expect.poll(() => git('diff', '--cached')).toBe('');
	expect(readFileSync(path.join(project, 'src/a.ts'), 'utf8')).toBe(
		'export const a = 1;\nuser edit\nagent edit\n',
	);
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
	await openWorkbenchTab(page, 'files');
	await item('README.md').focus();
	await page.keyboard.press('Shift+Enter');
	await openWorkbenchTab(page, 'review');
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
	await expect(page.locator('.overlay-toast')).toHaveCount(0);
	await add.click();
	await page.getByRole('button', {name: 'close diff'}).click();
	await expect(chips().getByText('README.md')).toBeVisible();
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
	await expect(page.locator('.review-diff')).toContainText('visible now');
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
	await expect(page.locator('.review-diff')).toBeVisible();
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

test('terminal shares the chat frame and preserves drafts through takeover and resizing', async () => {
	await start({repository: false});
	await send('Check the fixture layout.');
	const draft = 'draft kept while resizing';
	await composer().fill(draft);
	const panel = page.getByRole('region', {name: 'your project terminal'});
	for (const width of [640, 1024, 1240]) {
		await page.setViewportSize({width, height: 480});
		await openWorkbenchTab(page, 'terminal');
		await expect(panel).toBeInViewport();
		await expect(panel.locator('.terminal-state')).toContainText('running');
		if (width === 1240) {
			const resize = page.getByRole('separator', {name: 'resize side panel'});
			await resize.press('Home');
			await resize.press('ArrowLeft');
			await expect(resize).toHaveAttribute('aria-valuenow', '456');
			const chat = await page.locator('.shell-title-bar').boundingBox();
			const bar = await page.locator('.workbench-bar').boundingBox();
			expect(
				chat &&
					bar &&
					chat.x + chat.width + 1 === bar.x &&
					chat.y + chat.height === bar.y + bar.height,
			).toBe(true);
			await expect(composer()).toBeInViewport();
		} else await expect(composer()).toBeHidden();
		await page.getByRole('button', {name: 'close terminal panel'}).click();
		await expect(workbenchToggle(page)).toBeFocused();
		await expect(composer()).toHaveValue(draft);
		await expect(composer()).toBeInViewport();
	}
});

test('GIT-04 review remains keyboard reachable after switching to terminal', async () => {
	await start();
	put('README.md', '# demo\ncompact fake edit\n');
	await openWorkbenchTab(page, 'review');
	await openWorkbenchTab(page, 'terminal');
	await page.setViewportSize({width: 1240, height: 600});
	await page.getByRole('tab', {name: 'terminal'}).press('ArrowLeft');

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
	await openWorkbenchTab(page, 'files');
	await openWorkbenchTab(page, 'review');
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
		put(name, 'staged fake line\nextra\n');
		git('add', name);
		put(name, 'unstaged fake line\n');
	}
	await openWorkbenchTab(page, 'review');
	const filters = page.getByRole('group', {name: 'filter changes'});
	const totals = filters.locator('.diff-counts');
	await expect(totals).toHaveText('+2 −2');
	await choose(
		filters.getByRole('combobox', {name: 'filter changes'}),
		'staged',
	);
	await expect(totals).toHaveText('+4 −2');
	const list = page.getByRole('list', {name: 'changed files'});
	const rows = list.locator('button.review-entry');
	const first = rows.first();
	await first.click();
	await expect(
		page.getByRole('button', {name: 'exit full screen', exact: true}),
	).toBeVisible();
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
	await page.getByRole('button', {name: 'close diff'}).click();
	await expect(composer()).toBeVisible();
});

test('GIT-04 clean Files hydration does not consume the Review-open sole-change selection', async () => {
	await start();
	await openFiles();
	put('README.md', '# demo\nafter files opened\n');
	await openWorkbenchTab(page, 'review');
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
	await page
		.getByRole('button', {name: 'Manage projects', exact: true})
		.click();
	await page.getByRole('button', {name: /add project folder/}).click();
	await expect(
		page.getByRole('option', {name: /added line 2: second project edit/}),
	).toBeVisible();
	await expect(form).toHaveCount(0);
	await page
		.getByRole('option', {name: /added line 2: second project edit/})
		.click();
	await form.getByRole('textbox').fill('second project draft');
	await page
		.getByRole('button', {name: 'Manage projects', exact: true})
		.click();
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
	await openWorkbenchTab(page, 'files');
	await openWorkbenchTab(page, 'review');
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
	await openWorkbenchTab(page, 'files');
	await expect(item('README.md')).toBeVisible();
	await openWorkbenchTab(page, 'review');
	await expect(
		page.getByText('Review unavailable', {exact: true}),
	).toBeVisible();
	await expect(page.getByText(/not a Git repository/)).toBeVisible();
	await openWorkbenchTab(page, 'files');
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
		await openWorkbenchTab(page, 'review');
		await page
			.getByRole('list', {name: 'changed files'})
			.getByRole('button', {name: /src\/a\.ts/})
			.click();
		await expect(page.getByRole('listbox')).toBeVisible();
		expect(await visibleTextContrast(page, theme)).toEqual([]);
		await openWorkbenchTab(page, 'files');
	}
	expect(existsSync(project)).toBe(true);
});

test('FILE-03 editor copies paths, wraps lines and saves without losing edits', async () => {
	await start();
	await app.evaluate(({clipboard}) => {
		clipboard.writeText = async text => {
			Reflect.set(globalThis, 'fixtureClipboard', text);
		};
	});
	const copied = () =>
		app.evaluate(() => Reflect.get(globalThis, 'fixtureClipboard'));
	await openFiles();
	await item('src').click();
	const action = (name: string) =>
		page.getByRole('button', {name, exact: true});
	const copy = (name: string) =>
		page.getByRole('menuitem', {name, exact: true}).click();
	await item('a.ts').click({button: 'right'});
	await copy('Copy full path');
	await expect.poll(copied).toBe(path.join(project, 'src', 'a.ts'));
	await expect(page.locator('.file-preview')).toHaveCount(0);
	await item('a.ts').click();
	const details = page.locator('.file-preview-info summary');
	await details.click({button: 'right'});
	await copy('Copy relative path');
	await expect.poll(copied).toBe('src/a.ts');
	await details.press('Shift+F10');
	await copy('Copy file name');
	await expect.poll(copied).toBe('a.ts');
	await expect(details).toBeFocused();
	const code = page.locator('.cm-content');
	await code.focus();
	await page.keyboard.insertText('// edited');
	await action('wrap lines').click();
	await expect(code).toHaveClass(/cm-lineWrapping/);
	await expect(code).toContainText('// edited');
	await action('save file').click();
	await expect
		.poll(() => readFileSync(path.join(project, 'src/a.ts'), 'utf8'))
		.toContain('// edited');
});

test('UI-12 crowded tabs scroll by wheel and keep the selection visible on resize', async () => {
	await start();
	await openFiles();
	const strip = page.getByRole('tablist', {name: 'project panels'});
	const add = page.getByRole('button', {name: 'New tab', exact: true});
	for (let index = 0; index < 6; index++) {
		await add.click();
		await page
			.locator('.launch-actions')
			.getByRole('button', {name: 'Side chat'})
			.click();
	}
	const first = strip.getByRole('tab').first();
	const last = strip.getByRole('tab').last();
	const resize = page.getByRole('separator', {name: 'resize side panel'});
	await resize.press('End');
	await expect(last).toBeInViewport({ratio: 0.99});
	await resize.press('Home');
	await expect(last).toBeInViewport({ratio: 0.99});
	await strip.hover();
	await page.mouse.wheel(0, -1200);
	await expect(first).toBeInViewport({ratio: 0.99});
	await first.click();
	await expect(first).toHaveAttribute('aria-selected', 'true');
	await strip.hover();
	await page.mouse.wheel(1200, 0);
	await expect(last).toBeInViewport({ratio: 0.99});
	await last.click();
	await expect(last).toHaveAttribute('aria-selected', 'true');
	const readable = await last
		.locator('span')
		.evaluate(node => node.clientWidth >= node.scrollWidth);
	expect(readable).toBe(true);
});

test('UI-12 independent side chats and editor tabs keep drafts when switching', async () => {
	await start();
	await openFiles();
	await composer().fill('main draft');
	const add = page.getByRole('button', {name: 'New tab', exact: true});
	const launcher = page.locator('.tab-launcher');
	const chat = launcher.getByRole('button', {name: 'Side chat'});
	const input = page.getByRole('textbox', {name: 'Side chat message'});
	await add.click();
	await expect(chat).toBeVisible();

	await chat.click();
	await input.fill('side draft');
	await add.click();
	await chat.click();
	await expect(input).toHaveValue('');
	await input.fill('read files');
	await page.getByRole('button', {name: 'Send side chat'}).click();
	await expect(
		page.locator('.side-chat:visible').getByText('files fixture done'),
	).toBeVisible();
	await page.getByRole('tab', {name: 'Side chat 1'}).click();
	await expect(input).toHaveValue('side draft');
	await expect(composer()).toHaveValue('main draft');
	await add.click();
	await launcher.locator('input').fill('a.ts');
	await launcher.getByRole('option').first().click();
	const editor = page.getByRole('textbox', {name: 'contents of src/a.ts'});
	await editor.click();
	await page.keyboard.type('draft');
	await page.getByRole('tab', {name: 'Side chat 1'}).click();
	await page.getByRole('tab', {name: 'a.ts', exact: true}).click();
	await expect(editor).toContainText('draft');
	await workbenchToggle(page).click();
	await expect(editor).toBeHidden();
	await workbenchToggle(page).click();
	await expect(editor).toContainText('draft');
	await openWorkbenchTab(page, 'files');
	await item('src').click();
	await item('a.ts').click({button: 'right'});
	await page.getByRole('menuitem', {name: 'Open in new tab'}).click();
	await expect(editor).toContainText('draft');
	await expect(page.getByRole('tab', {name: 'a.ts', exact: true})).toHaveCount(
		1,
	);
});

test('UI-12 fresh workbench opens New tab and side sessions stay under the main thread', async () => {
	await start();
	await send('please edit src/a.ts now');
	await workbenchToggle(page).click();
	await expect(page.getByRole('tab', {name: 'New tab'})).toBeVisible();
	await page.locator('.launch-actions').getByText('Side chat').click();
	await page
		.getByRole('textbox', {name: 'Side chat message'})
		.fill('side session');
	await page.getByRole('button', {name: 'Send side chat'}).click();
	await expect(
		page.locator('.side-chat').getByText('files fixture done'),
	).toBeVisible();
	await workbenchToggle(page).click();
	const toggle = page.locator('.thread-branches-toggle');
	await expect(toggle).toHaveCount(1);
	await toggle.click();
	const branch = page.locator('.thread-branches .thread-open');
	await expect(branch).toBeVisible();
	await branch.click();
	await expect(composer()).toBeVisible();
	await expect(composer()).toBeInViewport();
	await toggle.click();
	await expect(branch).toBeHidden();
});

test('CHAT-16 pasted screenshots stay in review until explicitly attached and sent', async () => {
	await start();
	await composer().evaluate(field => {
		const canvas = document.createElement('canvas');
		canvas.width = 240;
		canvas.height = 120;
		const transfer = new DataTransfer();
		transfer.items.add(
			new File(
				[
					Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c =>
						c.charCodeAt(0),
					),
				],
				'screen.png',
				{type: 'image/png'},
			),
		);
		field.dispatchEvent(
			new ClipboardEvent('paste', {bubbles: true, clipboardData: transfer}),
		);
	});
	const dialog = page.getByRole('dialog', {name: 'Review image'});
	await expect(dialog).toBeVisible();
	await dialog.locator('canvas').click();
	await dialog.getByRole('textbox').fill('Fix the spacing');
	await dialog.getByRole('button', {name: 'Attach image'}).click();
	await expect(chips().getByText('Fix the spacing')).toBeVisible();
	await expect(page.locator('.thread-open')).toHaveCount(0);
	await send('Check the marked area');
	await expect(page.getByText(/image received: image\/png/)).toBeVisible();
	await expect(chips()).toHaveCount(0);
});

test('UI-12 expanded launcher has no explorer frame and side chat stays compact', async () => {
	await start();
	await openFiles();
	await page.getByRole('button', {name: 'New tab', exact: true}).click();
	await page.getByRole('button', {name: 'full screen panel'}).click();
	const search = page.locator('.tab-launcher .files-explorer');
	await expect(search).toHaveCSS('border-inline-end-width', '0px');
	await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await search.getByText('Side chat').click();
	const form = page.locator('.side-chat form');
	await expect(form).toBeVisible();
	const bounds = await form.boundingBox();
	expect(bounds?.width).toBeLessThanOrEqual(720);
	expect(bounds?.height).toBeLessThan(100);
	const input = form.getByRole('textbox');
	await input.fill('one\ntwo\nthree\nfour');
	await expect
		.poll(async () => (await form.boundingBox())?.height)
		.toBeGreaterThan(bounds?.height ?? 0);
});

test('CHAT-16 side chat attaches project files and images independently', async () => {
	await start();
	await composer().fill('Main draft');
	await workbenchToggle(page).click();
	await page.locator('.launch-actions').getByText('Side chat').click();
	const side = page.locator('.side-chat:visible');
	const input = side.getByRole('textbox', {name: 'Side chat message'});
	await side.getByRole('button', {name: 'Add attachment'}).click();
	await expect(
		side.getByRole('button', {name: 'Attach picture'}),
	).toBeVisible();
	await side.getByRole('button', {name: 'Attach file'}).click();
	await side
		.getByRole('combobox', {name: 'find a file in this project'})
		.fill('a.ts');
	await side.getByRole('option', {name: 'src/a.ts', exact: true}).click();
	await expect(side.locator('.composer-attachments')).toContainText('src/a.ts');
	await input.evaluate(field => {
		const canvas = document.createElement('canvas');
		canvas.width = 240;
		canvas.height = 120;
		const transfer = new DataTransfer();
		transfer.items.add(
			new File(
				[
					Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c =>
						c.charCodeAt(0),
					),
				],
				'screen.png',
				{type: 'image/png'},
			),
		);
		field.dispatchEvent(
			new ClipboardEvent('paste', {bubbles: true, clipboardData: transfer}),
		);
	});
	const dialog = page.getByRole('dialog', {name: 'Review image'});
	await expect(dialog).toBeVisible();
	await dialog.locator('canvas').click();
	await dialog.getByRole('textbox').fill('Fix the spacing');
	await dialog.getByRole('button', {name: 'Attach image'}).click();

	await expect(side.locator('.composer-attachments')).toContainText(
		'Fix the spacing',
	);
	await side.getByRole('button', {name: 'Edit image Fix the spacing'}).click();
	await dialog.getByRole('textbox').fill('Side only');
	await dialog.getByRole('button', {name: 'Save changes'}).click();
	await expect(side.locator('.composer-attachments img')).toHaveCount(1);
	await expect(side.locator('.composer-attachments')).toContainText(
		'Side only',
	);
	await page.getByRole('button', {name: 'New tab', exact: true}).click();
	await page.locator('.launch-actions').getByText('Side chat').click();
	await expect(side.locator('.composer-attachments')).toHaveCount(0);
	await page.getByRole('tab', {name: 'Side chat 1'}).click();
	await input.fill('Check both attachments');
	await side.getByRole('button', {name: 'Send side chat'}).click();
	await expect(side.getByText(/image received: image\/png/)).toBeVisible();
	await expect(side.locator('.composer-attachments')).toHaveCount(0);
	await expect(composer()).toHaveValue('Main draft');
});

test('GIT-02 compact review keeps file rows and Git actions together in full screen', async () => {
	await start();
	put('README.md', 'changed\n');
	put('notes.txt', 'new\n');
	await openWorkbenchTab(page, 'review');
	await page.getByRole('button', {name: 'full screen panel'}).click();
	const row = page.locator('.review-entry').filter({hasText: 'README.md'});
	await expect(row).toBeVisible();
	await page.getByText('Git actions', {exact: true}).click();
	const inputs = page.locator('.git-actions input');
	await expect(inputs).toHaveCount(3);
	const groups = page.locator('.git-actions section');
	await expect(groups).toHaveCount(3);
	const tops = await groups.evaluateAll(nodes =>
		nodes.map(node => node.getBoundingClientRect().top),
	);
	expect(new Set(tops).size).toBe(1);
	expect((await row.boundingBox())?.height).toBeLessThanOrEqual(36);
	for (const input of await inputs.all()) {
		expect((await input.boundingBox())?.width).toBeLessThanOrEqual(420);
	}
	await row.click();
	await expect(page.locator('.review-diff')).toBeVisible();
	expect((await row.boundingBox())?.height).toBeLessThanOrEqual(56);
});

test('CHAT-16 the attachment menu offers only files and pictures', async () => {
	await start();
	const trigger = page.getByRole('button', {name: 'Add attachment'});
	await trigger.press('Enter');
	const pick = page.getByRole('button', {name: 'Attach picture'});
	await expect(pick).toBeVisible();
	await expect(page.locator('.attachment-menu:popover-open button')).toHaveText(
		['Attach file', 'Attach picture'],
	);
	const button = await trigger.boundingBox();
	const menu = await page
		.locator('.attachment-menu:popover-open')
		.boundingBox();
	if (!button || !menu) throw new Error('Missing attachment menu');
	expect(Math.abs(button.x - menu.x)).toBeLessThan(2);
	expect(button.y - menu.y - menu.height).toBeGreaterThanOrEqual(0);
	expect(button.y - menu.y - menu.height).toBeLessThan(16);
	await page.keyboard.press('Escape');
	await expect(pick).toBeHidden();
	await trigger.click();
	const chooser = page.waitForEvent('filechooser');
	await pick.click();
	await (await chooser).setFiles({
		name: 'sample.png',
		mimeType: 'image/png',
		buffer: Buffer.from(
			await page.evaluate(
				() => document.createElement('canvas').toDataURL().split(',')[1],
			),
			'base64',
		),
	});
	const dialog = page.getByRole('dialog');

	await expect(dialog.locator('canvas')).toBeVisible();
	await expect(chips()).toHaveCount(0);
	await dialog.getByRole('button', {name: 'Attach image'}).click();
	await expect(chips()).toBeVisible();
	await expect(page.locator('.thread-open')).toHaveCount(0);
});

test('FILE-01 the explorer scrolls at the panel edge in both layouts', async () => {
	await start();
	for (let i = 0; i < 45; i++) put('long-' + i + '.ts', 'example');
	await openFiles();
	const explorer = page.locator('.files-layout .files-explorer');
	await expect(item('long-44.ts')).toBeAttached();
	for (const expanded of [false, true]) {
		if (expanded)
			await page.getByRole('button', {name: 'full screen panel'}).click();
		await expect
			.poll(() =>
				explorer.evaluate(el => {
					const panel = el.closest('.shell-workbench');
					if (!panel || el.scrollHeight <= el.clientHeight) return Infinity;
					return Math.abs(
						panel.getBoundingClientRect().right -
							el.getBoundingClientRect().right,
					);
				}),
			)
			.toBeLessThanOrEqual(2);
	}
});

test('FILE-04 syntax colours survive scrolling in source files', async () => {
	await start({
		source: Array.from(
			{length: 900},
			(_, i) => `export type Result${i} = { value: string }; // result`,
		).join('\n'),
	});
	await openFiles();
	await item('src').click();
	await item('a.ts').click();
	const editor = page.locator('.cm-scroller');
	await editor.evaluate(element => {
		element.scrollTop = element.scrollHeight;
	});
	const keyword = page.locator('.cm-line span', {hasText: /^export$/}).last();
	await expect(keyword).toBeInViewport();
	await expect
		.poll(() =>
			keyword.evaluate(
				element =>
					getComputedStyle(element).color !==
					getComputedStyle(element.closest('.cm-line') as Element).color,
			),
		)
		.toBe(true);
});

test('FILE-04 keywords and literals have distinct colours across languages', async () => {
	await start();
	const samples = {
		ts: 'export const value: number = 42;',
		rs: 'fn main() { let x = 42; }',
		py: 'def value(): return 42',
		go: 'package main\nfunc main() { x := 42 }',
		cpp: 'int main() { return 42; }',
		c: 'int main() { return 42; }',
		java: 'class A { int value = 42; }',
		rb: 'def value\n 42\nend',
		swift: 'let value = 42',
		kt: 'val value = 42',
		sh: 'echo "hello"',
	};
	for (const [ext, code] of Object.entries(samples))
		put('src/sample.' + ext, code);
	await openFiles();
	await item('src').click();
	for (const ext of Object.keys(samples)) {
		const name = 'sample.' + ext;
		await item(new RegExp(`^sample[.]${ext}\\b`)).click();
		const lines = page
			.getByRole('region', {name: 'preview of ' + name})
			.locator('.cm-line');
		await expect
			.poll(
				() =>
					lines.evaluateAll(
						nodes =>
							new Set(
								nodes.flatMap(line =>
									Array.from(
										line.querySelectorAll('span'),
										token => getComputedStyle(token).color,
									).filter(color => color !== getComputedStyle(line).color),
								),
							).size,
					),
				{message: name},
			)
			.toBeGreaterThanOrEqual(ext === 'sh' ? 1 : 2);
	}
});

test('CHAT-16 FILE-08 edit a copy, undo, reopen layers and cancel without changing the source', async () => {
	await start();
	const source = Buffer.from(
		await page.evaluate(() => {
			const canvas = document.createElement('canvas');
			canvas.width = 1000;
			canvas.height = 500;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('Missing context');
			ctx.fillStyle = 'white';
			ctx.fillRect(0, 0, 1000, 500);
			ctx.fillStyle = '#23416b';
			ctx.fillRect(100, 100, 800, 300);
			ctx.fillStyle = 'white';
			ctx.font = 'bold 34px sans-serif';
			ctx.fillText('Workspace preview', 170, 200);
			return canvas.toDataURL().split(',')[1];
		}),
		'base64',
	);
	put('design.png', source);
	await openFiles();
	await item('design.png').press('Shift+Enter');
	await chips().getByRole('button', {name: 'Edit image design.png'}).click();
	const dialog = page.getByRole('dialog', {name: 'Review image'});
	const button = (name: string) =>
		dialog.getByRole('button', {name, exact: true});
	const canvas = dialog.locator('canvas');
	const alpha = (x: number, y: number) =>
		canvas.evaluate(
			(c, [x, y]) =>
				(c as HTMLCanvasElement).getContext('2d')?.getImageData(x, y, 1, 1)
					.data[3],
			[x, y],
		);
	await button('Remove BG').click();
	expect(await alpha(10, 10)).toBe(0);
	expect(await alpha(500, 250)).toBe(255);
	await button('Erase').click();
	await canvas.click();
	expect(await alpha(500, 250)).toBe(0);
	await page.keyboard.press('Control+z');
	expect(await alpha(500, 250)).toBe(255);
	await button('Redo').click();
	expect(await alpha(500, 250)).toBe(0);
	await button('Markup').click();
	await button('Arrow').click();
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Missing canvas');
	await page.mouse.move(box.x + 620, box.y + 280);
	await page.mouse.down();
	await page.mouse.move(box.x + 520, box.y + 202);
	await page.mouse.up();

	await button('Comment').click();
	await canvas.click({position: {x: 170, y: 245}});
	await expect(button('Save changes')).toBeDisabled();
	await dialog.getByLabel('Pin comment').fill('Adjust the title');
	await button('Resize').click();
	await dialog.getByLabel('Width').fill('600');
	await expect(dialog.getByLabel('Height')).toHaveValue('300');
	await button('Save changes').click();
	await expect(chips().getByRole('listitem')).toHaveCount(1);
	await expect(chips()).toContainText('Adjust the title');
	const thumbnail = chips().locator('img');
	const copy = await thumbnail.getAttribute('src');
	await chips()
		.getByRole('button', {name: /Edit image/})
		.click();
	await expect(canvas).toHaveAttribute('width', '600');
	expect(await alpha(300, 150)).toBe(0);
	await button('Comment').click();
	await expect(dialog.getByLabel('Pin comment')).toHaveValue(
		'Adjust the title',
	);
	await button('Remove pin').click();
	await button('Cancel').click();
	await expect(chips()).toContainText('Adjust the title');
	await expect(thumbnail).toHaveAttribute('src', copy ?? '');
	expect(readFileSync(path.join(project, 'design.png')).equals(source)).toBe(
		true,
	);
	await send('Review my edits');
	await expect(page.getByText(/image received: image\/png/)).toBeVisible();
});
