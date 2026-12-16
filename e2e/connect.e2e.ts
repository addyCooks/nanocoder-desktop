import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
	type ElectronApplication,
	expect,
	type Locator,
	type Page,
	test,
} from '@playwright/test';
import type {DesktopApi} from '@/shared/desktop-api';
import type {ProjectEvent} from '@/shared/ipc';
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {createDraftThread} from './qa/new-thread';
import {openFolderFromPalette, startFolderFromPalette} from './qa/open-folder';
import {openRuntimeSettings, runtimePanel} from './qa/runtime-settings';
import {turnEnded} from './qa/turn-state';

const work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'nd-e2e-')));
const fakeCli = path.join(work, 'nanocoder', 'dist', 'cli.js');
let app: ElectronApplication;
let page: Page;

function project(name: string, mode?: string): string {
	const dir = path.join(work, name);
	mkdirSync(dir);
	if (mode) writeFileSync(path.join(dir, '.fake-nanocoder'), mode);
	return dir;
}

interface Prompt {
	title?: string;
	message?: string;
	detail?: string;
}

// Stubs both native dialogs: the folder picker, and the trust prompt with the given button.
async function openFolder(
	folder: string,
	trustButton = 1,
	result: 'opened' | 'refused' | {alert: string} = 'opened',
): Promise<void> {
	await app.evaluate(
		({dialog}, [picked, button]) => {
			const state = globalThis as {trustPrompts?: unknown[]};
			state.trustPrompts = [];
			dialog.showOpenDialog = (async () => ({
				canceled: false,
				filePaths: [picked],
			})) as typeof dialog.showOpenDialog;
			dialog.showMessageBox = (async (...args: unknown[]) => {
				state.trustPrompts?.push(args.at(-1));
				return {response: button, checkboxChecked: false};
			}) as typeof dialog.showMessageBox;
		},
		[folder, trustButton] as const,
	);
	await openFolderFromPalette(page, folder, result);
}

const trustPrompts = () =>
	app.evaluate(
		() => (globalThis as {trustPrompts?: Prompt[]}).trustPrompts ?? [],
	);

test.beforeAll(async () => {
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
	app = await electron.launch({
		args: ['.', `--user-data-dir=${path.join(work, 'profile')}`],
		env: qaEnvironment(process.env, {
			cliPath: fakeCli,
			nodePath: process.execPath,
		}),
	});
	page = await app.firstWindow();
	// Records the id of every permission request the app is shown, through the real bridge.
	await page.evaluate(() => {
		const seen: string[] = [];
		const state = window as unknown as {
			permissionIds: string[];
			desktop: DesktopApi;
		};
		state.permissionIds = seen;
		state.desktop.onProjectEvent(event => {
			if (event.type !== 'turn') return;
			for (const item of event.events)
				if (item.type === 'permission') seen.push(item.request.id);
		});
	});
});

test.afterAll(async () => {
	await app.close();
	rmSync(work, {recursive: true, force: true});
});

function setupDialog() {
	return runtimePanel(page);
}

function capabilitiesDialog() {
	return page.getByRole('dialog', {name: 'capabilities, with reasons'});
}

async function showSetup() {
	if (!(await setupDialog().isVisible())) await openRuntimeSettings(page);
	await expect(setupDialog()).toBeVisible();
}

async function closeSetup() {
	await page.keyboard.press('Escape');
	await expect(setupDialog()).toBeHidden();
}

async function showCapabilities() {
	await showSetup();
	await setupDialog()
		.getByRole('button', {name: 'capabilities', exact: true})
		.click();
	await expect(capabilitiesDialog()).toBeVisible();
}

const minimumReasons: Record<string, string> = {
	'session resume': 'Nanocoder did not advertise session/resume.',
	'session close': 'Nanocoder did not advertise session/close.',
	'session delete': 'Nanocoder did not advertise session/delete.',
	'session list': 'Nanocoder did not advertise session/list.',
	'session rename':
		'Nanocoder did not confirm the renameSession extension with a safe probe.',
	'tool timeline':
		'Nanocoder did not confirm the timeline/list extension with a safe probe; tool locations remain available.',
	'exact agent changes':
		'Nanocoder did not confirm the timeline/read extension with a safe probe; the review shows every change in a file.',
	'child run tree':
		'Nanocoder does not yet offer a verified child-event projection; subagents remain tool cards.',
};

// The model row copy depends on session state; these are main's exact copies.
const modelReasonBeforeReconnect =
	'available after the first message: Nanocoder supplies model options after a session exists';
const modelReasonAfterReconnect =
	'model options changed; wait for a prepared session';

// Every row is disabled for the minimum build; the model row copy is dynamic.
async function expectMinimumReasons(features: Locator) {
	const rows = features.locator('.capability-row');
	await expect(rows).toHaveCount(9);
	for (const row of await rows.all()) {
		await expect(row.locator('span').first()).toHaveText('○');
		const label =
			(await row.locator('.capability-label').textContent())?.trim() ?? '';
		const reason =
			(await row.locator('.capability-reason').textContent())?.trim() ?? '';
		expect(reason).not.toBe('available');
		if (label === 'model + mode offers') expect(reason).not.toBe('');
		else expect(reason).toBe(minimumReasons[label]);
	}
}

async function reasonsByLabel(
	features: Locator,
): Promise<Record<string, string>> {
	const entries = await Promise.all(
		(await features.locator('.capability-row').all()).map(async row => [
			(await row.locator('.capability-label').textContent())?.trim() ?? '',
			(await row.locator('.capability-reason').textContent())?.trim() ?? '',
		]),
	);
	return Object.fromEntries(entries);
}

async function expectConnectedAgent(root: string) {
	await showSetup();
	const rows = setupDialog().locator('.runtime-rows');
	await expect(rows).toContainText(root);
	await expect(rows).toContainText('✓ ACP connected');
	await closeSetup();
}

test('shows the Nanocoder it will launch', async () => {
	await showSetup();
	await expect(setupDialog().locator('.runtime-rows')).toContainText('9.9.9');
	await expect(setupDialog().locator('.runtime-rows')).toContainText(fakeCli);
	await closeSetup();
});

interface Bridge {
	prompt(text: unknown): Promise<{ok: boolean; error?: {code: string}}>;
	answer(
		id: unknown,
		optionId: unknown,
	): Promise<{ok: boolean; error?: {code: string}}>;
}

const bridge = <K extends keyof Bridge>(
	method: K,
	...args: Parameters<Bridge[K]>
) =>
	page.evaluate(
		async ([name, values]) => {
			const {desktop} = window as unknown as {desktop: DesktopApi};
			const ui = await desktop.getUiState({});
			const owner = {
				projectId:
					(ui.ok && ui.value.activeProjectId) ||
					'11111111-1111-4111-8111-111111111111',
				threadId:
					(ui.ok && ui.value.activeThreadId) ||
					'22222222-2222-4222-8222-222222222222',
			};
			return name === 'prompt'
				? desktop.promptThread({...owner, text: values[0]} as never)
				: desktop.answerThreadPermission({
						...owner,
						requestId: values[0],
						optionId: values[1],
					} as never);
		},
		[method, args] as const,
	) as ReturnType<Bridge[K]>;

test('refuses a prompt before any project is open', async () => {
	const result = await bridge('prompt', 'Hello');
	expect(result.ok).toBe(false);
	expect(result.error?.code).toBe('NOT_FOUND');
});

test('initialises a trusted folder without eagerly creating a session or asking', async () => {
	const root = project('trusted');
	await openFolder(root);
	await expectConnectedAgent(root);
	await showCapabilities();
	const agent = capabilitiesDialog().getByRole('region', {
		name: 'connected agent',
	});
	await expect(agent).toContainText(
		'connected to nanocoder 9.9.9 over ACP protocol version 1',
	);
	await expect(agent).not.toContainText('session fake-session');
	await expect(
		capabilitiesDialog().locator('.capability-row', {
			hasText: 'session resume',
		}),
	).toContainText('available');
	await page.keyboard.press('Escape');
	await expect(capabilitiesDialog()).toBeHidden();
	expect(await trustPrompts()).toEqual([]);
});

test("asks with Nanocoder's reason, and shows its message when the user says no", async () => {
	const root = project('refused', 'untrusted');
	await openFolder(root, 1, 'refused');
	const [prompt] = await trustPrompts();
	expect(prompt.title).toBe('trust this project folder?');
	// The home folder is redacted to ~, and on Windows the temp folder sits inside it.
	expect(prompt.message).toMatch(/^Directory /);
	expect(prompt.message).toContain(
		`${path.sep}${path.basename(root)} is not trusted.`,
	);
	const alert = page.getByRole('alert');
	await expect(alert).toContainText('not opened. Directory');
	await expect(alert).toContainText('is not trusted.');
	await expect(alert).not.toContainText('--trust-directory');
	await expect(alert).not.toContainText('NANOCODER_TRUST_DIRECTORY');
	expect(existsSync(path.join(root, '.fake-trusted'))).toBe(false);
});

test('trusts the folder through Nanocoder when the user agrees, then opens it', async () => {
	const root = project('accepted', 'untrusted');
	await openFolder(root, 0);
	expect(await trustPrompts()).toHaveLength(1);
	expect(existsSync(path.join(root, '.fake-trusted'))).toBe(true);
	await expectConnectedAgent(root);
	await expect(page.getByRole('alert')).toHaveCount(0);
});

test('reports a second refusal without asking again', async () => {
	await openFolder(project('stubborn', 'refuse'), 0, 'refused');
	expect(await trustPrompts()).toHaveLength(1);
	const alert = page.getByRole('alert');
	await expect(alert).toContainText('is not trusted');
	await expect(alert).not.toContainText('unrelated warning');
});

async function sendMessage(): Promise<void> {
	await page.getByLabel('Message').fill('Run the command');
	await page.getByRole('button', {name: 'Send'}).click();
}

async function startTurn(name: string, mode?: string): Promise<void> {
	await openFolder(project(name, mode));
	await sendMessage();
}

const permissionIds = () =>
	page.evaluate(
		() => (window as unknown as {permissionIds: string[]}).permissionIds,
	);

const cards = () => page.getByRole('region', {name: 'Permission request'});

test("shows the permission request with Nanocoder's options and waits for the user", async () => {
	await startTurn('wait');
	const card = page.getByRole('region', {name: 'Permission request'});
	await expect(card).toContainText('execute_bash: echo hi');
	await expect(card.getByRole('radio')).toHaveCount(2);
	await expect(card.getByRole('radio').first()).toHaveAccessibleName('Allow');
	await expect(card.getByRole('radio').last()).toHaveAccessibleName('Deny');
	await expect(card.getByRole('button', {name: 'Confirm'})).toBeDisabled();
	await card.getByRole('radio', {name: 'Deny'}).check();
	await page.getByRole('button', {name: 'Show saved draft'}).click();
	const queue = page.getByRole('button', {
		name: 'queue follow-up',
		exact: true,
	});
	await expect(queue).toBeDisabled();
	await page
		.getByRole('textbox', {name: 'message', exact: true})
		.fill('Unsent follow-up');
	await expect(queue).toBeEnabled();
	await expect(
		page.getByRole('button', {name: 'send', exact: true}),
	).toHaveCount(0);
	// Selecting an offered option leaves the turn waiting for confirmation.
	await expect(card.getByRole('radio', {name: 'Deny'})).toBeChecked();
	await expect(page.locator('[data-stop-reason]')).toHaveCount(0);
	await card.getByRole('button', {name: 'Confirm'}).click();
	await expect(turnEnded(page)).toBeVisible();
	await expect(page.getByRole('list', {name: 'Conversation'})).toContainText(
		'Tool denied.',
	);
});

test('allow once: the tool runs and the turn ends', async () => {
	await startTurn('allow-once');
	await page
		.getByRole('region', {name: 'Permission request'})
		.getByRole('radio', {name: 'Allow'})
		.press('1');

	const conversation = page.getByRole('list', {name: 'Conversation'});
	await expect(conversation.locator('.gate-message-user')).toContainText(
		'Run the command',
	);
	await expect(
		conversation.locator('.gate-message-agent').first(),
	).toContainText('Working on it.');
	await expect(conversation.locator('.stream-author').first()).toHaveText(
		/^\d{1,2}:\d{2} [AP]M$/,
	);
	const tool = conversation.locator('.gate-message-tool');
	await expect(tool.locator('.stream-tool-name')).toHaveText(
		'execute_bash: echo hi',
	);
	await expect(tool.getByText('completed', {exact: true})).toHaveCount(1);
	await expect(conversation).toContainText('Tool ran.');
	await expect(turnEnded(page)).toBeVisible();
	await expect(
		page.getByRole('region', {name: 'Permission request'}),
	).toHaveCount(0);
});

test('reject once: the tool is marked failed and the turn goes on', async () => {
	await startTurn('reject-once');
	await page
		.getByRole('region', {name: 'Permission request'})
		.getByRole('radio', {name: 'Deny'})
		.press('2');

	const conversation = page.getByRole('list', {name: 'Conversation'});
	const tool = conversation.locator('.gate-message-tool');
	await expect(tool.locator('.stream-tool-name')).toHaveText(
		'execute_bash: echo hi',
	);
	await expect(tool.getByText('failed', {exact: true})).toHaveCount(1);
	await expect(conversation).toContainText('Tool denied.');
	await expect(turnEnded(page)).toBeVisible();
	// Nanocoder confirms the mode set when the session opened (nanocoder#1912); that adds no line to the stream.
	await expect(
		page.locator('.stream-session', {hasText: 'reported mode'}),
	).toHaveCount(0);
});

test('a mode Nanocoder reports during a turn is shown once, as reported mode', async () => {
	await startTurn('mode-report', 'mode-report');
	const conversation = page.getByRole('list', {name: 'Conversation'});
	await expect(conversation).toContainText('Mode reported.');
	await expect(
		page.locator('.stream-session', {hasText: 'reported mode'}),
	).toHaveText('reported mode: plan');
});

test('only an option Nanocoder offered can answer a waiting request', async () => {
	await startTurn('refusals');
	await expect(cards()).toBeVisible();
	const live = (await permissionIds()).at(-1) ?? '';
	expect(live).toMatch(/^permission-\d+$/);

	// The live request, with an option Nanocoder did not offer: refused, and still waiting.
	const unoffered = await bridge('answer', live, 'allow_always');
	expect(unoffered.ok).toBe(false);
	expect(unoffered.error?.code).toBe('DENIED');
	await expect(cards()).toBeVisible();

	// A request that was never issued, and a malformed call.
	const unknown = await bridge('answer', 'permission-9999', 'allow');
	const malformed = await bridge('answer', 1, ['allow']);
	expect(unknown.error?.code).toBe('DENIED');
	expect(malformed.error?.code).toBe('VALIDATION');
	await expect(cards()).toBeVisible();

	// The same live request still accepts an option it offered.
	const offered = await bridge('answer', live, 'allow');
	expect(offered.ok).toBe(true);
	await expect(turnEnded(page)).toBeVisible();
});

test('shows every waiting request, so none is left unanswerable', async () => {
	await startTurn('two-requests', 'two-tools');
	// The fixture starts its reply before it asks for the two permissions.
	await page
		.getByRole('list', {name: 'Conversation'})
		.getByText('Working on it.', {exact: true})
		.waitFor();
	await expect(page.getByText('1 more request', {exact: true})).toBeVisible();
	await expect(cards().first()).toContainText('execute_bash: echo call_1');
	await page.getByText('1 more request', {exact: true}).click();
	await page.getByRole('button', {name: /call_2/}).click();
	await expect(cards()).toContainText('execute_bash: echo call_2');

	await cards().last().getByRole('radio', {name: 'Deny'}).press('2');
	await expect(cards()).toHaveCount(1);
	await expect(cards().first()).toContainText('echo call_1');
	await expect(page.locator('[data-stop-reason]')).toHaveCount(0);

	await cards().first().getByRole('radio', {name: 'Allow'}).press('1');
	await expect(turnEnded(page)).toBeVisible();
	await expect(page.getByRole('list', {name: 'Conversation'})).toContainText(
		'Both answered.',
	);
	await expect(cards()).toHaveCount(0);
});

test('opening another project is not blocked by a turn left open', async () => {
	await startTurn('left-open');
	await expect(cards()).toBeVisible();

	await openFolder(project('next-project'));
	await expect(cards()).toHaveCount(0);
	await sendMessage();

	await expect(cards()).toBeVisible();
	await expect(page.getByText('already working')).toHaveCount(0);
	await cards().getByRole('radio', {name: 'Allow'}).press('1');
	await expect(turnEnded(page)).toBeVisible();
});

test('validates a prompt', async () => {
	const empty = await bridge('prompt', '   ');
	const wrongType = await bridge('prompt', {text: 'x'});
	expect(empty.error?.code).toBe('VALIDATION');
	expect(wrongType.error?.code).toBe('VALIDATION');
});

test('conversation and tool text never enters the desktop database', async () => {
	await openFolder(project('privacy'));
	const marker = 'fixture-private-prompt-not-for-storage';
	await page
		.getByLabel('Message')
		.fill(`synthetic bounded title ${'x'.repeat(80)} ${marker}`);
	await page.getByRole('button', {name: 'Send'}).click();
	await cards().getByRole('radio', {name: 'Allow'}).press('1');
	await expect(turnEnded(page)).toBeVisible();
	await expect(page.getByRole('list', {name: 'Conversation'})).toContainText(
		marker,
	);
	const profile = path.join(work, 'profile');
	const files = readdirSync(profile).filter(name =>
		/^desktop\.sqlite(?:-(?:wal|shm))?$/.test(name),
	);
	expect(files).toContain('desktop.sqlite');
	for (const name of files) {
		const bytes = readFileSync(path.join(profile, name));
		for (const text of [
			marker,
			'Working on it.',
			'execute_bash: echo hi',
			'Tool ran.',
		]) {
			expect(bytes.includes(text)).toBe(false);
		}
	}
});

test('two project processes keep simultaneous turns, events and approvals separate', async () => {
	await page.evaluate(() => {
		const state = window as unknown as {
			desktop: DesktopApi;
			scopedEvents: ProjectEvent[];
		};
		state.scopedEvents = [];
		state.desktop.onProjectEvent(event => state.scopedEvents.push(event));
	});
	const first = project('concurrent-a');
	const second = project('concurrent-b');
	await openFolder(first);
	await page.getByLabel('Message').fill('First project only');
	await page.getByRole('button', {name: 'Send'}).click();
	await expect(cards()).toBeVisible();
	const firstPermission = (await permissionIds()).at(-1) ?? '';
	await openFolder(second);
	await page.getByLabel('Message').fill('Second project only');
	await page.getByRole('button', {name: 'Send'}).click();
	await expect(cards()).toBeVisible();
	const secondPermission = (await permissionIds()).at(-1) ?? '';
	expect(secondPermission).not.toBe(firstPermission);
	expect((await bridge('answer', firstPermission, 'allow')).error?.code).toBe(
		'DENIED',
	);
	await expect(
		page.getByRole('list', {name: 'Conversation'}),
	).not.toContainText('First project only');
	const states = await page.evaluate(async () => {
		const state = window as unknown as {
			desktop: DesktopApi;
			scopedEvents: ProjectEvent[];
		};
		const ids = [...new Set(state.scopedEvents.map(e => e.projectId))];
		return Promise.all(
			ids.map(projectId => state.desktop.getSupervisorState({projectId})),
		);
	});
	expect(states).toHaveLength(2);
	for (const state of states) {
		expect(state.ok).toBe(true);
		if (state.ok) {
			expect(state.value.status).toBe('ready');
			expect(state.value.activeThreadId).toMatch(
				/^fake-session-[a-f0-9]{12}-[a-f0-9-]{36}$/,
			);
		}
	}
	expect(
		new Set(states.map(state => state.ok && state.value.activeThreadId)).size,
	).toBe(2);
	await cards().getByRole('radio', {name: 'Allow'}).press('1');
	await expect(turnEnded(page)).toBeVisible();
	await openFolder(first);
	await expect(cards()).toBeVisible();
	await expect(page.getByRole('list', {name: 'Conversation'})).toContainText(
		'First project only',
	);
	await expect(
		page.getByRole('list', {name: 'Conversation'}),
	).not.toContainText('Second project only');
	await cards().getByRole('radio', {name: 'Deny'}).press('2');
	await expect(turnEnded(page)).toBeVisible();
	await expect(page.getByRole('list', {name: 'Conversation'})).toContainText(
		'Tool denied.',
	);
	await expect(
		page.getByRole('list', {name: 'Conversation'}),
	).not.toContainText('Tool ran.');
	await openFolder(second);
	await expect(page.getByRole('list', {name: 'Conversation'})).toContainText(
		'Tool ran.',
	);
	await expect(
		page.getByRole('list', {name: 'Conversation'}),
	).not.toContainText('Tool denied.');
	const events = await page.evaluate(
		() => (window as unknown as {scopedEvents: ProjectEvent[]}).scopedEvents,
	);
	for (const projectId of new Set(events.map(e => e.projectId))) {
		const turns = events.filter(
			e => e.type === 'turn' && e.projectId === projectId,
		);
		expect(turns.map(e => e.sequence)).toEqual(
			turns.map((_, index) => index + 1),
		);
	}
});

test('a version below the minimum is refused with a clear upgrade message', async () => {
	await openFolder(project('old-agent', 'old-version'), 1, {
		alert: 'Nanocoder 1.30.0 is below the minimum 1.31.0',
	});
	await expect(page.getByRole('alert')).toContainText('Upgrade Nanocoder');
	await expect(page.getByLabel('Message')).toHaveCount(0);
});

test('an older accepted version shows a reason for every disabled feature', async () => {
	await openFolder(project('minimum-agent', 'minimum-no-gates'));
	await showSetup();
	await expect(
		setupDialog()
			.getByRole('status')
			.filter({hasText: 'Compatibility is unverified'}),
	).toBeVisible();
	await showCapabilities();
	const features = capabilitiesDialog();
	await expectMinimumReasons(features);
	await expect(features).toContainText('safe probe');
	await page.keyboard.press('Escape');
	await expect(capabilitiesDialog()).toBeHidden();
});

test('the native-picked root is used to refuse a project-local runtime override, saying why and offering no retry', async () => {
	await openFolder(work, 1, {
		alert: `Nanocoder Desktop will not run the Nanocoder at ${fakeCli} because it is inside this project`,
	});
	await expect(page.getByLabel('Message')).toHaveCount(0);
	await expect(
		page.getByRole('alert').filter({hasText: 'set NANOCODER_DESKTOP_CLI'}),
	).toBeVisible();
	const recovery = page.getByLabel('Nanocoder recovery');
	await expect(
		recovery.getByRole('button', {name: 'review diagnostics'}),
	).toBeVisible();
	await expect(
		recovery.getByRole('button', {name: 'retry Nanocoder'}),
	).toHaveCount(0);
});

test('a refusal for a known folder stays visible after connecting it again', async () => {
	const refusal = {
		alert: `Nanocoder Desktop will not run the Nanocoder at ${fakeCli}`,
	};
	await openFolder(work, 1, refusal);
	await openFolder(work, 1, refusal);
	await expect(page.getByLabel('Message')).toHaveCount(0);
	await expect(
		page.getByRole('alert').filter({hasText: refusal.alert}).first(),
	).toBeVisible();
});

async function recordRecoveryProjects(): Promise<void> {
	await page.evaluate(() => {
		const state = window as unknown as {
			desktop: DesktopApi;
			recoveryEvents: ProjectEvent[];
		};
		state.recoveryEvents = [];
		state.desktop.onProjectEvent(event => state.recoveryEvents.push(event));
	});
}

async function recoveryProjectId(root: string): Promise<string> {
	return page.evaluate(root => {
		const events = (window as unknown as {recoveryEvents: ProjectEvent[]})
			.recoveryEvents;
		const event = events.find(
			event => event.type === 'supervisor' && event.state.agent?.root === root,
		);
		if (!event) throw new Error('Missing project state');
		return event.projectId;
	}, root);
}

test('a missing cached session stays view-only until the user explicitly starts a fresh thread', async () => {
	await recordRecoveryProjects();
	const root = project('resume-clean-retry');
	await openFolder(root);
	await sendMessage();
	await cards().getByRole('radio', {name: 'Deny'}).press('2');
	await expect(turnEnded(page)).toBeVisible();
	const projectId = await recoveryProjectId(root);
	const stopped = await page.evaluate(
		projectId =>
			(window as unknown as {desktop: DesktopApi}).desktop.stopProject({
				projectId,
			}),
		projectId,
	);
	expect(stopped.ok).toBe(true);
	writeFileSync(path.join(root, '.fake-nanocoder'), 'missing-session');
	await openFolder(root);
	await page.locator('.thread-open[aria-current="true"]').click();
	await expect(
		page.getByRole('region', {name: 'view-only thread'}),
	).toContainText(
		"Nanocoder no longer has this chat's history. By default it deletes chats not opened for 30 days, and the oldest once there are more than 100. You can change this in Nanocoder's session settings.",
	);
	await expect(page.getByLabel('Message')).toHaveCount(0);
	const stoppedMissing = await page.evaluate(
		projectId =>
			(window as unknown as {desktop: DesktopApi}).desktop.stopProject({
				projectId,
			}),
		projectId,
	);
	expect(stoppedMissing.ok).toBe(true);
	writeFileSync(path.join(root, '.fake-nanocoder'), 'multiple-sessions');
	await openFolder(root);
	await createDraftThread(
		page,
		page.getByRole('button', {name: '＋ new thread in resume-clean-retry'}),
	);
	await sendMessage();
	await expect(cards()).toBeVisible();
	await cards().getByRole('radio', {name: 'Deny'}).press('2');
	await expect(turnEnded(page)).toBeVisible();
});

// A reload frees the old session, then the saved project is reopened.
async function expectRestored(
	projectId: string,
	timeout = 5_000,
): Promise<void> {
	await expect
		.poll(
			async () => {
				const state = await page.evaluate(
					projectId =>
						(
							window as unknown as {desktop: DesktopApi}
						).desktop.getSupervisorState({projectId}),
					projectId,
				);
				return state.ok && state.value.status;
			},
			{timeout},
		)
		.toBe('ready');
	await expect(page.getByLabel('Message')).toBeEnabled();
}

test('reloading during approval cancels hidden requests and leaves a usable session on reopen', async () => {
	await recordRecoveryProjects();
	const root = project('reload-pending', 'two-tools');
	await openFolder(root);
	const projectId = await recoveryProjectId(root);
	await sendMessage();
	await expect(page.getByText('1 more request', {exact: true})).toBeVisible();
	const stale = (await permissionIds()).at(-1) ?? '';
	await page.reload();
	await expectRestored(projectId);
	expect((await bridge('answer', stale, 'allow')).error?.code).toBe('DENIED');
	await openFolder(root);
	await expect(cards()).toHaveCount(0);
	await sendMessage();
	await expect(page.getByText('1 more request', {exact: true})).toBeVisible();
	for (const call of ['call_1', 'call_2']) {
		const request = cards().getByRole('alertdialog').filter({hasText: call});
		const deny = request.getByRole('radio', {name: 'Deny'});
		await expect(deny).toBeEnabled();
		await deny.press('2');
	}
	await expect(turnEnded(page)).toBeVisible();
	await expect(page.getByRole('alert')).toHaveCount(0);
});

test('closing and reopening the macOS window cancels hidden approval state', async () => {
	test.skip(
		process.platform !== 'darwin',
		'Closing the last window quits on other platforms',
	);
	await recordRecoveryProjects();
	const root = project('window-reopen-pending');
	await openFolder(root);
	const projectId = await recoveryProjectId(root);
	await sendMessage();
	await expect(cards()).toBeVisible();
	// page.close() can resolve mid-destruction and crash Electron on activation.
	await Promise.all([
		page.waitForEvent('close'),
		app.evaluate(
			({app, BrowserWindow}) =>
				new Promise<void>(resolve => {
					app.once('window-all-closed', resolve);
					BrowserWindow.getAllWindows()[0].close();
				}),
		),
	]);
	expect(page.isClosed()).toBe(true);
	expect(
		await app.evaluate(({app, BrowserWindow}) => ({
			windows: BrowserWindow.getAllWindows().length,
			ownsProfile: app.hasSingleInstanceLock(),
			pid: process.pid,
		})),
	).toEqual({windows: 0, ownsProfile: true, pid: app.process().pid});
	const opened = app.waitForEvent('window');
	await app.evaluate(({app}) => {
		app.emit('activate');
	});
	page = await opened;
	await expectRestored(projectId);
	await sendMessage();
	await expect(cards()).toBeVisible();
	await cards().getByRole('radio', {name: 'Deny'}).press('2');
	await expect(turnEnded(page)).toBeVisible();
});

test('reload during new or resumed mode preparation frees the latch before another folder opens', async () => {
	for (const resume of [false, true]) {
		await recordRecoveryProjects();
		const root = project(
			`reload-mode-${resume}`,
			resume ? undefined : 'slow-mode',
		);
		if (resume) {
			await openFolder(root);
			await sendMessage();
			await cards().getByRole('radio', {name: 'Deny'}).press('2');
			await expect(turnEnded(page)).toBeVisible();
			const projectId = await recoveryProjectId(root);
			expect(
				(
					await page.evaluate(
						projectId =>
							(window as unknown as {desktop: DesktopApi}).desktop.stopProject({
								projectId,
							}),
						projectId,
					)
				).ok,
			).toBe(true);
			writeFileSync(path.join(root, '.fake-nanocoder'), 'slow-mode');
		}
		await app.evaluate(({dialog}, root) => {
			dialog.showOpenDialog = (async () => ({
				canceled: false,
				filePaths: [root],
			})) as typeof dialog.showOpenDialog;
		}, root);
		await openFolderFromPalette(page, root);
		await expect(page.getByLabel('Message')).toBeEnabled();
		const projectId = await recoveryProjectId(root);
		await sendMessage();
		await expect
			.poll(async () => {
				const diagnostics = await page.evaluate(
					projectId =>
						(window as unknown as {desktop: DesktopApi}).desktop.getDiagnostics(
							{
								projectId,
							},
						),
					projectId,
				);
				return (
					diagnostics.ok &&
					diagnostics.value.lines.includes('{"method":"session/set_mode"}')
				);
			})
			.toBe(true);
		await expect(page.locator('.conversation-stream')).not.toContainText(
			'mode waiting',
		);
		expect((await bridge('prompt', 'not ready')).error?.code).toBe('BUSY');
		await page.reload();
		await expectRestored(projectId);
		const other = project(`reload-mode-other-${resume}`);
		await openFolder(other);
		await expectConnectedAgent(other);
		expect(
			(
				await page.evaluate(
					projectId =>
						(window as unknown as {desktop: DesktopApi}).desktop.stopProject({
							projectId,
						}),
					projectId,
				)
			).ok,
		).toBe(true);
		writeFileSync(path.join(root, '.fake-nanocoder'), 'ok');
		await openFolder(root);
		await expectConnectedAgent(root);
		await sendMessage();
		await expect(cards()).toBeVisible();
		await cards().getByRole('radio', {name: 'Deny'}).press('2');
		await expect(turnEnded(page)).toBeVisible();
		await expect(page.getByRole('alert')).toHaveCount(0);
	}
});

test('idle reconnect replays all feature reasons and the version warning before a prompt', async () => {
	const root = project('reload-idle-gates', 'minimum-no-gates');
	await openFolder(root);
	await showCapabilities();
	const features = () => capabilitiesDialog();
	await expectMinimumReasons(features());
	expect(await reasonsByLabel(features())).toEqual({
		...minimumReasons,
		'model + mode offers': modelReasonBeforeReconnect,
	});
	await page.keyboard.press('Escape');
	await expect(capabilitiesDialog()).toBeHidden();
	await page.reload();
	await expect(page.getByLabel('project trust feedback')).toContainText(
		'project ready',
	);
	await recordRecoveryProjects();
	await openFolder(root);
	await showCapabilities();
	await expect
		.poll(async () => reasonsByLabel(features()))
		.toEqual({
			...minimumReasons,
			'model + mode offers': modelReasonAfterReconnect,
		});
	await expectMinimumReasons(features());
	await page.keyboard.press('Escape');
	await expect(capabilitiesDialog()).toBeHidden();
	await showSetup();
	await expect(
		setupDialog()
			.getByRole('status')
			.filter({hasText: 'Compatibility is unverified'}),
	).toBeVisible();
	await closeSetup();
	await expect(page.getByLabel('Message')).toBeEmpty();
	const states = await page.evaluate(() =>
		(window as unknown as {recoveryEvents: ProjectEvent[]}).recoveryEvents
			.filter(event => event.type === 'supervisor')
			.map(event => event.state.status),
	);
	expect(states).toEqual(['ready']);
	await expect(turnEnded(page)).toHaveCount(0);
});

test('a detached folder picker cannot hold the latch or reopen its late selection', async () => {
	const late = project('reload-picker-late');
	await app.evaluate(({dialog}) => {
		const state = globalThis as {
			pickerEntered?: boolean;
			releasePicker?: (value: {canceled: boolean; filePaths: string[]}) => void;
		};
		state.pickerEntered = false;
		dialog.showOpenDialog = (() => {
			state.pickerEntered = true;
			return new Promise(resolve => {
				state.releasePicker = resolve;
			});
		}) as typeof dialog.showOpenDialog;
	});
	await startFolderFromPalette(page);
	await expect
		.poll(() =>
			app.evaluate(
				() => (globalThis as {pickerEntered?: boolean}).pickerEntered,
			),
		)
		.toBe(true);
	await page.reload();
	const replacement = project('reload-picker-replacement');
	await openFolder(replacement);
	await app.evaluate((_electron, root) => {
		(
			globalThis as {
				releasePicker?: (value: {
					canceled: boolean;
					filePaths: string[];
				}) => void;
			}
		).releasePicker?.({canceled: false, filePaths: [root]});
	}, late);
	await expectConnectedAgent(replacement);
	await sendMessage();
	await expect(cards()).toBeVisible();
	await cards().getByRole('radio', {name: 'Deny'}).press('2');
	await expect(turnEnded(page)).toBeVisible();
});

test('a detached trust dialog cannot hold the latch or grant its late confirmation', async () => {
	const late = project('reload-trust-late', 'untrusted');
	await app.evaluate(({dialog}, root) => {
		const state = globalThis as {
			trustEntered?: boolean;
			releaseTrust?: (value: {
				response: number;
				checkboxChecked: boolean;
			}) => void;
		};
		state.trustEntered = false;
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [root],
		})) as typeof dialog.showOpenDialog;
		dialog.showMessageBox = (() => {
			state.trustEntered = true;
			return new Promise(resolve => {
				state.releaseTrust = resolve;
			});
		}) as typeof dialog.showMessageBox;
	}, late);
	await startFolderFromPalette(page);
	await expect
		.poll(() =>
			app.evaluate(() => (globalThis as {trustEntered?: boolean}).trustEntered),
		)
		.toBe(true);
	await page.reload();
	const replacement = project('reload-trust-replacement');
	await openFolder(replacement);
	await app.evaluate(() => {
		(
			globalThis as {
				releaseTrust?: (value: {
					response: number;
					checkboxChecked: boolean;
				}) => void;
			}
		).releaseTrust?.({response: 0, checkboxChecked: false});
	});
	await expectConnectedAgent(replacement);
	await sendMessage();
	await expect(cards()).toBeVisible();
	await cards().getByRole('radio', {name: 'Deny'}).press('2');
	await expect(turnEnded(page)).toBeVisible();
	expect(existsSync(path.join(late, '.fake-trusted'))).toBe(false);
});

test('a second reload cancels an open still queued behind bounded process cleanup', async () => {
	await recordRecoveryProjects();
	const root = project('reload-queued-cleanup', 'ignore-shutdown');
	await openFolder(root);
	const projectId = await recoveryProjectId(root);
	await sendMessage();
	await expect(cards()).toBeVisible();
	const late = project('reload-queued-late');
	await app.evaluate(({dialog}, root) => {
		const state = globalThis as {queuedPickerCalls?: number};
		state.queuedPickerCalls = 0;
		dialog.showOpenDialog = (async () => {
			state.queuedPickerCalls = (state.queuedPickerCalls ?? 0) + 1;
			return {canceled: false, filePaths: [root]};
		}) as typeof dialog.showOpenDialog;
	}, late);
	await page.reload();
	const state = await page.evaluate(projectId => {
		const {desktop} = window as unknown as {desktop: DesktopApi};
		void desktop.connectNanocoder();
		return desktop.getSupervisorState({projectId});
	}, projectId);
	expect(state.ok && state.value.status).toBe('stopping');
	await page.reload();
	await expectRestored(projectId, 15_000);
	expect(
		await app.evaluate(
			() => (globalThis as {queuedPickerCalls?: number}).queuedPickerCalls,
		),
	).toBe(0);
	const replacement = project('reload-queued-replacement');
	await openFolder(replacement);
	await expectConnectedAgent(replacement);
	await sendMessage();
	await expect(cards()).toBeVisible();
	await cards().getByRole('radio', {name: 'Deny'}).press('2');
	await expect(turnEnded(page)).toBeVisible();
});
