import {addressToUrl} from '@/shared/browser-address';
import type {DesktopApi} from '@/shared/desktop-api';
import type {DesktopSettings, IpcResult, SettingsPatch} from '@/shared/ipc';
import {defaultKeyboardBindings} from '@/shared/keyboard';

export const defaultWorkspaceSettings: DesktopSettings = {
	publicBrowsingEnabled: false,
	defaultMode: 'normal',
	editor: 'system',
	nanocoderOverridePath: null,
	theme: 'dark',
	bodyFont: 'SF Pro',
	codeFont: 'Fira Code',
	browserProfiles: [],
	browserAssignments: {},
	nanocoderBrowserEnabled: false,
	browserAllowedSites: [],
	browserDefaultUrl: null,
	terminalAutoStart: false,
	keyboardBindings: defaultKeyboardBindings,
};

export type SettingsBridge = Pick<DesktopApi, 'getSettings' | 'updateSettings'>;

export interface SettingsState {
	settings: DesktopSettings;
	loaded: boolean;
	saving: boolean;
	error: string | null;
}

export class SettingsController {
	readonly #bridge: SettingsBridge;
	readonly #listeners = new Set<() => void>();
	#state: SettingsState = {
		settings: defaultWorkspaceSettings,
		loaded: false,
		saving: false,
		error: null,
	};
	#sequence = 0;
	#applied = 0;
	#pending = 0;
	#generation = 0;

	constructor(bridge: SettingsBridge) {
		this.#bridge = bridge;
	}

	snapshot(): SettingsState {
		return this.#state;
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	async load(): Promise<void> {
		const generation = this.#generation;
		const sequence = ++this.#sequence;
		let result: IpcResult<DesktopSettings>;
		try {
			result = await this.#bridge.getSettings({});
		} catch {
			result = failure('settings could not be read.');
		}
		// A read that began before an update or a sync holds older settings.
		if (generation !== this.#generation || sequence !== this.#sequence) return;
		if (result.ok) {
			this.#applied = sequence;
			this.#set({settings: result.value, loaded: true, error: null});
		} else this.#set({error: result.error.message});
	}

	async update(patch: SettingsPatch): Promise<IpcResult<DesktopSettings>> {
		const generation = this.#generation;
		const sequence = ++this.#sequence;
		this.#pending += 1;
		this.#set({saving: true});
		let result: IpcResult<DesktopSettings>;
		try {
			result = await this.#bridge.updateSettings({patch});
		} catch {
			result = failure('settings could not be saved.');
		}
		if (generation !== this.#generation) return result;
		this.#pending -= 1;
		const saving = this.#pending > 0;
		if (result.ok && sequence > this.#applied) {
			this.#applied = sequence;
			this.#set({
				settings: result.value,
				loaded: true,
				saving,
				error: null,
			});
		} else if (!result.ok && sequence === this.#sequence)
			this.#set({saving, error: result.error.message});
		else this.#set({saving});
		return result;
	}

	sync(settings: DesktopSettings): void {
		this.#applied = ++this.#sequence;
		this.#set({settings, loaded: true, error: null});
	}

	dispose(): void {
		this.#generation += 1;
		this.#applied = ++this.#sequence;
		this.#pending = 0;
		this.#state = {...this.#state, saving: false};
		this.#listeners.clear();
	}

	#set(patch: Partial<SettingsState>): void {
		this.#state = {...this.#state, ...patch};
		for (const listener of [...this.#listeners]) listener();
	}
}

function failure(message: string): IpcResult<DesktopSettings> {
	return {ok: false, error: {code: 'INTERNAL', message, retryable: true}};
}

const BROWSER_DEFAULT_LIMIT = 2048;
const BROWSER_DEFAULT_ERROR =
	'enter a web address starting with http:// or https://, without credentials.';

export type BrowserDefaultInput =
	| {ok: true; url: string | null; isPublic: boolean}
	| {ok: false; error: string};

function hasControlCharacter(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

// The same loopback hosts as the main origin policy, so the public note never disagrees with it.
function isLoopbackHost(host: string): boolean {
	return (
		host === 'localhost' ||
		host === '[::1]' ||
		host === '::1' ||
		/^127(\.\d{1,3}){3}$/.test(host)
	);
}

export function validateBrowserDefaultInput(raw: string): BrowserDefaultInput {
	const value = raw.trim();
	if (value === '') return {ok: true, url: null, isPublic: false};
	const refused = {ok: false, error: BROWSER_DEFAULT_ERROR} as const;
	if (hasControlCharacter(value)) return refused;
	const candidate = addressToUrl(value);
	if (candidate.length > BROWSER_DEFAULT_LIMIT) return refused;
	let url: URL;
	try {
		url = new URL(candidate);
	} catch {
		return refused;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return refused;
	if (url.username !== '' || url.password !== '') return refused;
	return {ok: true, url: candidate, isPublic: !isLoopbackHost(url.hostname)};
}

export class OpenCycleGate {
	#cycle = 0;
	#open = false;
	#attempted: number | null = null;

	claim(open: boolean, ready: boolean): boolean {
		if (!open) {
			this.#open = false;
			this.#attempted = null;
			return false;
		}
		if (!this.#open) {
			this.#open = true;
			this.#cycle += 1;
		}
		if (!ready || this.#attempted === this.#cycle) return false;
		this.#attempted = this.#cycle;
		return true;
	}

	consume(): void {
		this.#attempted = this.#cycle;
	}

	consumeNextOpen(): void {
		this.#open = true;
		this.#cycle += 1;
		this.#attempted = this.#cycle;
	}
}

export function shouldOpenBrowserDefault(input: {
	browserTabOpen: boolean;
	projectId: string | null;
	defaultUrl: string | null;
	snapshot: {
		projectId: string;
		status: string;
		url: string | null;
		blocked: unknown;
	} | null;
	pending: boolean;
	loading: boolean;
}): boolean {
	const {snapshot} = input;
	return Boolean(
		input.browserTabOpen &&
			input.projectId &&
			input.defaultUrl &&
			!input.pending &&
			!input.loading &&
			snapshot &&
			snapshot.projectId === input.projectId &&
			snapshot.status === 'closed' &&
			!snapshot.url &&
			!snapshot.blocked,
	);
}

export function shouldAutoStartTerminal(input: {
	terminalOpen: boolean;
	autoStart: boolean;
	projectId: string | null;
	disabledReason?: string;
	snapshot: {projectId: string; status: string} | null;
	pending: boolean;
	loading: boolean;
}): boolean {
	const {snapshot} = input;
	return Boolean(
		input.terminalOpen &&
			input.autoStart &&
			input.projectId &&
			!input.disabledReason &&
			!input.pending &&
			!input.loading &&
			snapshot &&
			snapshot.projectId === input.projectId &&
			snapshot.status === 'stopped',
	);
}
