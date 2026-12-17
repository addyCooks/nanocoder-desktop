import {
	copyFileSync,
	existsSync,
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
import type {IpcResult} from '@/shared/ipc';
import type {TerminalRequests, TerminalSnapshot} from '@/shared/terminal';
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {openSeededProject} from './qa/seeded-project';
import {visibleTextContrast} from './qa/ui-contrast';
import {openWorkbenchTab} from './qa/workbench';

let work: string;
let app: ElectronApplication;
let page: Page;
let projectId: string;

function call<K extends keyof TerminalRequests>(
	key: K,
	request: TerminalRequests[K],
): Promise<IpcResult<TerminalSnapshot>> {
	return page.evaluate(
		({key, request}) => {
			const api = (window as unknown as {desktop: DesktopApi}).desktop.terminal;
			return (
				api[key] as (request: unknown) => Promise<IpcResult<TerminalSnapshot>>
			)(request);
		},
		{key, request},
	);
}

test.beforeEach(async () => {
	work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'nd-terminal-')));
	mkdirSync(path.join(work, 'project'));
	const home = path.join(work, 'home');
	mkdirSync(home);
	for (const profile of ['.zshrc', '.bash_profile', '.bashrc']) {
		writeFileSync(
			path.join(home, profile),
			"PS1='$ '\nPROMPT='$ '\nHISTFILE=/dev/null\n",
		);
	}
	mkdirSync(path.join(work, 'nanocoder/dist'), {recursive: true});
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
		path.resolve(
			import.meta.dirname,
			'../source/main/nanocoder/fixtures/fake-nanocoder.mjs',
		),
		path.join(work, 'nanocoder/dist/cli.js'),
	);
	app = await electron.launch({
		args: ['.', `--user-data-dir=${path.join(work, 'profile')}`],
		env: qaEnvironment(
			{...process.env, HOME: home},
			{
				cliPath: path.join(work, 'nanocoder/dist/cli.js'),
				nodePath: process.execPath,
			},
		),
	});
	page = await app.firstWindow();
	// These cases drive the manual start path; settings.e2e.ts covers auto-start.
	const manual = await page.evaluate(() =>
		(window as unknown as {desktop: DesktopApi}).desktop.updateSettings({
			patch: {terminalAutoStart: false},
		}),
	);
	if (!manual.ok) throw new Error('Auto-start was not turned off');
	await page.reload();
	await app.evaluate(
		({dialog}, root) => {
			dialog.showOpenDialog = (async () => ({
				canceled: false,
				filePaths: [root],
			})) as typeof dialog.showOpenDialog;
		},
		path.join(work, 'project'),
	);
	const added = await page.evaluate(() =>
		(window as unknown as {desktop: DesktopApi}).desktop.addProject({}),
	);
	if (!added.ok || added.value.status !== 'selected')
		throw new Error('Project was not added');
	projectId = added.value.project.id;
	const opened = await page.evaluate(
		projectId =>
			(window as unknown as {desktop: DesktopApi}).desktop.openProject({
				projectId,
			}),
		projectId,
	);
	expect(opened).toMatchObject({ok: true, value: {status: 'opened'}});
});

test.afterEach(async () => {
	await app.close().catch(() => {});
	rmSync(work, {recursive: true, force: true});
});

async function nestedServer(): Promise<number[]> {
	const started = await call('start', {projectId});
	if (!started.ok)
		throw new Error(
			`Terminal start failed (${started.error.code}): ${started.error.message}`,
		);
	expect(started.value).toMatchObject({projectId, status: 'running'});
	const child = path.join(work, 'child.cjs');
	const parent = path.join(work, 'parent.cjs');
	writeFileSync(
		child,
		'process.on("SIGTERM",()=>{}); process.on("SIGHUP",()=>{}); require("node:net").createServer().listen(0,"127.0.0.1",()=>console.log("CHILD_PID="+process.pid));',
	);
	writeFileSync(
		parent,
		'process.on("SIGTERM",()=>{}); process.on("SIGHUP",()=>{}); console.log("PARENT_PID="+process.pid); const child=require("node:child_process").spawn(process.execPath,[process.argv[2]],{stdio:["ignore","pipe","inherit"]}); child.stdout.pipe(process.stdout);',
	);
	const prefix =
		process.platform === 'win32' &&
		!started.value.shell?.toLowerCase().endsWith('cmd.exe')
			? '& '
			: '';
	expect(
		await call('write', {
			projectId,
			data: `${prefix}"${process.execPath}" "${parent}" "${child}"\r`,
		}),
	).toEqual({ok: true, value: null});
	let pids: number[] = [];
	await expect
		.poll(async () => {
			const result = await call('get', {projectId});
			if (!result.ok) return 0;
			pids = [
				...result.value.output.matchAll(/(?:PARENT|CHILD)_PID=(\d+)/gu),
			].map(value => Number(value[1]));
			return pids.length;
		})
		.toBe(2);
	for (const pid of pids) expect(() => process.kill(pid, 0)).not.toThrow();
	return pids;
}

async function expectGone(pids: number[]): Promise<void> {
	await expect
		.poll(() =>
			pids.every(pid => {
				try {
					process.kill(pid, 0);
					return false;
				} catch {
					return true;
				}
			}),
		)
		.toBe(true);
}

test('TERM-07 stop kills a parent node server and its child across process groups', async () => {
	const pids = await nestedServer();
	expect(await call('stop', {projectId})).toMatchObject({
		ok: true,
		value: {status: 'stopped'},
	});
	await expectGone(pids);
});

test('TERM-07 project switch waits for the old server tree to stop', async () => {
	const pids = await nestedServer();
	const oldProjectId = projectId;
	const other = path.join(work, 'other');
	mkdirSync(other);
	await app.evaluate(({dialog}, root) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [root],
		})) as typeof dialog.showOpenDialog;
	}, other);
	const selected = await page.evaluate(async () => {
		const api = (window as unknown as {desktop: DesktopApi}).desktop;
		const added = await api.addProject({});
		if (!added.ok || added.value.status !== 'selected')
			throw new Error('No project');
		return api.openProject({projectId: added.value.project.id});
	});
	expect(selected).toMatchObject({ok: true, value: {status: 'opened'}});
	await expectGone(pids);
	expect(
		await call('write', {projectId: oldProjectId, data: 'never\r'}),
	).toMatchObject({ok: false, error: {code: 'DENIED'}});
});

test('TERM-07 app quit awaits the whole server tree', async () => {
	const pids = await nestedServer();
	await app.close();
	await expectGone(pids);
});

test('TERM-01 a native utility-process crash leaves main alive and cleans the server tree', async () => {
	const pids = await nestedServer();
	const workerPid = await app.evaluate(
		({app}) =>
			app
				.getAppMetrics()
				.find(
					metric =>
						metric.name === 'Nanocoder project terminal' ||
						metric.serviceName === 'Nanocoder project terminal',
				)?.pid,
	);
	expect(workerPid).toBeTruthy();
	process.kill(workerPid ?? 0, 'SIGKILL');
	await expect
		.poll(async () => {
			const state = await call('get', {projectId});
			return state.ok ? state.value.status : 'unavailable';
		})
		.toBe('failed');
	await expectGone(pids);
	expect(
		await page.evaluate(() =>
			(window as unknown as {desktop: DesktopApi}).desktop.getAppInfo(),
		),
	).toMatchObject({ok: true});
	expect(await call('restart', {projectId})).toMatchObject({
		ok: true,
		value: {status: 'running'},
	});
});

test('TERM-12 agent command approval metadata never starts or writes the user PTY', async () => {
	await openSeededProject(page, path.join(work, 'project'));
	await openWorkbenchTab(page, 'terminal');
	const created = await page.evaluate(
		projectId =>
			(window as unknown as {desktop: DesktopApi}).desktop.createThread({
				projectId,
			}),
		projectId,
	);
	if (!created.ok) throw new Error('No fixture thread');
	const threadId = created.value.id;
	const prompting = page.evaluate(
		({projectId, threadId}) =>
			(window as unknown as {desktop: DesktopApi}).desktop.promptThread({
				projectId,
				threadId,
				text: 'fixture command',
			}),
		{projectId, threadId},
	);
	await expect
		.poll(async () => {
			const state = await call('get', {projectId});
			return state.ok ? state.value.agentCommand?.approval : undefined;
		})
		.toBe('pending');
	const snapshot = await page.evaluate(
		({projectId, threadId}) =>
			(window as unknown as {desktop: DesktopApi}).desktop.getThreadSnapshot({
				projectId,
				threadId,
			}),
		{projectId, threadId},
	);
	if (!snapshot.ok) throw new Error('No fixture snapshot');
	const permission = snapshot.value.events.find(
		event => event.type === 'permission',
	);
	if (!permission || permission.type !== 'permission')
		throw new Error('No fixture permission');
	const optionId = permission.request.options.find(
		option => option.kind === 'allow_once',
	)?.id;
	if (!optionId) throw new Error('No fixture allow option');
	const answer = await page.evaluate(
		request =>
			(
				window as unknown as {desktop: DesktopApi}
			).desktop.answerThreadPermission(request),
		{projectId, threadId, requestId: permission.request.id, optionId},
	);
	expect(answer).toMatchObject({ok: true});
	await prompting;
	expect(await call('get', {projectId})).toMatchObject({
		ok: true,
		value: {
			status: 'stopped',
			shell: null,
			output: '',
			agentCommand: {command: 'echo hi', approval: 'allowed'},
		},
	});
	await expect(page.locator('.terminal-panel')).not.toContainText('echo hi');
	// Preserve cross-platform metadata checks; the printf UI fixture is POSIX.
	if (process.platform === 'win32') return;
	await page.locator(`[data-thread-id="${threadId}"] .thread-open`).click();
	await openWorkbenchTab(page, 'terminal');
	await page.getByRole('button', {name: 'start terminal', exact: true}).click();
	await expect(
		page.getByRole('textbox', {name: 'your terminal input'}),
	).toBeFocused();
	// xterm can have focus while the login shell is still starting.
	const view = page.locator('.terminal-view');
	await expect(view).toContainText('$');
	await page.keyboard.insertText(
		"printf '\\165\\163\\145\\162\\040\\164\\145\\162\\155\\151\\156\\141\\154\\040\\162\\145\\141\\144\\171\\n'",
	);
	await page.keyboard.press('Enter');
	await expect(view).toContainText('user terminal ready');
	const draft = page.getByRole('textbox', {name: 'message', exact: true});
	await page.setViewportSize({width: 1240, height: 900});
	await draft.fill('kept terminal QA draft');
	const screenshots = path.resolve('.qa/terminal-ui');
	mkdirSync(screenshots, {recursive: true});
	for (const theme of ['dark', 'light']) {
		await page.evaluate(theme => {
			document.documentElement.dataset.theme = theme;
		}, theme);
		for (const width of [1240, 1020, 840]) {
			await page.setViewportSize({width, height: 900});
			await page.getByRole('button', {name: 'close terminal panel'}).click();
			await expect(draft).toBeEditable();
			await draft.fill(`kept ${theme} ${width} terminal QA draft`);
			await expect(draft).toHaveValue(
				`kept ${theme} ${width} terminal QA draft`,
			);
			await expect(
				page.getByRole('button', {name: 'send', exact: true}),
			).toBeEnabled();
			await openWorkbenchTab(page, 'terminal');
			await expect(page.locator('.terminal-view')).toBeVisible();
			await expect(view).toContainText('user terminal ready');
			await expect(
				view.locator('.xterm-rows > div').filter({hasText: /^%\s*$/}),
			).toHaveCount(0);
			if (width === 1240)
				expect(
					await draft.evaluate(input => {
						const rect = input.getBoundingClientRect();
						const dock = document
							.querySelector('.terminal-panel')
							?.getBoundingClientRect();
						return (
							dock !== undefined &&
							rect.top >= 0 &&
							rect.right <= dock.left &&
							rect.left >= 0 &&
							rect.right <= innerWidth
						);
					}),
				).toBe(true);
			await expect
				.poll(async () => {
					const state = await call('get', {projectId});
					if (!state.ok) return false;
					return page
						.locator('.xterm-screen')
						.evaluate(
							(screen, cols) =>
								screen.clientWidth > 0 &&
								screen.clientWidth <=
									(screen.parentElement?.clientWidth ?? 0) &&
								cols >= 2,
							state.value.cols,
						);
				})
				.toBe(true);
			expect(await visibleTextContrast(page, theme)).toEqual([]);
			const geometry = await page
				.locator('.terminal-panel')
				.evaluate(element => ({
					width: element.clientWidth,
					scrollWidth: element.scrollWidth,
					height: element.clientHeight,
					ligatures: getComputedStyle(
						element.querySelector('.terminal-view') ?? element,
					).fontVariantLigatures,
				}));
			expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
			expect(geometry.height).toBeGreaterThan(240);
			expect(geometry.ligatures).toBe('none');
			const viewportColors = await page
				.locator('.xterm-viewport')
				.evaluate(viewport => ({
					actual: getComputedStyle(viewport).backgroundColor,
					expected: getComputedStyle(
						viewport.closest('.terminal-panel') ?? viewport,
					).backgroundColor,
					token: getComputedStyle(viewport)
						.getPropertyValue('--colors-surface')
						.trim(),
				}));
			expect(viewportColors.actual).toBe(viewportColors.expected);
			console.info('[terminal-ui] viewport', theme, width, viewportColors);
			await page.screenshot({
				path: path.join(screenshots, `terminal-${theme}-${width}.png`),
			});
		}
	}
});

test('TERM-06/09/11 terminal find highlights scrollback and releases focus and search state', async () => {
	test.skip(process.platform === 'win32', 'POSIX terminal fixture');
	const errors: string[] = [];
	page.on('pageerror', error => errors.push(error.message));
	await openSeededProject(page, path.join(work, 'project'));
	await openWorkbenchTab(page, 'terminal');
	await page.getByRole('button', {name: 'start terminal', exact: true}).click();
	const terminal = page.getByRole('textbox', {name: 'your terminal input'});
	await expect(terminal).toBeFocused();
	const view = page.locator('.terminal-view');
	const fixture = path.join(work, 'find-output.cjs');
	writeFileSync(
		fixture,
		`console.log('nc75.match first\\n' + 'fixture row\\n'.repeat(50) + 'nc75.match last\\n' + 'end of fixture');`,
	);
	const writeFixture = async () => {
		await call('write', {
			projectId,
			data: `"${process.execPath}" "${fixture}"\r`,
		});
		await expect(view).toContainText('end of fixture');
	};
	await writeFixture();
	await expect(view).not.toContainText('nc75.match first');
	const findKey = process.platform === 'darwin' ? 'Meta+f' : 'Control+f';
	const input = page.getByRole('searchbox', {name: 'find in terminal'});
	const bar = page.getByRole('search').filter({has: input});
	const status = bar.getByRole('status');
	const decorations = view.locator('.xterm-find-result-decoration');
	const search = async () => {
		await terminal.press(findKey);
		await expect(input).toBeFocused();
		await expect(input).toHaveValue('');
		await input.fill('NC75.MATCH');
		await expect(status).toHaveText('1 of 2 · terminal scrollback');
	};

	await search();
	await expect(view).toContainText('nc75.match first');
	await expect(decorations.first()).toBeVisible();
	await expect(decorations.first()).toHaveCSS('outline-style', 'solid');
	await expect(
		page.getByRole('searchbox', {name: 'find in conversation'}),
	).toHaveCount(0);
	await input.press('Enter');
	await expect(status).toHaveText('2 of 2 · terminal scrollback');
	await expect(view).toContainText('nc75.match last');
	await input.press('Shift+Enter');
	await expect(status).toHaveText('1 of 2 · terminal scrollback');
	await input.fill('nc75[.]match');
	await expect(status).toHaveText('no matches in terminal scrollback');
	await expect(decorations).toHaveCount(0);
	await expect(bar.getByRole('button', {name: 'next match'})).toBeDisabled();
	await bar.getByRole('button', {name: 'close find'}).press('Escape');
	await expect(input).toHaveCount(0);
	await expect(terminal).toBeFocused();

	await search();
	await page.getByRole('button', {name: 'terminal options'}).click();
	await page.getByRole('button', {name: 'Clear output', exact: true}).click();
	await expect(input).toHaveCount(0);
	await expect(decorations).toHaveCount(0);
	await expect(view).not.toContainText('nc75.match');
	await page.locator('.xterm-helper-textarea').focus();
	await writeFixture();
	await search();
	await page.getByRole('button', {name: 'terminal options'}).click();
	await page.getByRole('button', {name: 'Restart terminal'}).click();
	await expect(input).toHaveCount(0);
	await expect(decorations).toHaveCount(0);
	await expect(terminal).toBeFocused();
	await expect(view).not.toContainText('nc75.match');

	await writeFixture();
	await search();
	await page.getByRole('button', {name: 'terminal options'}).click();
	await page.getByRole('button', {name: 'stop', exact: true}).click();
	await expect(input).toHaveCount(0);
	await expect(decorations).toHaveCount(0);
	await expect(view).not.toContainText('nc75.match');

	await page.getByRole('button', {name: 'start terminal', exact: true}).click();
	await expect(terminal).toBeFocused();
	await writeFixture();
	await search();
	const nextProject = path.join(work, 'find-replacement');
	mkdirSync(nextProject);
	await app.evaluate(({dialog}, root) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [root],
		})) as typeof dialog.showOpenDialog;
	}, nextProject);
	await page.getByRole('button', {name: 'Manage projects'}).click();
	await page.getByRole('button', {name: /add project folder/}).click();
	await expect(page.getByLabel('project trust feedback')).toContainText(
		'project ready: find-replacement',
	);
	await expect(input).toHaveCount(0);
	await expect(decorations).toHaveCount(0);
	await page.locator('.xterm-helper-textarea').focus();
	await terminal.press(findKey);
	await expect(input).toHaveValue('');
	await input.fill('nc75.match');
	await expect(status).toHaveText('no matches in terminal scrollback');
	await input.press('Escape');
	await expect(terminal).toBeFocused();
	expect(errors).toEqual([]);
});

test('#75 TERM-09/11 terminal find yields to the alternate screen and resets on buffer switches', async () => {
	test.skip(process.platform === 'win32', 'POSIX terminal fixture');
	await openSeededProject(page, path.join(work, 'project'));
	await openWorkbenchTab(page, 'terminal');
	await page.getByRole('button', {name: 'start terminal', exact: true}).click();
	const terminal = page.getByRole('textbox', {name: 'your terminal input'});
	await expect(terminal).toBeFocused();
	const view = page.locator('.terminal-view');
	const input = page.getByRole('searchbox', {name: 'find in terminal'});
	const findKey = process.platform === 'darwin' ? 'Meta+f' : 'Control+f';
	const fixture = path.join(work, 'alternate-screen.cjs');
	const enterAlternateScreen = () =>
		call('write', {projectId, data: `"${process.execPath}" "${fixture}"\r`});
	writeFileSync(
		fixture,
		`process.stdin.setRawMode(true);
		process.stdin.on('data', data => {
			if (data.includes(113)) {
				process.stdout.write('\\x1b[?1049l', () => process.exit());
			}
			if (data.includes(6)) process.stdout.write('alternate received Ctrl+F\\r\\n');
		});
		process.stdout.write('\\x1b[?1049h\\x1b[Halternate screen ready\\r\\n');`,
	);
	await call('write', {projectId, data: "printf 'normal screen marker\\n'\r"});
	await expect(view).toContainText('normal screen marker');
	await terminal.press(findKey);
	await input.fill('normal screen marker');
	await expect(
		view.locator('.xterm-find-result-decoration').first(),
	).toBeVisible();
	await enterAlternateScreen();
	await expect(view).toContainText('alternate screen ready');
	await expect(input).toHaveCount(0);
	await expect(view.locator('.xterm-find-result-decoration')).toHaveCount(0);
	await expect(terminal).toBeFocused();
	await terminal.press(findKey);
	if (process.platform !== 'darwin')
		await expect(view).toContainText('alternate received Ctrl+F');
	await expect(input).toHaveCount(0);
	await expect(
		page.getByRole('searchbox', {name: 'find in conversation'}),
	).toHaveCount(0);
	await terminal.press('q');
	await expect(view).not.toContainText('alternate screen ready');
	await expect(terminal).toBeFocused();
	await terminal.press(findKey);
	await expect(input).toBeFocused();
	await expect(input).toHaveValue('');
	await input.fill('alternate screen ready');
	await expect(
		page.getByRole('status').filter({hasText: 'terminal scrollback'}),
	).toHaveText('no matches in terminal scrollback');
	const toolbar = page.getByRole('button', {name: 'focus your terminal'});
	await toolbar.focus();
	await enterAlternateScreen();
	await expect(view).toContainText('alternate screen ready');
	await expect(input).toHaveCount(0);
	await expect(toolbar).toBeFocused();
	await call('write', {projectId, data: 'q'});
	await expect(view).not.toContainText('alternate screen ready');
	await expect(toolbar).toBeFocused();
});

test('#75 TERM-09 terminal find highlights the right cells after İ and treats punctuation literally', async () => {
	test.skip(process.platform === 'win32', 'POSIX terminal fixture');
	await openSeededProject(page, path.join(work, 'project'));
	await openWorkbenchTab(page, 'terminal');
	await page.getByRole('button', {name: 'start terminal', exact: true}).click();
	const terminal = page.getByRole('textbox', {name: 'your terminal input'});
	await expect(terminal).toBeFocused();
	const view = page.locator('.terminal-view');
	const marker = '.[x](y){2}^$+*?|\\';
	const fixture = path.join(work, 'unicode-search.cjs');
	writeFileSync(fixture, `console.log(${JSON.stringify(`İERROR ${marker}`)});`);
	await call('write', {
		projectId,
		data: `"${process.execPath}" "${fixture}"\r`,
	});
	await expect(view).toContainText(`İERROR ${marker}`);
	await terminal.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
	const input = page.getByRole('searchbox', {name: 'find in terminal'});
	const status = page
		.getByRole('status')
		.filter({hasText: 'terminal scrollback'});
	const decoration = view.locator('.xterm-find-result-decoration').first();
	await input.fill('error');
	await expect(status).toHaveText('1 of 1 · terminal scrollback');
	await expect(decoration).toBeVisible();
	const startColumn = () =>
		decoration.evaluate(element =>
			Math.round(
				Number.parseFloat(element.style.left) /
					(Number.parseFloat(element.style.width) / 5),
			),
		);
	await expect.poll(startColumn).toBe(1);
	await input.fill(marker);
	await expect(status).toHaveText('1 of 1 · terminal scrollback');
	await input.fill('err.r');
	await expect(status).toHaveText('no matches in terminal scrollback');
});

test('TERM-02/04/06/11 mounted terminal types, escapes, restarts, clears and stops without trapping focus', async () => {
	test.skip(
		process.platform === 'win32',
		'POSIX printf fixture; Windows UI acceptance is separate',
	);
	const errors: string[] = [];
	page.on('pageerror', error => errors.push(error.message));
	const step = async (name: string, action: () => Promise<void>) => {
		console.info('[terminal-ui]', name);
		await test.step(name, action);
	};
	const input = page.getByRole('textbox', {name: 'your terminal input'});
	await step('open project and terminal', async () => {
		await openSeededProject(page, path.join(work, 'project'));
		await openWorkbenchTab(page, 'terminal');
		expect(await call('get', {projectId})).toMatchObject({
			ok: true,
			value: {status: 'stopped'},
		});
	});
	await step('start terminal', async () => {
		const start = page.getByRole('button', {
			name: 'start terminal',
			exact: true,
		});
		await expect(start).toBeVisible();
		await expect(start).toBeEnabled();
		const inspected = await start.evaluate(button => {
			const rect = button.getBoundingClientRect();
			const hit = document.elementFromPoint(
				rect.x + rect.width / 2,
				rect.y + rect.height / 2,
			);
			return {
				hit: hit === button || (hit !== null && button.contains(hit)),
				inViewport: rect.top >= 0 && rect.bottom <= innerHeight,
			};
		});
		expect(inspected).toEqual({hit: true, inViewport: true});
		expect(
			await page.locator('.shell-conversation-footer').evaluate(footer => {
				const dock = document
					.querySelector('.terminal-panel')
					?.getBoundingClientRect();
				return (
					dock !== undefined &&
					footer.getBoundingClientRect().right <= dock.left + 1
				);
			}),
		).toBe(true);
		await start.click();
		await expect(input).toBeFocused();
		// Focus can arrive before the login shell is ready to accept input.
		await expect(page.locator('.terminal-view')).toContainText('$');
	});
	await step('type UTF-8', async () => {
		await page.keyboard.insertText(
			"printf '\\143\\141\\146\\303\\251 UI_READY\\n'",
		);
		await page.keyboard.press('Enter');
		await expect(page.locator('.terminal-view')).toContainText('café UI_READY');
	});
	await step('palette shortcut stays with the shell', async () => {
		await input.focus();
		await page.keyboard.press(
			process.platform === 'darwin' ? 'Meta+k' : 'Control+k',
		);
		await expect(page.locator('dialog[open]')).toHaveCount(0);
		await expect(input).toBeFocused();
	});
	await step(
		'ANSI colours are painted in both themes although the style policy blocks inline styles',
		async () => {
			await page.keyboard.insertText(
				"printf '\\033[31mRED_TEXT\\033[0m \\033[42mGREEN_BG\\033[0m \\033[38;2;91;147;245;48;2;28;32;49mRGB_TEST\\033[0m\\n'",
			);
			await page.keyboard.press('Enter');
			const view = page.locator('.terminal-view');
			const span = (text: string) =>
				view.locator('.xterm-rows').getByText(text, {exact: true});
			// Each element is named, so a failure says which one is absent.
			await expect(span('RED_TEXT')).toBeVisible();
			await expect(span('GREEN_BG')).toBeVisible();
			await expect(view.locator('.xterm-cursor')).toBeVisible();
			// The terminal theme maps ANSI red, ANSI green and the cursor to design tokens.
			const tokens = () =>
				page.evaluate(() => {
					const token = (name: string) => {
						const probe = document.createElement('span');
						probe.style.backgroundColor = `var(${name})`;
						document.body.append(probe);
						const colour = getComputedStyle(probe).backgroundColor;
						probe.remove();
						return colour;
					};
					return {
						rgb: 'rgb(91, 147, 245)',
						rgbBg: 'rgb(28, 32, 49)',
						red: token('--colors-error'),
						green: token('--colors-success'),
						cursor: token('--colors-on-surface'),
					};
				});
			const painted = () =>
				view.evaluate(root => {
					const style = (selector: string, text?: string) => {
						const found = [...root.querySelectorAll(selector)].find(
							element => text === undefined || element.textContent === text,
						);
						return found ? getComputedStyle(found) : null;
					};
					return {
						rgb: style('.xterm-rows span', 'RGB_TEST')?.color,
						rgbBg: style('.xterm-rows span', 'RGB_TEST')?.backgroundColor,
						red: style('.xterm-rows span', 'RED_TEXT')?.color,
						green: style('.xterm-rows span', 'GREEN_BG')?.backgroundColor,
						cursor: style('.xterm-cursor')?.backgroundColor,
					};
				});
			const expectTokens = async () => {
				const want = await tokens();
				await expect.poll(painted).toEqual(want);
			};
			await expectTokens();
			// A theme change makes xterm rewrite its own stylesheet, which the mirror must carry over.
			await page.evaluate(() =>
				document.documentElement.setAttribute('data-theme', 'light'),
			);
			await expectTokens();
			await page.evaluate(() =>
				document.documentElement.removeAttribute('data-theme'),
			);
			await expectTokens();
			// Every rule element xterm writes lives inside the terminal and is mirrored,
			// including the selection and scrollbar rules.
			const rules = await page.evaluate(() => ({
				outside: [...document.querySelectorAll('style')].filter(
					style => !style.closest('.terminal-view'),
				).length,
				mirrored: document.adoptedStyleSheets
					.map(sheet =>
						[...sheet.cssRules].map(rule => rule.cssText).join('\n'),
					)
					.join('\n'),
			}));
			expect(rules.outside).toBe(0);
			expect(rules.mirrored).toContain('.scrollbar > .slider');
			expect(rules.mirrored).toContain('xterm-selection');
		},
	);
	await step('keyboard escape and focus return', async () => {
		await expect(
			page.locator('.terminal-view .scrollbar.vertical > .slider'),
		).toHaveCSS('background-clip', 'padding-box');
		await page.emulateMedia({forcedColors: 'active'});
		await expect(page.locator('.terminal-view')).toHaveCSS(
			'outline-style',
			'solid',
		);
		await page.emulateMedia({forcedColors: 'none'});
		await input.press('Control+Shift+Tab');
		await expect(
			page.getByRole('button', {name: 'focus your terminal'}),
		).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(input).not.toBeFocused();
		await page.locator('.xterm-helper-textarea').focus();
		await expect(input).toBeFocused();
	});
	await step('screen-reader mode', async () => {
		await page.getByRole('button', {name: 'terminal options'}).click();
		await expect(
			page.getByRole('button', {name: 'Screen-reader mode off'}),
		).toHaveAttribute('aria-pressed', 'false');
		await page.getByRole('button', {name: 'Screen-reader mode off'}).click();
		await expect(
			page.getByRole('button', {name: 'Screen-reader mode on'}),
		).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('.xterm-accessibility')).toHaveCount(1);
		await expect(page.locator('.xterm-accessibility')).toContainText(
			'café UI_READY',
		);
		expect(await page.locator('.terminal-view').ariaSnapshot()).toContain(
			'café UI_READY',
		);
	});
	await step('clear terminal', async () => {
		await page.keyboard.press('Escape');
		await page.getByRole('button', {name: 'terminal options'}).click();
		await page.getByRole('button', {name: 'Clear output', exact: true}).click();
		await expect
			.poll(async () => {
				const state = await call('get', {projectId});
				return state.ok ? state.value.output : null;
			})
			.toBe('');
		await expect(page.locator('.terminal-view')).not.toContainText('UI_READY');
		await expect(page.locator('.terminal-options')).toBeHidden();
		await expect(
			page.getByRole('button', {name: 'terminal options'}),
		).toBeFocused();
	});
	await step('restart terminal', async () => {
		const before = await call('get', {projectId});
		if (!before.ok) throw new Error('No terminal before restart');
		await page.getByRole('button', {name: 'terminal options'}).click();
		await page.getByRole('button', {name: 'Restart terminal'}).click();
		await expect(input).toBeFocused();
		await expect
			.poll(async () => {
				const current = await call('get', {projectId});
				return (
					current.ok &&
					current.value.status === 'running' &&
					current.value.sequence > before.value.sequence &&
					current.value.output.length > 0
				);
			})
			.toBe(true);
		// Screen-reader mode uses key events, not insertText-only IME events.
		await page.keyboard.type(
			"printf '\\162\\145\\163\\164\\141\\162\\164\\145\\144\\n'",
		);
		await page.keyboard.press('Enter');
		await expect(page.locator('.terminal-view')).toContainText('restarted');
		const current = await call('get', {projectId});
		expect(current.ok && current.value.output.includes('restarted')).toBe(true);
		await expect(page.locator('.terminal-view')).not.toContainText('UI_READY');
	});
	await step('stop terminal', async () => {
		await page.getByRole('button', {name: 'terminal options'}).click();
		await page.getByRole('button', {name: 'stop', exact: true}).click();
		await expect
			.poll(async () => {
				const state = await call('get', {projectId});
				return state.ok ? state.value.status : null;
			})
			.toBe('stopped');
		await expect(page.locator('.terminal-view')).not.toContainText('restarted');
	});
	await step('close and reopen panel without starting', async () => {
		await page.getByRole('button', {name: 'close terminal panel'}).click();
		await expect(
			page.getByRole('button', {name: 'Toggle workbench', exact: true}),
		).toBeFocused();
		await expect(page.locator('.terminal-panel')).toHaveCount(0);
		await openWorkbenchTab(page, 'terminal');
		await expect(
			page.getByRole('button', {name: 'start terminal', exact: true}),
		).toBeEnabled();
		expect(await call('get', {projectId})).toMatchObject({
			ok: true,
			value: {status: 'stopped', output: ''},
		});
	});
	expect(errors).toEqual([]);
});

test('TERM-01 packaged asar worker loads its native addon and spawn helper without showing a window', async () => {
	test.skip(process.platform !== 'darwin', 'Local macOS packaged-worker proof');
	const workerPath = path.resolve(
		'release/mac-arm64/Nanocoder Desktop.app/Contents/Resources/app.asar/out/main/pty-worker.js',
	);
	test.skip(
		!existsSync(path.dirname(path.dirname(path.dirname(workerPath)))),
		'Run pnpm package:dir first',
	);
	const loaded = await app.evaluate(
		async ({utilityProcess}, {workerPath, root}) => {
			const worker = utilityProcess.fork(workerPath, [], {
				stdio: 'ignore',
				execArgv: [],
				env: {PATH: '/usr/bin:/bin'},
			});
			return new Promise<boolean>((resolve, reject) => {
				let pid: number | undefined;
				let completed = false;
				const finish = (success: boolean) => {
					if (completed) return;
					completed = true;
					clearTimeout(deadline);
					if (pid) {
						try {
							process.kill(pid, 'SIGKILL');
						} catch {}
					}
					worker.kill();
					if (success) resolve(true);
					else
						reject(
							new Error('The packaged PTY did not produce fixture output'),
						);
				};
				const deadline = setTimeout(() => finish(false), 5000);
				worker.once('spawn', () =>
					worker.postMessage({
						type: 'start',
						launch: {
							root,
							roots: [root],
							shell: {file: '/bin/sh', args: ['-i']},
							env: {PATH: '/usr/bin:/bin', TERM: 'xterm-256color'},
							cols: 80,
							rows: 24,
						},
					}),
				);
				worker.on(
					'message',
					(event: {type: string; pid?: number; data?: string}) => {
						if (event.type === 'ready') {
							pid = event.pid;
							worker.postMessage({
								type: 'write',
								data: "printf '\\120\\101\\103\\113\\101\\107\\105\\104\\137\\120\\124\\131\\137\\117\\113\\n'\r",
							});
						} else if (event.type === 'data') {
							if (event.data?.includes('PACKAGED_PTY_OK')) finish(true);
							else worker.postMessage({type: 'ack'});
						} else if (event.type === 'failed') finish(false);
					},
				);
				worker.once('exit', () => finish(false));
			});
		},
		{workerPath, root: path.join(work, 'project')},
	);
	expect(loaded).toBe(true);
});

test('TERM-01/04/07 built main hosts a real UTF-8 PTY and stop leaves no nested server', async () => {
	test.skip(
		process.platform === 'win32',
		'POSIX shell fixture; Windows tree coverage requires its PowerShell fixture',
	);
	expect(await call('start', {projectId})).toMatchObject({
		ok: true,
		value: {status: 'running'},
	});
	const server = path.join(work, 'server.cjs');
	writeFileSync(
		server,
		'process.on("SIGTERM",()=>{}); process.on("SIGHUP",()=>{}); require("node:net").createServer().listen(0,"127.0.0.1",()=>process.stdout.write("SERVER_PID="+process.pid+"\\n"));',
	);
	await call('write', {projectId, data: `"${process.execPath}" "${server}"\r`});
	let serverPid = 0;
	await expect
		.poll(async () => {
			const result = await call('get', {projectId});
			if (!result.ok) return false;
			const match = /SERVER_PID=(\d+)/u.exec(result.value.output);
			if (match) serverPid = Number(match[1]);
			return !!match;
		})
		.toBe(true);
	expect(() => process.kill(serverPid, 0)).not.toThrow();
	expect(await call('stop', {projectId})).toMatchObject({
		ok: true,
		value: {status: 'stopped', output: ''},
	});
	await expect
		.poll(() => {
			try {
				process.kill(serverPid, 0);
				return true;
			} catch {
				return false;
			}
		})
		.toBe(false);
	expect(await call('restart', {projectId})).toMatchObject({
		ok: true,
		value: {status: 'running'},
	});
	await call('write', {
		projectId,
		data: "printf '\\143\\141\\146\\303\\251 😀\\n'\r",
	});
	await expect
		.poll(async () => {
			const result = await call('get', {projectId});
			return result.ok && result.value.output.includes('café 😀');
		})
		.toBe(true);
});

test('TERM-07 output past the cap keeps the reader scrolled back', async () => {
	test.skip(
		process.platform === 'win32',
		'POSIX fixture; Windows UI acceptance is separate',
	);
	test.setTimeout(120_000);
	const script = path.join(work, 'chatty.cjs');
	writeFileSync(
		script,
		[
			'const line = n => "LINE " + n + " " + "x".repeat(40) + "\\n";',
			'let text = ""; for (let i = 0; i < 10500; ++i) text += line(i);',
			'process.stdout.write(text + "FIRST_DONE\\n");',
			'process.stdin.once("data", () => {',
			'  let more = ""; for (let i = 0; i < 300; ++i) more += "MORE " + i + "\\n";',
			'  process.stdout.write(more + "http://localhost:4321/\\n", () => process.exit(0));',
			'});',
		].join('\n'),
	);
	await openSeededProject(page, path.join(work, 'project'));
	await openWorkbenchTab(page, 'terminal');
	await page.getByRole('button', {name: 'start terminal', exact: true}).click();
	const view = page.locator('.terminal-view');
	const rows = view.locator('.xterm-rows');
	await expect(view).toContainText('$');
	await call('write', {
		projectId,
		data: `"${process.execPath}" "${script}"\r`,
	});
	await expect(rows).toContainText('FIRST_DONE', {timeout: 60_000});
	await view.hover();
	await page.mouse.wheel(0, -4_000);
	await expect(rows).not.toContainText('FIRST_DONE');
	const before = await rows.innerText();
	await call('write', {projectId, data: '\r'});
	await expect(
		page.getByRole('button', {name: 'Preview localhost:4321 in the browser'}),
	).toBeVisible();
	expect(await rows.innerText()).not.toContain('MORE');
	expect(await rows.innerText()).toBe(before);

	await page.locator('.xterm-helper-textarea').focus();
	const terminal = page.getByRole('textbox', {name: 'your terminal input'});
	await terminal.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
	const input = page.getByRole('searchbox', {name: 'find in terminal'});
	await expect(input).toBeFocused();
	await input.fill('FIRST_DONE');
	await expect(
		page.getByRole('search').filter({has: input}).getByRole('status'),
	).toHaveText('1 of 1 · terminal scrollback');
	await expect(rows).toContainText('FIRST_DONE');
	const findBar = page.getByRole('search').filter({has: input});
	await input.fill('LINE');
	await expect(findBar.locator('.find-bar-count')).toHaveText(
		/^(?:\d+\/)?1,000\+$/,
	);
	await input.press('Shift+Enter');
	await expect(findBar.locator('.find-bar-count')).toHaveText('1,000+');
	await expect(findBar.getByRole('status')).toHaveText(
		'at least 1,000 matches · terminal scrollback',
	);
	await input.press('Escape');
	await expect(terminal).toBeFocused();
});
