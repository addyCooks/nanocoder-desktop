import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
	type ElectronApplication,
	expect,
	type Page,
	test,
} from '@playwright/test';
import type {DesktopApi} from '@/shared/desktop-api';
import {choose, expectValue} from './qa/dropdown';
import {electron} from './qa/electron';
import {qaEnvironment} from './qa/environment';
import {visibleTextContrast} from './qa/ui-contrast';
import {openWorkbenchTab, workbenchToggle} from './qa/workbench';

const PUBLIC_HOST = 'settings-public.test';
const paletteKey = process.platform === 'darwin' ? 'Meta+k' : 'Control+k';

let work: string;
let app: ElectronApplication;
let page: Page;
let server: Server;
let port: number;
let localUrl: string;
let publicUrl: string;

async function openSettingsFromFooter() {
	const trigger = page.getByRole('button', {name: 'settings', exact: true});
	await trigger.focus();
	await trigger.click();
	const dialog = page.getByRole('dialog', {name: 'settings', exact: true});
	await expect(dialog).toBeVisible();
	return {trigger, dialog};
}

let projectId = '';
let serverHits = 0;

test.beforeAll(async () => {
	server = createServer((_request, response) => {
		serverHits += 1;
		response.writeHead(200, {'Content-Type': 'text/html'});
		response.end('<!doctype html><title>Settings preview</title><p>ok</p>');
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	port = (server.address() as AddressInfo).port;
	localUrl = `http://127.0.0.1:${port}/`;
	publicUrl = `http://${PUBLIC_HOST}:${port}/`;

	work = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'nd-settings-')));
	mkdirSync(path.join(work, 'project'));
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
		args: [
			'.',
			`--user-data-dir=${path.join(work, 'profile')}`,
			`--host-resolver-rules=MAP ${PUBLIC_HOST} 127.0.0.1`,
		],
		env: qaEnvironment(process.env, {
			cliPath: path.join(work, 'nanocoder/dist/cli.js'),
			nodePath: process.execPath,
		}),
	});
	page = await app.firstWindow();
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
		id =>
			(window as unknown as {desktop: DesktopApi}).desktop.openProject({
				projectId: id,
			}),
		projectId,
	);
	expect(opened).toMatchObject({ok: true, value: {status: 'opened'}});
	await expect(
		page.getByRole('button', {name: 'Toggle workbench', exact: true}),
	).toBeVisible();
});

test.afterAll(async () => {
	await app?.close();
	await new Promise<void>(resolve => server?.close(() => resolve()));
	if (work) rmSync(work, {recursive: true, force: true});
});

test('settings shares the workspace sidebar width and collapses independently', async () => {
	const rail = page.getByRole('separator', {name: 'resize sidebar'});
	const width = await rail.getAttribute('aria-valuenow');
	const {dialog} = await openSettingsFromFooter();
	const resize = dialog.getByRole('separator', {name: 'resize sidebar'});
	await expect(resize).toHaveAttribute('aria-valuenow', String(width));
	await resize.press('ArrowRight');
	const resized = String(Number(width) + 16);
	await expect(resize).toHaveAttribute('aria-valuenow', resized);
	await dialog.getByRole('tab', {name: 'sessions'}).click();
	await dialog.getByRole('button', {name: 'hide sidebar'}).click();
	await expect(resize).toBeHidden();
	await expect(
		dialog.getByRole('heading', {name: 'sessions', exact: true}),
	).toBeVisible();
	await dialog.getByRole('button', {name: 'show sidebar'}).click();
	await expect(resize).toHaveAttribute('aria-valuenow', resized);
	await dialog.getByRole('button', {name: 'back to workspace'}).click();
	await expect(rail).toHaveAttribute('aria-valuenow', resized);
	await rail.press('Enter');
});

test('settings opens from the sidebar footer and palette, traps focus and returns it on Escape', async () => {
	const {trigger, dialog} = await openSettingsFromFooter();
	const appearanceTab = dialog.getByRole('tab', {
		name: 'appearance',
		exact: true,
	});
	await appearanceTab.focus();
	await page.keyboard.press('ArrowDown');
	await expect(
		dialog.getByRole('tab', {name: 'browser', exact: true}),
	).toBeFocused();
	await page.keyboard.press('End');
	await expect(
		dialog.getByRole('tab', {name: 'shortcuts', exact: true}),
	).toBeFocused();
	await page.keyboard.press('Home');
	await expect(appearanceTab).toBeFocused();

	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(trigger).toBeFocused();

	const paletteTrigger = page.getByRole('button', {
		name: 'command palette',
		exact: true,
	});
	await paletteTrigger.focus();
	await page.keyboard.press(paletteKey);
	const palette = page.getByRole('dialog', {
		name: 'command palette',
		exact: true,
	});
	await palette.getByRole('combobox').fill('settings');
	await page.keyboard.press('Enter');
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(paletteTrigger).toBeFocused();
});

test('appearance dropdowns stay open while settings enter and scroll', async () => {
	const viewportHeight = () => page.evaluate(() => window.innerHeight);
	const size = await app.evaluate(({BrowserWindow}) => {
		const [window] = BrowserWindow.getAllWindows();
		const [width, height] = window.getContentSize();
		window.setContentSize(width, 360);
		return {width, height};
	});
	// Holding the entry animation keeps whatever it applies in place, so the
	// dropdown is used mid-entry on every run, not only on a fast one.
	await page.evaluate(() => {
		const hold = (event: Event) => {
			if (!(event.target instanceof Element)) return;
			if (!event.target.matches('.settings-body')) return;
			for (const animation of event.target.getAnimations()) animation.pause();
			event.target.setAttribute('data-e2e-held', '');
		};
		document.addEventListener('animationstart', hold, true);
		Object.assign(globalThis, {e2eReleaseHold: hold});
	});
	try {
		await expect.poll(viewportHeight).toBe(360);
		const {dialog} = await openSettingsFromFooter();
		const settingsBody = dialog.locator('.settings-body');
		await expect(settingsBody).toHaveAttribute('data-e2e-held', '');
		expect(
			await settingsBody.evaluate(
				element => element.scrollHeight > element.clientHeight,
			),
		).toBe(true);
		const body = dialog.getByRole('combobox', {name: 'Body font'});
		const before = await body.getAttribute('data-value');
		await choose(body, 'Geist');
		await expect(page.locator('html')).toHaveAttribute(
			'data-body-font',
			'Geist',
		);
		if (before) await choose(body, before);
		await page.keyboard.press('Escape');
	} finally {
		await page.evaluate(() => {
			const {e2eReleaseHold} = globalThis as {e2eReleaseHold?: EventListener};
			if (e2eReleaseHold)
				document.removeEventListener('animationstart', e2eReleaseHold, true);
			for (const element of document.querySelectorAll('[data-e2e-held]')) {
				for (const animation of element.getAnimations()) animation.finish();
				element.removeAttribute('data-e2e-held');
			}
		});
		await app.evaluate(({BrowserWindow}, {width, height}) => {
			BrowserWindow.getAllWindows()[0].setContentSize(width, height);
		}, size);
		await expect.poll(viewportHeight).toBe(size.height);
	}
});

test('appearance persists body and code choices independently', async () => {
	const {dialog} = await openSettingsFromFooter();
	await choose(dialog.getByRole('combobox', {name: 'Body font'}), 'Geist');
	await expect(page.locator('html')).toHaveAttribute('data-body-font', 'Geist');
	await choose(
		dialog.getByRole('combobox', {name: 'Code font'}),
		'IBM Plex Mono',
	);
	await expect(page.locator('html')).toHaveAttribute(
		'data-code-font',
		'IBM Plex Mono',
	);
	await page.keyboard.press('Escape');
	await openSettingsFromFooter();
	await expectValue(dialog.getByRole('combobox', {name: 'Body font'}), 'Geist');
	await expectValue(
		dialog.getByRole('combobox', {name: 'Code font'}),
		'IBM Plex Mono',
	);
	await choose(dialog.getByRole('combobox', {name: 'Body font'}), 'SF Pro');
	await expect(page.locator('html')).toHaveAttribute(
		'data-body-font',
		'SF Pro',
	);
	await choose(dialog.getByRole('combobox', {name: 'Code font'}), 'Fira Code');
	await expect(page.locator('html')).toHaveAttribute(
		'data-code-font',
		'Fira Code',
	);
	await page.keyboard.press('Escape');
});

test('appearance supports dark, light and live system theme in sync with the palette', async () => {
	await page.emulateMedia({colorScheme: 'dark'});
	const {dialog} = await openSettingsFromFooter();
	const systemRadio = dialog.getByRole('radio', {name: 'system', exact: true});
	await systemRadio.click();
	await expect(systemRadio).toHaveAttribute('aria-checked', 'true');
	await expect(dialog).toContainText('System theme is currently dark.');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	// Live OS theme change while system is chosen updates immediately without reload.
	await page.emulateMedia({colorScheme: 'light'});
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await expect(dialog).toContainText('System theme is currently light.');
	await page.keyboard.press('Escape');

	// Live OS theme change while command palette is already open updates its theme action.
	await page.emulateMedia({colorScheme: 'dark'});
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await page.keyboard.press(paletteKey);
	const palette = page.getByRole('dialog', {
		name: 'command palette',
		exact: true,
	});
	await expect(palette).toBeVisible();
	await palette.getByRole('combobox').fill('switch to');
	await expect(palette).toContainText(
		'switch to light theme (currently system (dark))',
	);
	await page.emulateMedia({colorScheme: 'light'});
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await expect(palette).toContainText(
		'switch to dark theme (currently system (light))',
	);
	await palette.getByRole('combobox').press('Enter');
	await expect(palette).toBeHidden();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	const reopened = await openSettingsFromFooter();
	await expect(
		reopened.dialog.getByRole('radio', {name: 'dark', exact: true}),
	).toHaveAttribute('aria-checked', 'true');
	await page.keyboard.press('Escape');
	await page.emulateMedia({colorScheme: 'dark'});
});

test('browser settings enforce origin policy, show RISK-12 wording and sync with BrowserPanel', async () => {
	const {dialog} = await openSettingsFromFooter();
	await dialog.getByRole('tab', {name: 'browser', exact: true}).click();

	// Required RISK-12 wording is visible beside the browser controls.
	await expect(
		dialog.getByRole('checkbox', {name: 'allow public sites', exact: true}),
	).toHaveAccessibleDescription(
		"public browsing controls the desktop's in-app browser only.",
	);
	await expect(
		dialog.getByRole('checkbox', {
			name: "Nanocoder's own browser",
			exact: true,
		}),
	).toHaveAccessibleDescription(
		/Nanocoder can still reach public sites under its own approval policy.*start or reopen a session/,
	);

	// Disallowed schemes are refused cleanly.
	const addressInput = dialog.getByRole('textbox', {
		name: 'default browser address',
		exact: true,
	});
	await addressInput.fill('file:///etc/passwd');
	await dialog.getByRole('button', {name: 'save', exact: true}).click();
	await expect(dialog.getByRole('alert')).toBeVisible();

	// Localhost default address opens cleanly when the empty browser tab opens.
	await addressInput.fill(localUrl);
	await dialog.getByRole('button', {name: 'save', exact: true}).click();
	await page.keyboard.press('Escape');

	await openWorkbenchTab(page, 'browser');
	const browserPanel = page.getByRole('tabpanel', {
		name: 'browser',
		exact: true,
	});
	await expect(browserPanel).toBeVisible();
	await expect(
		browserPanel.getByRole('textbox', {name: 'address', exact: true}),
	).toHaveValue(localUrl);
	await expect(
		browserPanel.getByRole('button', {name: 'reload', exact: true}),
	).toBeVisible();

	// Clearing profile data from Settings leaves the cleared profile closed (no auto-navigation)
	// and preserves keyboard focus across confirmation transitions.
	const clearDialog = await openSettingsFromFooter();
	await clearDialog.dialog
		.getByRole('tab', {name: 'browser', exact: true})
		.click();
	const clearDataButton = clearDialog.dialog.getByRole('button', {
		name: 'clear data',
		exact: true,
	});
	await expect(clearDataButton).toBeEnabled();
	await clearDataButton.focus();
	await expect(clearDataButton).toBeFocused();
	await page.keyboard.press('Enter');
	const cancelClear = clearDialog.dialog.getByRole('button', {
		name: 'cancel',
		exact: true,
	});
	await expect(cancelClear).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(clearDataButton).toBeFocused();

	const hitsBeforeClear = serverHits;
	await page.keyboard.press('Enter');
	await expect(cancelClear).toBeFocused();
	await clearDialog.dialog
		.getByRole('button', {name: 'clear', exact: true})
		.click();
	await expect(clearDataButton).toBeFocused();

	// Add, select and remove a named profile by keyboard, verifying focus moves to cancel then surviving button.
	await clearDialog.dialog
		.getByRole('textbox', {name: 'new profile name', exact: true})
		.fill('QA profile');
	await clearDialog.dialog
		.getByRole('button', {name: 'add profile', exact: true})
		.click();
	await clearDialog.dialog
		.getByRole('combobox', {name: 'browser profile', exact: true})
		.click();
	await clearDialog.dialog
		.getByRole('option', {name: 'QA profile', exact: true})
		.click();
	const removeProfileButton = clearDialog.dialog.getByRole('button', {
		name: 'remove profile',
		exact: true,
	});
	await expect(removeProfileButton).toBeEnabled();
	await removeProfileButton.focus();
	await expect(removeProfileButton).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(cancelClear).toBeFocused();
	await clearDialog.dialog
		.getByRole('button', {name: 'remove', exact: true})
		.click();
	await expect(removeProfileButton).toBeHidden();
	await expect(clearDataButton).toBeFocused();
	await page.keyboard.press('Escape');

	// Browser remains closed after clearing profile data and sent zero requests to the server.
	await expect(browserPanel).toContainText('no page open');
	expect(serverHits).toBe(hitsBeforeClear);
	await workbenchToggle(page).click();

	// Toggling public sites syncs immediately between Settings and BrowserPanel.
	const reopened = await openSettingsFromFooter();
	await reopened.dialog
		.getByRole('tab', {name: 'browser', exact: true})
		.click();
	const publicSitesToggle = reopened.dialog.getByRole('checkbox', {
		name: 'allow public sites',
		exact: true,
	});
	await publicSitesToggle.click();
	await expect(publicSitesToggle).toBeChecked();
	await page.keyboard.press('Escape');

	await workbenchToggle(page).click();
	await page.getByRole('button', {name: 'browser options'}).click();
	const panelPublicSites = browserPanel.getByRole('checkbox', {
		name: 'allow public sites',
	});
	await expect(panelPublicSites).toBeChecked();
	// Turn public sites back off from BrowserPanel and verify Settings sees it.
	await panelPublicSites.click();
	await expect(panelPublicSites).not.toBeChecked();
	await workbenchToggle(page).click();

	// Close the localhost page so the public default address runs against an empty browser tab.
	const closed = await page.evaluate(
		id =>
			(window as unknown as {desktop: DesktopApi}).desktop.browser.close({
				projectId: id,
			}),
		projectId,
	);
	expect(closed.ok).toBe(true);

	// Public default address grants no new origin access while public sites are off.
	const afterSync = await openSettingsFromFooter();
	await afterSync.dialog
		.getByRole('tab', {name: 'browser', exact: true})
		.click();
	await expect(
		afterSync.dialog.getByRole('checkbox', {
			name: 'allow public sites',
			exact: true,
		}),
	).not.toBeChecked();
	const input2 = afterSync.dialog.getByRole('textbox', {
		name: 'default browser address',
		exact: true,
	});
	await input2.fill(publicUrl);
	await afterSync.dialog
		.getByRole('button', {name: 'save', exact: true})
		.click();
	await expect(afterSync.dialog).toContainText(
		'public sites are currently off, so this default address will stay blocked',
	);
	await page.keyboard.press('Escape');

	await workbenchToggle(page).click();
	await expect(
		browserPanel.getByText(/is a public site, and public sites are off/),
	).toBeVisible();
	await workbenchToggle(page).click();

	const cleanup = await openSettingsFromFooter();
	await cleanup.dialog.getByRole('tab', {name: 'browser', exact: true}).click();
	await cleanup.dialog
		.getByRole('button', {name: 'clear default browser address', exact: true})
		.click();
	await page.keyboard.press('Escape');
});

test('sessions is strictly read-only and shortcuts renders the shared bindings', async () => {
	const {dialog} = await openSettingsFromFooter();
	await dialog.getByRole('tab', {name: 'sessions', exact: true}).click();
	const sessionsPanel = dialog.getByRole('tabpanel');
	await expect(sessionsPanel).toContainText(
		"Change these limits in Nanocoder's session settings.",
	);
	await expect(sessionsPanel.locator('input, select, textarea')).toHaveCount(0);

	await dialog.getByRole('tab', {name: 'shortcuts', exact: true}).click();
	const shortcutsPanel = dialog.getByRole('tabpanel');
	await expect(shortcutsPanel.locator('.shortcut-list')).toContainText(
		'command palette',
	);
	await expect(shortcutsPanel.locator('.shortcut-list')).toContainText(
		'find in focused panel or conversation',
	);
	const approval = shortcutsPanel.locator('.shortcut-row').filter({
		hasText: 'choose an option in the focused approval request',
	});
	await expect(approval.locator('kbd')).toHaveText('1–9');
	await page.keyboard.press('Escape');
});

test('terminal auto-start defaults on, starts in its workbench tab and can be turned off', async () => {
	await expect(
		page.getByRole('button', {name: 'open terminal', exact: true}),
	).toHaveCount(0);
	const terminalButton = page.getByRole('button', {name: 'Toggle workbench'});
	const panel = page.getByRole('region', {name: 'your project terminal'});
	const tab = page.getByRole('tab', {name: 'terminal', exact: true});
	const stop = panel.getByRole('button', {name: 'stop', exact: true});
	const start = panel.getByRole('button', {
		name: 'start terminal',
		exact: true,
	});

	const tabs = page
		.getByRole('tablist', {name: 'project panels'})
		.getByRole('tab');
	await openWorkbenchTab(page, 'files');
	const existing = await tabs.allTextContents();
	await openWorkbenchTab(page, 'terminal');
	await expect(tab).toHaveAttribute('aria-selected', 'true');
	await expect(tabs).toHaveText([...existing, 'terminal']);
	await expect(panel.getByRole('status')).toContainText('running');
	await page.getByRole('tab', {name: 'files', exact: true}).click();
	await expect(panel).toBeHidden();
	await tab.click();
	await expect(panel.getByRole('status')).toContainText('running');
	await panel.getByRole('button', {name: 'terminal options'}).click();
	await stop.click();
	await expect(start).toBeVisible({timeout: 10_000});

	await start.click();
	await expect(panel.getByRole('status')).toContainText('running');
	await terminalButton.click();
	await expect(panel).toBeHidden();
	await terminalButton.click();
	await expect(panel.getByRole('status')).toContainText('running');
	await panel.getByRole('button', {name: 'terminal options'}).click();
	await stop.click();
	await expect(start).toBeVisible({timeout: 10_000});
	await terminalButton.click();
	await expect(panel).toBeHidden();

	const {dialog} = await openSettingsFromFooter();
	await dialog.getByRole('tab', {name: 'terminal', exact: true}).click();
	const autoStart = dialog.getByRole('checkbox', {
		name: 'start terminal automatically when the terminal tab opens',
		exact: true,
	});
	await expect(autoStart).toBeChecked();
	await autoStart.click();
	await expect(autoStart).not.toBeChecked();
	await page.keyboard.press('Escape');

	await terminalButton.click();
	await expect(start).toBeVisible();
	await terminalButton.click();
	await expect(panel).toBeHidden();

	const reset = await openSettingsFromFooter();
	await reset.dialog.getByRole('tab', {name: 'terminal', exact: true}).click();
	const resetAutoStart = reset.dialog.getByRole('checkbox', {
		name: 'start terminal automatically when the terminal tab opens',
		exact: true,
	});
	await resetAutoStart.click();
	await expect(resetAutoStart).toBeChecked();
	await page.keyboard.press('Escape');
});

test('settings dialog passes contrast and responsive layout checks in dark and light themes', async () => {
	await page.emulateMedia({reducedMotion: 'reduce'});
	const {dialog} = await openSettingsFromFooter();
	for (const theme of ['dark', 'light'] as const) {
		await dialog.getByRole('tab', {name: 'appearance', exact: true}).click();
		await dialog.getByRole('radio', {name: theme, exact: true}).click();
		await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
		for (const width of [1240, 840]) {
			await page.setViewportSize({width, height: 800});
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth <= window.innerWidth,
				),
			).toBe(true);
			expect(await visibleTextContrast(page, theme)).toEqual([]);
		}
		await dialog.getByRole('tab', {name: 'browser', exact: true}).click();
		expect(await visibleTextContrast(page, theme)).toEqual([]);
		await dialog.getByRole('tab', {name: 'shortcuts', exact: true}).click();
		const capture = dialog.getByRole('button', {
			name: 'change shortcut for command palette',
			exact: true,
		});
		await capture.press('Enter');
		await page.keyboard.press('F6');
		await expect(dialog.getByRole('alert')).toContainText(/region/i);
		expect(await visibleTextContrast(page, theme)).toEqual([]);
		await page.keyboard.press('Escape');
		await expect(capture).toHaveAttribute('aria-pressed', 'false');
	}
	await dialog.getByRole('tab', {name: 'appearance', exact: true}).click();
	await dialog.getByRole('radio', {name: 'dark', exact: true}).click();
	await page.keyboard.press('Escape');
	await page.emulateMedia({reducedMotion: 'no-preference'});
});
