import * as React from 'react';
import {DialogShell} from '@/renderer/dialog-shell';
import {Dropdown} from '@/renderer/dropdown';
import {validateBrowserDefaultInput} from '@/renderer/settings-controller';
import {ShortcutsList} from '@/renderer/shortcuts-list';
import type {EffectiveTheme, ThemeChoice} from '@/renderer/theme';
import {Button} from '@/renderer/ui';
import type {BrowserProfileList, BrowserSnapshot} from '@/shared/browser';
import type {
	CapabilityGates,
	DesktopSettings,
	SettingsPatch,
} from '@/shared/ipc';
import type {RetentionWarnings} from '@/shared/retention';

export type SettingsSection =
	| 'appearance'
	| 'browser'
	| 'sessions'
	| 'terminal'
	| 'shortcuts';

type Outcome = Promise<boolean> | void;

export interface SettingsBrowserProps {
	projectId: string | null;
	snapshot: BrowserSnapshot | null;
	profiles: BrowserProfileList | null;
	pending: boolean;
	error: string | null;
	setProfile: (profile: string) => void;
	createProfile: (name: string) => Outcome;
	deleteProfile: (id: string) => Outcome;
	clearData: (profile: string) => Outcome;
	setAgentPaused: (paused: boolean) => void;
	interruptAgent: () => void;
	forgetSite: (origin: string) => void;
}

export interface SettingsDialogProps {
	settings: DesktopSettings;
	saving: boolean;
	error: string | null;
	effectiveTheme: EffectiveTheme;
	onChangeTheme: (theme: ThemeChoice) => void;
	onUpdateSettings: (patch: SettingsPatch) => Outcome;
	browser: SettingsBrowserProps;
	gates: CapabilityGates | null;
	retention: RetentionWarnings | null;
	mac: boolean;
	initialSection?: SettingsSection;
	onClose: () => void;
}

const SECTIONS: readonly SettingsSection[] = [
	'appearance',
	'browser',
	'sessions',
	'terminal',
	'shortcuts',
];

const THEMES: readonly ThemeChoice[] = ['dark', 'light', 'system'];

const RISK_NOTE =
	"public browsing controls the desktop's in-app browser only. when Nanocoder's own browser is enabled, Nanocoder can still reach public sites under its own approval policy.";

// The index a list key moves to, wrapping at both ends; null for any other key.
function stepIndex(key: string, current: number, count: number): number | null {
	switch (key) {
		case 'ArrowDown':
		case 'ArrowRight':
			return (current + 1) % count;
		case 'ArrowUp':
		case 'ArrowLeft':
			return (current - 1 + count) % count;
		case 'Home':
			return 0;
		case 'End':
			return count - 1;
		default:
			return null;
	}
}

function focusSibling(event: React.KeyboardEvent<HTMLElement>, index: number) {
	const item = event.currentTarget.parentElement?.children[index];
	if (item instanceof HTMLElement) item.focus();
}

function profileLabel(current: string, profiles: BrowserProfileList): string {
	if (current === 'project') return "this project's own profile";
	if (current === 'default') return 'the shared default profile';
	if (current === 'incognito') return 'incognito';
	return `the ${profiles.profiles.find(entry => entry.id === current)?.name ?? 'named'} profile`;
}

function Appearance({
	settings,
	effectiveTheme,
	onChangeTheme,
}: Pick<SettingsDialogProps, 'settings' | 'effectiveTheme' | 'onChangeTheme'>) {
	const {theme} = settings;
	return (
		<>
			<div className="settings-options" role="radiogroup" aria-label="theme">
				{THEMES.map((choice, index) => (
					<button
						key={choice}
						type="button"
						role="radio"
						className="settings-option"
						aria-checked={theme === choice}
						tabIndex={theme === choice ? 0 : -1}
						onClick={() => onChangeTheme(choice)}
						onKeyDown={event => {
							const next = stepIndex(event.key, index, THEMES.length);
							if (next === null) return;
							event.preventDefault();
							focusSibling(event, next);
							onChangeTheme(THEMES[next]);
						}}
					>
						{choice}
					</button>
				))}
			</div>
			<p className="settings-note" role="status">
				{theme === 'system'
					? `stored choice: system · effective theme: ${effectiveTheme} (follows operating system)`
					: `stored choice: ${theme} · effective theme: ${effectiveTheme}`}
			</p>
		</>
	);
}

function DefaultAddress({
	settings,
	onUpdateSettings,
}: Pick<SettingsDialogProps, 'settings' | 'onUpdateSettings'>) {
	const saved = settings.browserDefaultUrl;
	const [draft, setDraft] = React.useState(saved ?? '');
	const [invalid, setInvalid] = React.useState<string | null>(null);
	const noteId = React.useId();
	React.useEffect(() => {
		setDraft(saved ?? '');
		setInvalid(null);
	}, [saved]);
	const savedCheck = validateBrowserDefaultInput(saved ?? '');
	const blocked =
		savedCheck.ok && savedCheck.isPublic && !settings.publicBrowsingEnabled;
	return (
		<section className="settings-group" aria-label="default address">
			<h4>default address</h4>
			<form
				className="settings-row"
				noValidate
				onSubmit={event => {
					event.preventDefault();
					const parsed = validateBrowserDefaultInput(draft);
					if (!parsed.ok) {
						setInvalid(parsed.error);
						return;
					}
					setInvalid(null);
					void onUpdateSettings({browserDefaultUrl: parsed.url});
				}}
			>
				<input
					className="settings-input"
					type="text"
					aria-label="default browser address"
					aria-describedby={noteId}
					aria-invalid={invalid !== null}
					placeholder="localhost:5173"
					spellCheck={false}
					autoComplete="off"
					value={draft}
					onChange={event => {
						setDraft(event.target.value);
						setInvalid(null);
					}}
				/>
				<Button type="submit">save</Button>
				<Button
					aria-label="clear default browser address"
					disabled={saved === null}
					onClick={() => {
						setDraft('');
						setInvalid(null);
						void onUpdateSettings({browserDefaultUrl: null});
					}}
				>
					clear
				</Button>
			</form>
			{invalid && (
				<p className="settings-alert" role="alert">
					{invalid}
				</p>
			)}
			<p id={noteId} className="settings-note">
				opens when the browser tab opens with no page loaded. uses the same
				origin policy and grants no new public-site access.
			</p>
			{blocked && (
				<p className="settings-callout">
					public sites are currently off, so this default address will stay
					blocked until you allow public sites.
				</p>
			)}
		</section>
	);
}

function PublicSites({
	settings,
	gates,
	onUpdateSettings,
}: Pick<SettingsDialogProps, 'settings' | 'gates' | 'onUpdateSettings'>) {
	const noteId = React.useId();
	const gate = gates?.features.nanocoderBrowserOff;
	return (
		<section
			className="settings-group"
			aria-label="public sites and Nanocoder's own browser"
		>
			<h4>public sites and Nanocoder's own browser</h4>
			<label className="settings-check">
				<input
					type="checkbox"
					checked={settings.publicBrowsingEnabled}
					aria-describedby={noteId}
					onChange={event =>
						void onUpdateSettings({publicBrowsingEnabled: event.target.checked})
					}
				/>
				allow public sites
			</label>
			<label className="settings-check">
				<input
					type="checkbox"
					checked={settings.nanocoderBrowserEnabled}
					aria-describedby={noteId}
					onChange={event =>
						void onUpdateSettings({
							nanocoderBrowserEnabled: event.target.checked,
						})
					}
				/>
				nanocoder's own browser
			</label>
			<p id={noteId} className="settings-callout">
				{RISK_NOTE}
			</p>
			{gate && !gate.enabled && (
				<p className="settings-callout">{gate.reason}</p>
			)}
			<p className="settings-note">
				changes to Nanocoder's own browser apply to sessions started or reopened
				afterwards.
			</p>
		</section>
	);
}

function AgentControl({
	settings,
	browser,
}: Pick<SettingsDialogProps, 'settings' | 'browser'>) {
	if (browser.projectId === null)
		return (
			<section className="settings-group" aria-label="agent control">
				<h4>agent control</h4>
				<p className="settings-note">
					open a project to pause agent control or manage saved site access.
				</p>
				{settings.browserAllowedSites.length > 0 && (
					<ul className="settings-list" aria-label="always allowed sites">
						{settings.browserAllowedSites.map(origin => (
							<li key={origin}>{origin}</li>
						))}
					</ul>
				)}
			</section>
		);
	const agent = browser.snapshot?.agent ?? null;
	const sites = agent?.sites ?? settings.browserAllowedSites;
	return (
		<section className="settings-group" aria-label="agent control">
			<h4>agent control</h4>
			{agent ? (
				<div className="settings-row">
					<span role="status">
						{agent.paused ? 'agent control paused' : 'agent control on'}
					</span>
					{agent.busy && (
						<Button onClick={browser.interruptAgent}>stop agent action</Button>
					)}
					<Button onClick={() => browser.setAgentPaused(!agent.paused)}>
						{agent.paused ? 'let the agent continue' : 'take control'}
					</Button>
				</div>
			) : (
				<p className="settings-note" role="status">
					reading the browser state for this project.
				</p>
			)}
			{sites.length > 0 ? (
				<ul className="settings-list" aria-label="always allowed sites">
					{sites.map(origin => (
						<li key={origin} className="settings-row">
							<span className="settings-value">{origin}</span>
							<Button
								aria-label={`forget ${origin}`}
								onClick={() => browser.forgetSite(origin)}
							>
								forget
							</Button>
						</li>
					))}
				</ul>
			) : (
				<p className="settings-note">no public sites are always allowed.</p>
			)}
		</section>
	);
}

function Profiles({
	settings,
	browser,
}: Pick<SettingsDialogProps, 'settings' | 'browser'>) {
	const [confirming, setConfirming] = React.useState<'clear' | 'remove' | null>(
		null,
	);
	const [newName, setNewName] = React.useState('');
	const confirmOrigin = React.useRef<'clear' | 'remove' | null>(null);
	const restoreFocus = React.useRef(false);
	const cancelButton = React.useRef<HTMLButtonElement>(null);
	const clearButton = React.useRef<HTMLButtonElement>(null);
	const removeButton = React.useRef<HTMLButtonElement>(null);
	const {profiles} = browser;

	React.useEffect(() => {
		if (confirming) {
			cancelButton.current?.focus();
			return;
		}
		if (!restoreFocus.current || browser.pending) return;
		restoreFocus.current = false;
		const origin = confirmOrigin.current;
		confirmOrigin.current = null;
		const target =
			origin === 'remove'
				? (removeButton.current ?? clearButton.current)
				: clearButton.current;
		target?.focus();
	}, [confirming, browser.pending]);

	const startConfirm = (kind: 'clear' | 'remove') => {
		confirmOrigin.current = kind;
		setConfirming(kind);
	};
	const endConfirm = (returnFocus = true) => {
		restoreFocus.current = returnFocus;
		setConfirming(null);
	};
	if (browser.projectId === null)
		return (
			<section className="settings-group" aria-label="browser profiles">
				<h4>browser profiles</h4>
				{settings.browserProfiles.length > 0 ? (
					<ul className="settings-list" aria-label="named browser profiles">
						{settings.browserProfiles.map(profile => (
							<li key={profile.id}>{profile.name}</li>
						))}
					</ul>
				) : (
					<p className="settings-note">no named profiles yet.</p>
				)}
				<p className="settings-note">
					open a project to switch profiles, add or remove named profiles, or
					clear profile data.
				</p>
			</section>
		);
	if (!profiles)
		return (
			<section className="settings-group" aria-label="browser profiles">
				<h4>browser profiles</h4>
				<p className="settings-note" role="status">
					reading the profiles for this project.
				</p>
			</section>
		);
	const current = profiles.current;
	const named = profiles.profiles.some(entry => entry.id === current);
	const label = profileLabel(current, profiles);
	return (
		<section className="settings-group" aria-label="browser profiles">
			<h4>browser profiles</h4>
			<div className="settings-row">
				<span>profile for this project</span>
				<Dropdown
					aria-label="browser profile"
					value={current}
					disabled={browser.pending}
					options={[
						{value: 'project', label: "this project's own"},
						{value: 'default', label: 'shared default'},
						...profiles.profiles.map(entry => ({
							value: entry.id,
							label: entry.name,
						})),
						{value: 'incognito', label: 'incognito, not saved'},
					]}
					onChange={value => {
						endConfirm(false);
						browser.setProfile(value);
					}}
				/>
			</div>
			<form
				className="settings-row"
				aria-label="new browser profile"
				onSubmit={event => {
					event.preventDefault();
					void Promise.resolve(browser.createProfile(newName)).then(done => {
						if (done !== false) setNewName('');
					});
				}}
			>
				<input
					className="settings-input"
					type="text"
					aria-label="new profile name"
					placeholder="new profile name"
					maxLength={40}
					value={newName}
					onChange={event => setNewName(event.target.value)}
				/>
				<Button
					type="submit"
					disabled={newName.trim() === '' || browser.pending}
				>
					add profile
				</Button>
			</form>
			{confirming ? (
				<div className="settings-row settings-callout" role="alert">
					<span>
						{confirming === 'clear'
							? `clear data for ${label}? cookies, sign-ins and site data are removed. this cannot be undone.`
							: `remove ${label} and its data? projects using it go back to their own profile.`}
					</span>
					<Button
						aria-disabled={browser.pending || undefined}
						onClick={() => {
							if (browser.pending) return;
							const work =
								confirming === 'clear'
									? browser.clearData(current)
									: browser.deleteProfile(current);
							void Promise.resolve(work).finally(() => endConfirm());
						}}
					>
						{confirming === 'clear' ? 'clear' : 'remove'}
					</Button>
					<Button
						ref={cancelButton}
						aria-disabled={browser.pending || undefined}
						onClick={() => {
							if (browser.pending) return;
							endConfirm();
						}}
					>
						cancel
					</Button>
				</div>
			) : (
				<div className="settings-row">
					<Button
						ref={clearButton}
						disabled={browser.pending}
						onClick={() => startConfirm('clear')}
					>
						clear data
					</Button>
					{named && (
						<Button
							ref={removeButton}
							disabled={browser.pending}
							onClick={() => startConfirm('remove')}
						>
							remove profile
						</Button>
					)}
				</div>
			)}
		</section>
	);
}

function Sessions({retention}: Pick<SettingsDialogProps, 'retention'>) {
	const nearing = retention?.threads.length ?? 0;
	return (
		<>
			{retention ? (
				<>
					<dl className="settings-facts">
						<div>
							<dt>source</dt>
							<dd>
								{retention.reported
									? 'reported by Nanocoder'
									: 'Nanocoder defaults (not yet reported)'}
							</dd>
						</div>
						<div>
							<dt>retention window</dt>
							<dd>{`${retention.retentionDays} days`}</dd>
						</div>
						<div>
							<dt>maximum saved sessions</dt>
							<dd>{`${retention.maxSessions} sessions`}</dd>
						</div>
					</dl>
					{nearing > 0 && (
						<p className="settings-callout">
							{nearing === 1
								? '1 unpinned thread is nearing retention.'
								: `${nearing} unpinned threads are nearing retention.`}
						</p>
					)}
				</>
			) : (
				<p className="settings-note">
					session retention limits are not available yet. open a project to read
					what Nanocoder reports.
				</p>
			)}
			<p className="settings-note">
				Nanocoder owns chat history and session retention. change these limits
				in Nanocoder's own session settings; Nanocoder Desktop does not edit
				Nanocoder configuration.
			</p>
		</>
	);
}

function Terminal({
	settings,
	onUpdateSettings,
}: Pick<SettingsDialogProps, 'settings' | 'onUpdateSettings'>) {
	const noteId = React.useId();
	return (
		<>
			<label className="settings-check">
				<input
					type="checkbox"
					checked={settings.terminalAutoStart}
					aria-describedby={noteId}
					onChange={event =>
						void onUpdateSettings({terminalAutoStart: event.target.checked})
					}
				/>
				start terminal automatically when the drawer opens
			</label>
			<p id={noteId} className="settings-note">
				off by default. when enabled, opening the terminal drawer starts the
				active project's shell through the existing terminal lifecycle once the
				project is trusted and available.
			</p>
		</>
	);
}

export function SettingsDialog(props: SettingsDialogProps) {
	const {settings, browser, onUpdateSettings, onClose} = props;
	const [section, setSection] = React.useState<SettingsSection>(
		props.initialSection ?? 'appearance',
	);
	const id = React.useId();
	const tabId = (name: SettingsSection) => `${id}-tab-${name}`;
	const panelId = `${id}-panel`;
	return (
		<DialogShell
			title="settings"
			closeLabel="close settings"
			className="dialog-shell--settings"
			onClose={onClose}
			footer={<Button onClick={onClose}>close</Button>}
		>
			<div className="settings-layout">
				<div
					className="settings-nav"
					role="tablist"
					aria-label="settings sections"
					aria-orientation="vertical"
				>
					{SECTIONS.map((name, index) => (
						<button
							key={name}
							type="button"
							role="tab"
							id={tabId(name)}
							className="settings-tab"
							aria-selected={section === name}
							aria-controls={panelId}
							tabIndex={section === name ? 0 : -1}
							onClick={() => setSection(name)}
							onKeyDown={event => {
								const next = stepIndex(event.key, index, SECTIONS.length);
								if (next === null) return;
								event.preventDefault();
								focusSibling(event, next);
								setSection(SECTIONS[next]);
							}}
						>
							{name}
						</button>
					))}
				</div>
				<div
					className="settings-body"
					role="tabpanel"
					id={panelId}
					aria-labelledby={tabId(section)}
					tabIndex={0}
				>
					<h3>{section}</h3>
					{props.saving && (
						<p className="settings-note" role="status">
							saving…
						</p>
					)}
					{props.error && (
						<p className="settings-alert" role="alert">
							{props.error}
						</p>
					)}
					{section === 'appearance' && (
						<Appearance
							settings={settings}
							effectiveTheme={props.effectiveTheme}
							onChangeTheme={props.onChangeTheme}
						/>
					)}
					{section === 'browser' && (
						<>
							{browser.error && (
								<p className="settings-alert" role="alert">
									{browser.error}
								</p>
							)}
							<DefaultAddress
								settings={settings}
								onUpdateSettings={onUpdateSettings}
							/>
							<PublicSites
								settings={settings}
								gates={props.gates}
								onUpdateSettings={onUpdateSettings}
							/>
							<AgentControl settings={settings} browser={browser} />
							<Profiles settings={settings} browser={browser} />
						</>
					)}
					{section === 'sessions' && <Sessions retention={props.retention} />}
					{section === 'terminal' && (
						<Terminal settings={settings} onUpdateSettings={onUpdateSettings} />
					)}
					{section === 'shortcuts' && (
						<ShortcutsList
							mac={props.mac}
							note="actions remain available as labelled buttons. custom shortcut editing is planned in a follow-up."
						/>
					)}
				</div>
			</div>
		</DialogShell>
	);
}
