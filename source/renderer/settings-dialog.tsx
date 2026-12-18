import * as React from 'react';
import {profileLabel, profileOptions} from '@/renderer/browser-profile-options';
import {dictionary, dictionaryKey} from '@/renderer/dictation';
import {Dropdown} from '@/renderer/dropdown';
import {Icon} from '@/renderer/icons';
import {
	RuntimeDialogBody,
	RuntimeDialogFooter,
	type RuntimeDialogProps,
} from '@/renderer/runtime-dialog';
import {validateBrowserDefaultInput} from '@/renderer/settings-controller';
import {ShellFrame, useShellLayout} from '@/renderer/shell-frame';
import {readShortcutCapture} from '@/renderer/shortcut-capture';
import {ShortcutsList} from '@/renderer/shortcuts-list';
import type {EffectiveTheme, ThemeChoice} from '@/renderer/theme';
import {Button, Loading} from '@/renderer/ui';
import type {BrowserProfileList, BrowserSnapshot} from '@/shared/browser';
import {bodyFonts, codeFonts} from '@/shared/fonts';
import type {
	CapabilityGates,
	DesktopSettings,
	SettingsPatch,
} from '@/shared/ipc';
import {
	ariaKeyboardChord,
	defaultKeyboardBindings,
	type KeyboardAction,
	keyboardActionLabels,
} from '@/shared/keyboard';
import type {RetentionWarnings} from '@/shared/retention';

function SpeechTerms() {
	const [value, setValue] = React.useState(() => {
		try {
			return localStorage.getItem(dictionaryKey) ?? '';
		} catch {
			return '';
		}
	});
	const [message, setMessage] = React.useState('');
	return (
		<section className="settings-preference">
			<h4>English dictation</h4>
			<div className="settings-panel settings-terms">
				<div>
					<label htmlFor="voice-terms">Technical terms</label>
					<p className="settings-note" id="voice-help">
						Enter one spoken phrase = spelling per line. Leave blank to clear.
					</p>
				</div>
				<textarea
					className="settings-input"
					id="voice-terms"
					rows={3}
					maxLength={4096}
					aria-describedby="voice-help voice-storage"
					placeholder="nano coder = Nanocoder"
					value={value}
					onChange={event => {
						setValue(event.target.value);
						setMessage('');
					}}
				/>
				<div className="settings-row">
					<span className="settings-note" id="voice-storage">
						Saved on this device for both chats.
					</span>
					<Button
						onClick={() => {
							try {
								dictionary(value);
							} catch {
								setMessage(
									'Use up to 64 unique English phrases and single technical terms, such as node js = Node.js.',
								);
								return;
							}
							try {
								localStorage.setItem(dictionaryKey, value.trim());
								setMessage('Terms saved.');
							} catch {
								setMessage('Could not save terms on this device.');
							}
						}}
					>
						Save terms
					</Button>
				</div>
				<span className="settings-note" role="status">
					{message}
				</span>
			</div>
		</section>
	);
}

export type SettingsSection =
	| 'appearance'
	| 'browser'
	| 'sessions'
	| 'terminal'
	| 'runtime'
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
	logoSrc?: string;
	runtime?: RuntimeDialogProps;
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
	'runtime',
	'shortcuts',
];

const THEMES: readonly ThemeChoice[] = ['dark', 'light', 'system'];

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

function Appearance({
	settings,
	effectiveTheme,
	onChangeTheme,
	onUpdateSettings,
}: Pick<
	SettingsDialogProps,
	'settings' | 'effectiveTheme' | 'onChangeTheme' | 'onUpdateSettings'
>) {
	const {theme} = settings;
	const themeLabel = React.useId();
	return (
		<>
			<section className="settings-preference">
				<h4 id={themeLabel}>Theme</h4>
				<div
					className="settings-options"
					role="radiogroup"
					aria-labelledby={themeLabel}
				>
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
				{theme === 'system' && (
					<p className="settings-note" role="status">
						{`System theme is currently ${effectiveTheme}.`}
					</p>
				)}
			</section>
			<section className="settings-preference">
				<h4>Typography</h4>
				<div className="settings-panel">
					<div className="font-choice">
						<span>Body font</span>
						<span className="font-sample">
							Review the changes before sending.
						</span>
						<Dropdown
							aria-label="Body font"
							value={settings.bodyFont}
							options={bodyFonts.map(font => ({value: font, label: font}))}
							placement="down"
							onChange={value =>
								void onUpdateSettings({
									bodyFont: value as (typeof bodyFonts)[number],
								})
							}
						/>
					</div>
					<div className="font-choice">
						<span>Code font</span>
						<code className="font-sample">const changedFiles = 3;</code>
						<Dropdown
							aria-label="Code font"
							value={settings.codeFont}
							options={codeFonts.map(font => ({value: font, label: font}))}
							placement="down"
							onChange={value =>
								void onUpdateSettings({
									codeFont: value as (typeof codeFonts)[number],
								})
							}
						/>
					</div>
				</div>
			</section>
			<section className="settings-preference">
				<h4>Messages</h4>
				<label className="settings-check">
					<input
						type="checkbox"
						checked={settings.showTokenUsage}
						onChange={event =>
							void onUpdateSettings({showTokenUsage: event.target.checked})
						}
					/>
					show token usage, cost and duration below responses
				</label>
			</section>
			{typeof window !== 'undefined' && window.desktop?.dictation && (
				<SpeechTerms />
			)}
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
	const publicNoteId = React.useId();
	const agentNoteId = React.useId();
	const gate = gates?.features.nanocoderBrowserOff;
	return (
		<section
			className="settings-group"
			aria-label="public sites and Nanocoder's own browser"
		>
			<h4>Browser permissions</h4>
			<div className="settings-permission">
				<label className="settings-check">
					<input
						type="checkbox"
						checked={settings.publicBrowsingEnabled}
						aria-describedby={publicNoteId}
						onChange={event =>
							void onUpdateSettings({
								publicBrowsingEnabled: event.target.checked,
							})
						}
					/>
					allow public sites
				</label>
				<p id={publicNoteId} className="settings-note">
					public browsing controls the desktop's in-app browser only.
				</p>
			</div>
			<div className="settings-permission">
				<label className="settings-check">
					<input
						type="checkbox"
						checked={settings.nanocoderBrowserEnabled}
						aria-describedby={agentNoteId}
						onChange={event =>
							void onUpdateSettings({
								nanocoderBrowserEnabled: event.target.checked,
							})
						}
					/>
					Nanocoder's own browser
				</label>
				<p id={agentNoteId} className="settings-note">
					when Nanocoder's own browser is enabled, Nanocoder can still reach
					public sites under its own approval policy. the change applies when
					you start or reopen a session.
				</p>
				{gate && !gate.enabled && (
					<p className="settings-callout">{gate.reason}</p>
				)}
			</div>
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
				<Loading className="settings-note">
					reading the browser state for this project…
				</Loading>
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
				<Loading className="settings-note">
					reading the profiles for this project…
				</Loading>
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
					options={profileOptions(profiles)}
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
					<div className="settings-section-heading">
						<h4>Session retention</h4>
						<span className="settings-note">
							{retention.reported
								? 'reported by Nanocoder'
								: 'Nanocoder defaults (not yet reported)'}
						</span>
					</div>
					<dl className="settings-facts">
						<div>
							<dt>retention window</dt>
							<dd>{`${retention.retentionDays} ${retention.retentionDays === 1 ? 'day' : 'days'}`}</dd>
						</div>
						<div>
							<dt>maximum saved sessions</dt>
							<dd>{`${retention.maxSessions} ${retention.maxSessions === 1 ? 'session' : 'sessions'}`}</dd>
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
				Change these limits in Nanocoder's session settings.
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
		<div className="settings-panel">
			<label className="settings-check">
				<input
					type="checkbox"
					checked={settings.terminalAutoStart}
					aria-describedby={noteId}
					onChange={event =>
						void onUpdateSettings({terminalAutoStart: event.target.checked})
					}
				/>
				start terminal automatically when the terminal tab opens
			</label>
			<p id={noteId} className="settings-note">
				The project must be trusted and available.
			</p>
		</div>
	);
}

function Shortcuts({
	settings: {keyboardBindings},
	mac,
	saving,
	onUpdateSettings,
}: Pick<
	SettingsDialogProps,
	'settings' | 'mac' | 'saving' | 'onUpdateSettings'
>) {
	const [active, setActive] = React.useState<KeyboardAction | null>(null);
	const [message, setMessage] = React.useState('');
	const instructionsId = React.useId();

	const endCapture = () => {
		setActive(null);
		setMessage('');
	};

	const captureKeyDown = (
		event: React.KeyboardEvent<HTMLButtonElement>,
		action: KeyboardAction,
	) => {
		if (active !== action) return;
		event.stopPropagation();
		const result = readShortcutCapture(
			event.nativeEvent,
			mac,
			keyboardBindings,
			action,
		);
		if (result.kind === 'tab') return;
		event.preventDefault();
		if (result.kind === 'refused') setMessage(result.message);
		if (result.kind === 'cancel') endCapture();
		if (result.kind === 'save' && !saving) {
			endCapture();
			if (result.bindings[action] !== keyboardBindings[action])
				void onUpdateSettings({keyboardBindings: result.bindings});
		}
	};

	return (
		<div className="settings-shortcuts">
			<div>
				<div className="settings-row settings-shortcut-tools">
					<p id={instructionsId} className="settings-note">
						Activate a change button, then press the new shortcut. Escape
						cancels.
					</p>
					<Button
						aria-disabled={saving || undefined}
						onClick={() => {
							if (saving) return;
							endCapture();
							void onUpdateSettings({
								keyboardBindings: defaultKeyboardBindings,
							});
						}}
					>
						reset shortcuts to defaults
					</Button>
				</div>
				<div role="alert">
					{message && <p className="settings-alert">{message}</p>}
				</div>
			</div>
			<ShortcutsList
				mac={mac}
				bindings={keyboardBindings}
				renderBinding={(action, chord) => {
					const capturing = active === action;
					const chordId = `${instructionsId}-${action}`;
					return (
						<button
							type="button"
							className="settings-option settings-shortcut-change"
							aria-label={`change shortcut for ${keyboardActionLabels[action]}`}
							aria-describedby={`${chordId} ${instructionsId}`}
							aria-pressed={capturing}
							aria-disabled={saving || undefined}
							onClick={event => {
								if (saving) return;
								event.currentTarget.focus();
								setMessage('');
								setActive(capturing ? null : action);
							}}
							onBlur={() => {
								if (capturing) endCapture();
							}}
							onKeyDown={event => captureKeyDown(event, action)}
						>
							<kbd aria-hidden="true">{chord}</kbd>
							<span className="overlay-sr-only" id={chordId}>
								Current shortcut{' '}
								{ariaKeyboardChord(keyboardBindings[action], mac)}.
							</span>
							<span>{capturing ? 'press keys' : 'change'}</span>
						</button>
					);
				}}
			/>
		</div>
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
	const layout = useShellLayout();
	return (
		<ShellFrame
			layout={layout}
			settings
			logoSrc={props.logoSrc}
			title="Nanocoder Desktop"
			sidebar={
				<>
					<button
						className="settings-back"
						type="button"
						onClick={onClose}
						aria-label="back to workspace"
						title="Back to workspace"
					>
						<Icon name="back" />
						<span>Back to workspace</span>
					</button>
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
								aria-label={name}
								title={name}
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
								<Icon
									name={
										(
											{
												appearance: 'sun',
												browser: 'browser',
												sessions: 'archive',
												terminal: 'terminal',
												runtime: 'runtime',
												shortcuts: 'keyboard',
											} as const
										)[name]
									}
								/>
								<span>{name}</span>
							</button>
						))}
					</div>
				</>
			}
		>
			<div className="shell-main-area">
				<header className="shell-title-bar">
					<div className="shell-identity">
						<h2>{section}</h2>
					</div>
				</header>
				<div
					key={section}
					className="settings-body"
					role="tabpanel"
					id={panelId}
					aria-labelledby={tabId(section)}
					tabIndex={0}
				>
					{props.saving && <Loading className="settings-note">saving…</Loading>}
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
							onUpdateSettings={onUpdateSettings}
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
					{section === 'runtime' && props.runtime && (
						<>
							<h4>Agent connection</h4>
							<RuntimeDialogBody {...props.runtime} />
							<div className="settings-row">
								<RuntimeDialogFooter {...props.runtime} onClose={onClose} />
							</div>
						</>
					)}
					{section === 'shortcuts' && (
						<Shortcuts
							settings={settings}
							mac={props.mac}
							saving={props.saving}
							onUpdateSettings={onUpdateSettings}
						/>
					)}
				</div>
			</div>
		</ShellFrame>
	);
}
