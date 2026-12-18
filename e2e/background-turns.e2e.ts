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
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {openFolderFromPalette} from './qa/open-folder';

// CHAT-22, DEC-46: a turn in another project keeps running, says so in the rail, and quitting
// never ends it silently.
const work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'nd-bg-')));
const fakeCli = path.join(work, 'nanocoder', 'dist', 'cli.js');
let app: ElectronApplication | undefined;
let page: Page;
const profiles = new Set<string>();

async function launch(
	env: Record<string, string> = {},
	profile = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-bg-profile-')),
	),
) {
	mkdirSync(path.dirname(fakeCli), {recursive: true});
	writeFileSync(
		path.join(work, 'nanocoder', 'package.json'),
		JSON.stringify({
			name: '@nanocollective/nanocoder',
			version: '9.9.9',
			type: 'module',
			bin: {nanocoder: 'dist/cli.js'},
		}),
	);
	copyFileSync('source/main/nanocoder/fixtures/fake-nanocoder.mjs', fakeCli);
	profiles.add(profile);
	app = await electron.launch({
		args: ['.', `--user-data-dir=${profile}`],
		env: qaEnvironment(
			{...process.env, ...env},
			{cliPath: fakeCli, nodePath: process.execPath},
		),
	});
	page = await app.firstWindow();
	// The id of every permission request and activity update the app is shown, through the real bridge.
	await page.evaluate(() => {
		const seen: string[] = [];
		const activity: Array<{
			projectId: string;
			status: string;
			sequence: number;
		}> = [];
		const state = window as unknown as {
			permissionIds: string[];
			activityEvents: typeof activity;
			desktop: DesktopApi;
		};
		state.permissionIds = seen;
		state.activityEvents = activity;
		state.desktop.onProjectEvent(event => {
			if (event.type === 'project-activity') {
				activity.push({
					projectId: event.projectId,
					status: event.status,
					sequence: event.sequence,
				});
				return;
			}
			if (event.type !== 'turn') return;
			for (const item of event.events)
				if (item.type === 'permission') seen.push(item.request.id);
		});
	});
	return profile;
}

test.afterEach(async () => {
	await app?.close().catch(() => undefined);
	app = undefined;
});

test.afterAll(() => {
	for (const profile of profiles)
		rmSync(profile, {recursive: true, force: true});
	rmSync(work, {recursive: true, force: true});
});

function project(name: string): string {
	const dir = path.join(work, name);
	mkdirSync(dir, {recursive: true});
	return dir;
}

async function openFolder(folder: string) {
	await app?.evaluate(({dialog}, picked) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [picked],
		})) as typeof dialog.showOpenDialog;
		// The trust prompt: the first button trusts the folder.
		dialog.showMessageBox = (async () => ({
			response: 1,
			checkboxChecked: false,
		})) as typeof dialog.showMessageBox;
	}, folder);
	await openFolderFromPalette(page, folder);
}

async function startTurn() {
	await page.getByRole('textbox', {name: 'message', exact: true}).fill('go');
	await page.getByRole('button', {name: 'send', exact: true}).click();
	await expect(
		page.getByRole('region', {name: 'Permission request'}),
	).toBeVisible();
}

const rail = () =>
	page.getByRole('region', {name: 'projects in the background'});

test('CHAT-22 a turn waiting for approval in another project is marked in the rail, stays unanswered, and the marker opens it', async () => {
	await launch();
	await openFolder(project('alpha-project'));
	await startTurn();
	// The thread's own state still arrives while activity events are published beside it.
	const selected = page.locator('.thread-row[data-selected="true"]');
	await expect(selected.getByRole('button')).toHaveAccessibleName(
		`${await selected.locator('.thread-title').innerText()} · approval required`,
	);
	await openFolder(project('beta-project'));
	const marker = rail().getByRole('button', {
		name: 'alpha-project · needs approval · open',
	});
	await expect(marker).toBeVisible();
	await expect(rail()).toContainText('in the background');
	// The new project has no request of its own, and nothing was answered for the old one.
	await expect(
		page.getByRole('region', {name: 'Permission request'}),
	).toHaveCount(0);
	await marker.click();
	await expect(
		page.getByRole('region', {name: 'Permission request'}),
	).toContainText('execute_bash: echo hi');
	await expect(rail()).toHaveCount(0);
});

test('CHAT-22 a turn that finishes in the background leaves a finished marker, and says so once', async () => {
	await launch();
	await openFolder(project('alpha-finish'));
	await startTurn();
	const owner = await page.evaluate(async () => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		const ui = await desktop.getUiState({});
		return ui.ok
			? {projectId: ui.value.activeProjectId, threadId: ui.value.activeThreadId}
			: null;
	});
	expect(owner?.projectId).toBeTruthy();
	await openFolder(project('beta-finish'));
	await expect(
		rail().getByRole('button', {name: 'alpha-finish · needs approval · open'}),
	).toBeVisible();
	// The user answers from the bridge while looking at the other project.
	const answered = await page.evaluate(async owner => {
		const {desktop, permissionIds} = window as unknown as {
			desktop: DesktopApi;
			permissionIds: string[];
		};
		return desktop.answerThreadPermission({
			projectId: owner?.projectId,
			threadId: owner?.threadId,
			requestId: permissionIds.at(-1),
			optionId: 'allow',
		} as never);
	}, owner);
	expect(answered.ok).toBe(true);
	const finished = rail().getByRole('button', {
		name: 'alpha-finish · finished · open',
	});
	await expect(finished).toBeVisible();
	await expect(page.getByText('alpha-finish finished')).toBeVisible();
	await finished.click();
	await expect(rail()).toHaveCount(0);
});

async function stubQuitQuestion(response: number) {
	await app?.evaluate(({dialog}, answer) => {
		const state = globalThis as {exitQuestions?: unknown[]};
		state.exitQuestions = [];
		dialog.showMessageBox = (async (...args: unknown[]) => {
			state.exitQuestions?.push(args.at(-1));
			return {response: answer, checkboxChecked: false};
		}) as typeof dialog.showMessageBox;
	}, response);
}

const quitQuestions = () =>
	app?.evaluate(
		() =>
			(globalThis as {exitQuestions?: Array<{message: string; detail: string}>})
				.exitQuestions ?? [],
	) ?? Promise.resolve([]);

// Answers the first question with the first value, and so on. Any later question keeps working.
async function stubQuitAnswers(...answers: number[]) {
	await app?.evaluate(({dialog}, list) => {
		const state = globalThis as {exitQuestions?: unknown[]};
		state.exitQuestions = [];
		dialog.showMessageBox = (async (...args: unknown[]) => {
			const index = state.exitQuestions?.length ?? 0;
			state.exitQuestions?.push(args.at(-1));
			return {response: list[index] ?? 0, checkboxChecked: false};
		}) as typeof dialog.showMessageBox;
	}, answers);
}

const closeWindow = () =>
	app
		?.evaluate(({BrowserWindow}) => {
			BrowserWindow.getAllWindows()[0]?.close();
		})
		.catch(() => undefined);

const quit = () =>
	app
		?.evaluate(({app: electronApp}) => {
			electronApp.quit();
		})
		.catch(() => undefined);

test('CHAT-22 quitting with an unfinished turn asks first, keeps working when told to, and ends it only when told to', async () => {
	const profile = await launch({NANOCODER_E2E_EXIT_PROMPT: '1'});
	await openFolder(project('alpha-quit'));
	await startTurn();
	await stubQuitQuestion(0);
	await quit();
	await expect.poll(async () => (await quitQuestions()).length).toBe(1);
	expect((await quitQuestions())[0].message).toBe(
		'alpha-quit still has a turn that is running or waiting for you.',
	);
	// Still there, with its request still waiting.
	await expect(
		page.getByRole('region', {name: 'Permission request'}),
	).toBeVisible();
	await stubQuitQuestion(2);
	const closed = app?.waitForEvent('close');
	await quit();
	await closed;
	app = undefined;
	await launch({}, profile);
	await expect(
		page.getByRole('button', {name: /go.*interrupted/i}),
	).toBeVisible();
});

test('CHAT-22 keep working preserves unsent text and the quit warning follows the composer', async () => {
	await launch({NANOCODER_E2E_EXIT_PROMPT: '1'});
	const folder = project('unsent-quit');
	writeFileSync(path.join(folder, '.fake-nanocoder'), 'wait-for-cancel');
	await openFolder(folder);
	const input = page.getByRole('textbox', {name: 'message', exact: true});
	const chip = page.getByRole('region', {name: 'queued follow-up'});
	const draft = 'Private draft';
	const followUp = 'Private follow-up';
	await input.fill('Start a turn');
	await input.press('Enter');
	await expect(page.getByText('Working on it.', {exact: true})).toBeVisible();
	const check = async (hasDraft: boolean, hasFollowUp: boolean) => {
		await stubQuitQuestion(0);
		await quit();
		await expect.poll(async () => (await quitQuestions()).length).toBe(1);
		const [question] = await quitQuestions();
		expect(JSON.stringify(question)).not.toContain('Private');
		expect(question.detail.includes('unsent drafts')).toBe(hasDraft);
		expect(question.detail.includes('follow-ups')).toBe(hasFollowUp);
		await expect(input).toHaveValue(hasDraft ? draft : '');
		if (hasFollowUp) await expect(chip).toContainText(followUp);
		else await expect(chip).toHaveCount(0);
	};
	try {
		await check(false, false);
		await input.fill(draft);
		await check(true, false);
		await input.fill(followUp);
		await input.press('Enter');
		await expect(input).toHaveValue('');
		await check(false, true);
		await input.fill(draft);
		await check(true, true);
		await input.fill('');
		await chip.getByRole('button', {name: 'remove queued follow-up'}).click();
		await expect(chip).toHaveCount(0);
		await check(false, false);
	} finally {
		await stubQuitQuestion(2);
	}
});

test('CHAT-22 choosing Cancel it and leave during a running prompt persists interrupted on relaunch', async () => {
	const profile = await launch({NANOCODER_E2E_EXIT_PROMPT: '1'});
	const folder = project('running-quit');
	writeFileSync(path.join(folder, '.fake-nanocoder'), 'wait-for-cancel');
	await openFolder(folder);
	const input = page.getByRole('textbox', {name: 'message', exact: true});
	await input.fill('Wait for the handoff');
	await input.press('Enter');
	await expect(page.getByRole('button', {name: 'cancel turn'})).toBeVisible();
	// Cancel is also available during session setup. Quit once the agent has the prompt.
	await expect(
		page
			.getByRole('list', {name: 'Conversation'})
			.getByText('Working on it.', {exact: true}),
	).toBeVisible();
	await stubQuitQuestion(2);
	const closed = app?.waitForEvent('close');
	await quit();
	await closed;
	app = undefined;

	await launch({}, profile);
	const interrupted = page.getByRole('button', {
		name: /Wait for the handoff.*interrupted/i,
	});
	await expect(interrupted).toBeVisible();
	await interrupted.click();
	await expect(
		page.getByRole('textbox', {name: 'message', exact: true}),
	).toBeEnabled();
});

test('CHAT-22 waiting before quitting lets the turn finish, then the app quits by itself', async () => {
	await launch({NANOCODER_E2E_EXIT_PROMPT: '1'});
	await openFolder(project('alpha-wait'));
	await startTurn();
	await stubQuitQuestion(1);
	await quit();
	await expect.poll(async () => (await quitQuestions()).length).toBe(1);
	await expect(
		page.getByRole('region', {name: 'Permission request'}),
	).toBeVisible();
	const approval = page.getByRole('alertdialog');
	await approval.getByRole('radio', {name: 'Allow', exact: true}).check();
	const confirm = approval.getByRole('button', {name: 'Confirm', exact: true});
	await expect(confirm).toBeEnabled();
	const closed = app?.waitForEvent('close');
	// The app can exit before Playwright finishes the key-up phase of a press.
	await confirm.focus();
	await page.keyboard.down('Enter');
	await closed;
	app = undefined;
});

test('CHAT-22 closing the window with an unfinished turn asks first, keeps it when told to, and does not ask again on the way out', async () => {
	await launch({NANOCODER_E2E_EXIT_PROMPT: '1'});
	await openFolder(project('alpha-close'));
	await startTurn();
	await stubQuitAnswers(0, 2);
	await closeWindow();
	await expect.poll(async () => (await quitQuestions()).length).toBe(1);
	// The window is still open and its request is still waiting.
	expect(page.isClosed()).toBe(false);
	await expect(
		page.getByRole('region', {name: 'Permission request'}),
	).toBeVisible();
	const windowClosed = page.waitForEvent('close');
	// On Windows and Linux the app quits behind the last window. A second question would be
	// answered with keep working and stop that, so the app closing proves it was not asked.
	const appClosed =
		process.platform === 'darwin' ? undefined : app?.waitForEvent('close');
	await closeWindow();
	await windowClosed;
	if (appClosed) {
		await appClosed;
		app = undefined;
	} else {
		expect((await quitQuestions()).length).toBe(2);
	}
});

const activityStatuses = (projectId: string) =>
	page.evaluate(id => {
		const state = window as unknown as {
			activityEvents: Array<{projectId: string; status: string}>;
		};
		return state.activityEvents
			.filter(item => item.projectId === id)
			.map(item => item.status);
	}, projectId);

const currentUi = () =>
	page.evaluate(async () => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		const ui = await desktop.getUiState({});
		return ui.ok
			? {
					projectId: ui.value.activeProjectId,
					threadId: ui.value.activeThreadId,
				}
			: null;
	});

test('CHAT-22 an unfocused active project keeps background chrome clean, preserves draft on focus and suppresses native notifications in hidden runs', async () => {
	test.skip(
		process.env.NANOCODER_E2E_VISIBLE === '1',
		'Manual visible QA opt-in',
	);
	await launch();
	await app?.evaluate(({Notification}) => {
		const state = globalThis as {nativeNotificationsShown?: number};
		state.nativeNotificationsShown = 0;
		const original = Notification.prototype.show;
		Notification.prototype.show = function show(...args) {
			state.nativeNotificationsShown =
				(state.nativeNotificationsShown ?? 0) + 1;
			return original.apply(this, args);
		};
	});
	await openFolder(project('alpha-active-unfocused'));
	await startTurn();
	const active = await currentUi();
	expect(active?.projectId).toBeTruthy();
	const projectId = active?.projectId ?? '';
	await expect
		.poll(() => activityStatuses(projectId))
		.toEqual(['running', 'needs-approval']);
	// The viewed project never duplicates into the background rail or background toasts.
	await expect(rail()).toHaveCount(0);
	await expect(
		page.getByText('alpha-active-unfocused needs approval'),
	).toHaveCount(0);

	await page
		.getByRole('region', {name: 'Permission request'})
		.getByRole('radio', {name: 'Allow'})
		.press('1');
	await expect(page.getByText('Tool ran.')).toBeVisible();
	await expect
		.poll(() => activityStatuses(projectId))
		.toEqual(['running', 'needs-approval', 'running', 'idle']);
	await expect(rail()).toHaveCount(0);
	await expect(page.getByText('alpha-active-unfocused finished')).toHaveCount(
		0,
	);

	// Refocusing keeps the selected thread and composer draft intact.
	const composer = page.getByRole('textbox', {name: 'message', exact: true});
	await composer.fill('keep this draft across focus');
	await app?.evaluate(({BrowserWindow}) => {
		BrowserWindow.getAllWindows()[0]?.emit('focus');
	});
	expect((await currentUi())?.threadId).toBe(active?.threadId);
	await expect(composer).toHaveValue('keep this draft across focus');

	// Switching to another project never surfaces the previous active project as a background completion.
	const failDir = project('beta-active-fail');
	writeFileSync(path.join(failDir, '.fake-nanocoder'), 'prompt-error');
	await openFolder(failDir);
	const failedProject = (await currentUi())?.projectId ?? '';
	expect(failedProject).toBeTruthy();
	await expect(rail()).toHaveCount(0);
	await expect(page.getByText('alpha-active-unfocused finished')).toHaveCount(
		0,
	);
	await expect
		.poll(() => activityStatuses(projectId))
		.toEqual(['running', 'needs-approval', 'running', 'idle']);
	await page.getByRole('textbox', {name: 'message', exact: true}).fill('go');
	await page.getByRole('button', {name: 'send', exact: true}).click();
	await expect
		.poll(() => activityStatuses(failedProject))
		.toEqual(['running', 'idle']);
	await expect(rail()).toHaveCount(0);
	await app?.evaluate(({BrowserWindow}) => {
		BrowserWindow.getAllWindows()[0]?.emit('focus');
	});

	// Hidden end-to-end runs never raise native operating system notifications.
	const nativeCount = await app?.evaluate(
		() =>
			(globalThis as {nativeNotificationsShown?: number})
				.nativeNotificationsShown ?? 0,
	);
	expect(nativeCount).toBe(0);
});

test('CHAT-22 a focused active project records no finished attention when its turn completes', async () => {
	await launch();
	await openFolder(project('alpha-active-focused'));
	const active = await currentUi();
	const projectId = active?.projectId ?? '';
	expect(projectId).toBeTruthy();
	await app?.evaluate(({BrowserWindow}) => {
		const win = BrowserWindow.getAllWindows()[0];
		if (win) win.isFocused = () => true;
	});
	await startTurn();
	await page
		.getByRole('region', {name: 'Permission request'})
		.getByRole('radio', {name: 'Allow'})
		.press('1');
	await expect(page.getByText('Tool ran.')).toBeVisible();
	await expect
		.poll(() => activityStatuses(projectId))
		.toEqual(['running', 'needs-approval', 'running', 'idle']);
});
