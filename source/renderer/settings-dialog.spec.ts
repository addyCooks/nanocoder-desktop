import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {defaultWorkspaceSettings} from '@/renderer/settings-controller';
import {
	SettingsDialog,
	type SettingsDialogProps,
	type SettingsSection,
} from '@/renderer/settings-dialog';
import type {BrowserSnapshot} from '@/shared/browser';
import type {CapabilityGate, CapabilityGates, FeatureId} from '@/shared/ipc';

const RISK_NOTE =
	"public browsing controls the desktop's in-app browser only. when Nanocoder's own browser is enabled, Nanocoder can still reach public sites under its own approval policy.";

const idle: SettingsDialogProps['browser'] = {
	projectId: null,
	snapshot: null,
	profiles: null,
	pending: false,
	error: null,
	setProfile: () => {},
	createProfile: () => {},
	deleteProfile: () => {},
	clearData: () => {},
	setAgentPaused: () => {},
	interruptAgent: () => {},
	forgetSite: () => {},
};

const snapshot = (
	agent: Partial<BrowserSnapshot['agent']> = {},
): BrowserSnapshot => ({
	projectId: 'p1',
	sequence: 1,
	status: 'closed',
	url: null,
	title: null,
	origin: null,
	security: null,
	canGoBack: false,
	canGoForward: false,
	blocked: null,
	downloads: [],
	reason: null,
	agent: {paused: false, busy: false, activity: [], sites: [], ...agent},
});

const inProject = (
	patch: Partial<SettingsDialogProps['browser']> = {},
): SettingsDialogProps['browser'] => ({
	...idle,
	projectId: 'p1',
	snapshot: snapshot(),
	profiles: {profiles: [{id: 'n1', name: 'work'}], current: 'project'},
	...patch,
});

const featureIds: FeatureId[] = [
	'resume',
	'close',
	'delete',
	'list',
	'rename',
	'timeline',
	'pinSession',
	'agentChanges',
	'browserControl',
	'nanocoderBrowserOff',
	'subagentTree',
];

function gatesWith(nanocoderBrowserOff: CapabilityGate): CapabilityGates {
	const on: CapabilityGate = {enabled: true, reason: null};
	return {
		projectId: 'p1',
		versionPolicy: {status: 'supported', version: '1.32.0', reason: null},
		features: {
			...(Object.fromEntries(featureIds.map(id => [id, on])) as Record<
				FeatureId,
				CapabilityGate
			>),
			nanocoderBrowserOff,
		},
	};
}

// React escapes apostrophes and separates adjacent text nodes with comments.
function render(
	section: SettingsSection,
	patch: Partial<SettingsDialogProps> = {},
): string {
	return renderToStaticMarkup(
		createElement(SettingsDialog, {
			settings: defaultWorkspaceSettings,
			saving: false,
			error: null,
			effectiveTheme: 'dark',
			onChangeTheme: () => {},
			onUpdateSettings: () => {},
			browser: idle,
			gates: null,
			retention: null,
			mac: true,
			initialSection: section,
			onClose: () => {},
			...patch,
		}),
	)
		.replaceAll('<!-- -->', '')
		.replaceAll('&#x27;', "'")
		.replaceAll('&quot;', '"')
		.replaceAll('&amp;', '&');
}

const withSettings = (
	patch: Partial<SettingsDialogProps['settings']>,
): Partial<SettingsDialogProps> => ({
	settings: {...defaultWorkspaceSettings, ...patch},
});

const count = (html: string, part: string) => html.split(part).length - 1;

const checkbox = (html: string, label: string) => {
	for (const match of html.matchAll(
		/<input type="checkbox"([^>]*)\/>([^<]*)<\/label>/g,
	)) {
		if (match[2] === label) return match[1];
	}
	return undefined;
};

const findTab = (html: string, name: string) => {
	for (const match of html.matchAll(/role="tab"([^>]*)>([^<]*)<\/button>/g)) {
		if (match[2] === name) return match[1];
	}
	return undefined;
};

const options = (html: string) =>
	[...html.matchAll(/role="option"[^>]*>([^<]*)<\/li>/g)].map(m => m[1]);

test('the dialog is the shared shell with a close action and five section tabs', t => {
	const html = render('appearance');
	t.true(html.includes('<h2>settings</h2>'));
	t.true(html.includes('aria-label="close settings"'));
	t.regex(html, /<div class="dialog-foot"><button[^>]*>close<\/button>/);
	t.true(
		html.includes(
			'role="tablist" aria-label="settings sections" aria-orientation="vertical"',
		),
	);
	t.is(count(html, 'role="tab"'), 5);
	for (const name of [
		'appearance',
		'browser',
		'sessions',
		'terminal',
		'shortcuts',
	])
		t.truthy(findTab(html, name), name);
});

for (const section of [
	'appearance',
	'browser',
	'sessions',
	'terminal',
	'shortcuts',
] as const)
	test(`the ${section} section shows alone, in a panel named by its selected tab`, t => {
		const html = render(section);
		t.is(count(html, 'role="tabpanel"'), 1);
		t.is(count(html, 'aria-selected="true"'), 1);
		const attrs = findTab(html, section);
		const tabId = attrs?.match(/id="([^"]+)"/)?.[1];
		t.truthy(tabId);
		t.true(html.includes(`aria-labelledby="${tabId}"`));
		t.true(attrs?.includes('aria-selected="true"') ?? false);
		t.true(attrs?.includes('tabindex="0"') ?? false);
		t.true(html.includes(`<h3>${section}</h3>`));
		t.is(count(html, 'tabindex="-1"'), section === 'appearance' ? 6 : 4);
	});

test('the dialog opens on appearance by default', t => {
	const html = render('appearance', {initialSection: undefined});
	t.true(html.includes('<h3>appearance</h3>'));
});

test('appearance offers dark, light and system as one radio group', t => {
	const html = render('appearance');
	t.true(html.includes('role="radiogroup" aria-label="theme"'));
	t.is(count(html, 'role="radio"'), 3);
	t.is(count(html, 'aria-checked="true"'), 1);
	t.regex(html, /role="radio"[^>]*aria-checked="true"[^>]*>dark<\/button>/);
	t.regex(html, /role="radio"[^>]*aria-checked="false"[^>]*>light<\/button>/);
	t.regex(html, /role="radio"[^>]*aria-checked="false"[^>]*>system<\/button>/);
});

test('appearance states the stored choice and the effective theme', t => {
	t.true(
		render('appearance').includes(
			'stored choice: dark · effective theme: dark',
		),
	);
	t.true(
		render('appearance', {
			...withSettings({theme: 'light'}),
			effectiveTheme: 'light',
		}).includes('stored choice: light · effective theme: light'),
	);
});

for (const effectiveTheme of ['light', 'dark'] as const)
	test(`appearance shows system resolving to ${effectiveTheme}`, t => {
		const html = render('appearance', {
			...withSettings({theme: 'system'}),
			effectiveTheme,
		});
		t.true(
			html.includes(
				`stored choice: system · effective theme: ${effectiveTheme} (follows operating system)`,
			),
		);
		t.regex(html, /role="radio"[^>]*aria-checked="true"[^>]*>system<\/button>/);
	});

test('a saving state and a save error are shown in the open section', t => {
	const html = render('terminal', {saving: true, error: 'store unavailable'});
	t.true(html.includes('role="status">saving…'));
	t.true(html.includes('role="alert">store unavailable'));
});

test('browser shows the default address form with clear disabled while none is saved', t => {
	const html = render('browser');
	t.regex(
		html,
		/<input[^>]*aria-label="default browser address"[^>]*placeholder="localhost:5173"[^>]*value=""/,
	);
	t.regex(html, /<button[^>]*type="submit"[^>]*>save<\/button>/);
	t.regex(
		html,
		/<button[^>]*aria-label="clear default browser address"[^>]*disabled=""[^>]*>clear<\/button>/,
	);
	t.true(
		html.includes(
			'opens when the browser tab opens with no page loaded. uses the same origin policy and grants no new public-site access.',
		),
	);
	t.false(html.includes('public sites are currently off'));
});

test('browser shows a saved default address and lets it be cleared', t => {
	const html = render(
		'browser',
		withSettings({browserDefaultUrl: 'http://localhost:5173'}),
	);
	t.true(html.includes('value="http://localhost:5173"'));
	t.false(/aria-label="clear default browser address"[^>]*disabled/.test(html));
	t.false(html.includes('public sites are currently off'));
});

test('browser warns when a public default address is saved while public sites are off', t => {
	const note =
		'public sites are currently off, so this default address will stay blocked until you allow public sites.';
	t.true(
		render(
			'browser',
			withSettings({browserDefaultUrl: 'https://example.com'}),
		).includes(note),
	);
	t.false(
		render(
			'browser',
			withSettings({
				browserDefaultUrl: 'https://example.com',
				publicBrowsingEnabled: true,
			}),
		).includes(note),
	);
});

test('browser shows both switches off by default with the RISK-12 wording', t => {
	const html = render('browser');
	const publicSites = checkbox(html, 'allow public sites');
	const own = checkbox(html, "nanocoder's own browser");
	t.truthy(publicSites);
	t.truthy(own);
	t.false(publicSites?.includes('checked'));
	t.false(own?.includes('checked'));
	t.true(html.includes(RISK_NOTE));
	t.true(
		html.includes(
			"changes to Nanocoder's own browser apply to sessions started or reopened afterwards.",
		),
	);
});

test('browser keeps the RISK-12 wording with both switches on', t => {
	const html = render(
		'browser',
		withSettings({publicBrowsingEnabled: true, nanocoderBrowserEnabled: true}),
	);
	t.true(checkbox(html, 'allow public sites')?.includes('checked'));
	t.true(checkbox(html, "nanocoder's own browser")?.includes('checked'));
	t.true(html.includes(RISK_NOTE));
});

test("browser shows an older Nanocoder's exact refusal reason", t => {
	const reason =
		'Nanocoder 1.31.0 cannot turn its own browser off. Update to 1.32.0 or later.';
	t.true(
		render('browser', {
			gates: gatesWith({enabled: false, reason}),
		}).includes(reason),
	);
	const supported = render('browser', {
		gates: gatesWith({enabled: true, reason: null}),
	});
	t.false(supported.includes('cannot turn its own browser off'));
	t.true(supported.includes(RISK_NOTE));
});

test('browser without a project is read-only for agent control and profiles', t => {
	const html = render(
		'browser',
		withSettings({
			browserAllowedSites: ['https://docs.example'],
			browserProfiles: [{id: 'n1', name: 'work'}],
		}),
	);
	t.true(
		html.includes(
			'open a project to pause agent control or manage saved site access.',
		),
	);
	t.true(html.includes('<li>https://docs.example</li>'));
	t.false(html.includes('aria-label="forget'));
	t.false(html.includes('take control'));
	t.true(html.includes('<li>work</li>'));
	t.true(
		html.includes(
			'open a project to switch profiles, add or remove named profiles, or clear profile data.',
		),
	);
	t.false(html.includes('role="combobox"'));
	t.false(html.includes('aria-label="new profile name"'));
	t.false(html.includes('clear data'));
});

test('browser without a project or saved profiles says so', t => {
	const html = render('browser');
	t.true(html.includes('no named profiles yet.'));
	t.false(html.includes('aria-label="always allowed sites"'));
});

test('browser in a project shows agent control and no saved sites', t => {
	const html = render('browser', {browser: inProject()});
	t.true(html.includes('role="status">agent control on</span>'));
	t.regex(html, /<button[^>]*>take control<\/button>/);
	t.false(html.includes('stop agent action'));
	t.true(html.includes('no public sites are always allowed.'));
});

test('browser in a project shows a paused, busy agent and its saved sites', t => {
	const html = render('browser', {
		...withSettings({browserAllowedSites: ['https://stale.example']}),
		browser: inProject({
			snapshot: snapshot({
				paused: true,
				busy: true,
				sites: ['https://docs.example', 'https://api.example'],
			}),
		}),
	});
	t.true(html.includes('agent control paused'));
	t.regex(html, /<button[^>]*>let the agent continue<\/button>/);
	t.regex(html, /<button[^>]*>stop agent action<\/button>/);
	t.regex(
		html,
		/<button[^>]*aria-label="forget https:\/\/docs\.example"[^>]*>forget<\/button>/,
	);
	t.true(html.includes('aria-label="forget https://api.example"'));
	t.false(html.includes('stale.example'));
	t.false(html.includes('no public sites are always allowed.'));
});

test('browser in a project falls back to the saved sites before the snapshot arrives', t => {
	const html = render('browser', {
		...withSettings({browserAllowedSites: ['https://docs.example']}),
		browser: inProject({snapshot: null}),
	});
	t.true(html.includes('aria-label="forget https://docs.example"'));
	t.false(html.includes('take control'));
});

test('browser in a project offers the profile choice, a new profile and clear data', t => {
	const html = render('browser', {browser: inProject()});
	t.regex(html, /role="combobox"[^>]*aria-label="browser profile"/);
	const labels = options(html);
	for (const label of [
		"this project's own",
		'shared default',
		'work',
		'incognito, not saved',
	])
		t.true(labels.includes(label), label);
	t.true(html.includes('aria-label="new profile name"'));
	t.regex(html, /<button[^>]*disabled=""[^>]*>add profile<\/button>/);
	t.regex(html, /<button[^>]*>clear data<\/button>/);
	t.false(html.includes('remove profile'));
	t.false(html.includes('no named profiles yet.'));
});

test('browser offers remove only for a named profile', t => {
	const html = render('browser', {
		browser: inProject({
			profiles: {profiles: [{id: 'n1', name: 'work'}], current: 'n1'},
		}),
	});
	t.regex(html, /<button[^>]*>remove profile<\/button>/);
});

test('browser shows the browser error it is given', t => {
	t.true(
		render('browser', {
			browser: inProject({error: 'that profile name is taken'}),
		}).includes('role="alert">that profile name is taken'),
	);
});

test('sessions is read-only in every state', t => {
	for (const retention of [
		null,
		{retentionDays: 30, maxSessions: 100, reported: false, threads: []},
		{
			retentionDays: 14,
			maxSessions: 50,
			reported: true,
			threads: [
				{
					projectId: 'p1',
					threadId: 't1',
					title: 'a',
					idleDays: 12,
					daysLeft: 2,
				},
			],
		},
	]) {
		const panel = render('sessions', {retention}).split('role="tabpanel"')[1];
		t.false(/<(input|select|textarea)\b/.test(panel));
		t.false(panel.split('<div class="dialog-foot">')[0].includes('<button'));
		t.true(
			panel.includes(
				"Nanocoder owns chat history and session retention. change these limits in Nanocoder's own session settings; Nanocoder Desktop does not edit Nanocoder configuration.",
			),
		);
	}
});

test('sessions says when the limits are not available', t => {
	const html = render('sessions');
	t.true(
		html.includes(
			'session retention limits are not available yet. open a project to read what Nanocoder reports.',
		),
	);
	t.false(html.includes('retention window'));
	t.false(html.includes('reported by Nanocoder'));
	t.false(html.includes('Nanocoder defaults'));
});

test('sessions shows limits Nanocoder reported', t => {
	const html = render('sessions', {
		retention: {
			retentionDays: 14,
			maxSessions: 50,
			reported: true,
			threads: [],
		},
	});
	t.true(html.includes('<dt>source</dt><dd>reported by Nanocoder</dd>'));
	t.true(html.includes('<dt>retention window</dt><dd>14 days</dd>'));
	t.true(html.includes('<dt>maximum saved sessions</dt><dd>50 sessions</dd>'));
	t.false(html.includes('nearing retention'));
	t.false(html.includes('not available yet'));
});

test('sessions marks defaults as not yet reported', t => {
	const html = render('sessions', {
		retention: {
			retentionDays: 30,
			maxSessions: 100,
			reported: false,
			threads: [],
		},
	});
	t.true(
		html.includes(
			'<dt>source</dt><dd>Nanocoder defaults (not yet reported)</dd>',
		),
	);
	t.true(html.includes('<dd>30 days</dd>'));
	t.true(html.includes('<dd>100 sessions</dd>'));
	t.false(html.includes('<dd>reported by Nanocoder</dd>'));
});

test('sessions counts the unpinned threads nearing retention', t => {
	const thread = {
		projectId: 'p1',
		threadId: 't1',
		title: 'private title',
		idleDays: 28,
		daysLeft: 2,
	};
	const limits = {retentionDays: 30, maxSessions: 100, reported: true};
	const one = render('sessions', {retention: {...limits, threads: [thread]}});
	t.true(one.includes('1 unpinned thread is nearing retention.'));
	t.false(one.includes('private title'));
	t.true(
		render('sessions', {
			retention: {...limits, threads: [thread, {...thread, threadId: 't2'}]},
		}).includes('2 unpinned threads are nearing retention.'),
	);
});

test('terminal auto-start is off by default and checked when enabled', t => {
	const label = 'start terminal automatically when the drawer opens';
	const off = render('terminal');
	t.truthy(checkbox(off, label));
	t.false(checkbox(off, label)?.includes('checked'));
	t.true(
		off.includes(
			"off by default. when enabled, opening the terminal drawer starts the active project's shell through the existing terminal lifecycle once the project is trusted and available.",
		),
	);
	const on = render('terminal', withSettings({terminalAutoStart: true}));
	t.true(checkbox(on, label)?.includes('checked'));
});

test('shortcuts renders the shared list with the follow-up note', t => {
	const mac = render('shortcuts');
	t.true(
		mac.includes(
			'<p class="dialog-note">actions remain available as labelled buttons. custom shortcut editing is planned in a follow-up.</p>',
		),
	);
	t.true(mac.includes('<dl class="shortcut-list">'));
	t.is(count(mac, 'class="shortcut-row"'), 9);
	for (const [label, keys] of [
		['command palette', '⌘K'],
		['new thread', '⌘N'],
		['find in conversation or open diff', '⌘F'],
		['go to file', '⌘P'],
		['send message', 'Enter'],
		['insert a newline', 'Shift+Enter'],
		['close a menu or dialog', 'Esc'],
		['keyboard shortcuts', '?'],
		['approval, while its request has focus', '1-9 (offered options only)'],
	])
		t.true(mac.includes(`<dt>${label}</dt><dd><kbd>${keys}</kbd></dd>`), label);
	const other = render('shortcuts', {mac: false});
	for (const keys of ['Ctrl+K', 'Ctrl+N', 'Ctrl+F', 'Ctrl+P'])
		t.true(other.includes(`<kbd>${keys}</kbd>`));
	t.false(other.includes('⌘'));
});

test('no control is left without a name', t => {
	for (const section of [
		'appearance',
		'browser',
		'sessions',
		'terminal',
		'shortcuts',
	] as const) {
		const html = render(section, {
			browser: inProject({
				snapshot: snapshot({busy: true, sites: ['https://docs.example']}),
			}),
		});
		for (const [button] of html.matchAll(
			/<button[^>]*>(?:<svg.*?<\/svg>)?<\/button>/g,
		))
			t.true(button.includes('aria-label='), button);
		for (const [input] of html.matchAll(/<input[^>]*type="text"[^>]*>/g))
			t.true(input.includes('aria-label='), input);
	}
});
