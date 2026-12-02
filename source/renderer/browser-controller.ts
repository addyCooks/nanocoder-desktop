import type {
	BrowserApi,
	BrowserBounds,
	BrowserNavigation,
	BrowserProfileList,
	BrowserSnapshot,
} from '@/shared/browser';
import {addressToUrl} from '@/shared/browser-address';
import type {DesktopSettings, IpcResult} from '@/shared/ipc';

export interface BrowserBridge {
	browser: BrowserApi;
	getSettings(
		request: Record<string, never>,
	): Promise<IpcResult<DesktopSettings>>;
	updateSettings(request: {
		patch: Partial<
			Pick<DesktopSettings, 'publicBrowsingEnabled' | 'nanocoderBrowserEnabled'>
		>;
	}): Promise<IpcResult<DesktopSettings>>;
}

export interface BrowserState {
	projectId: string | null;
	snapshot: BrowserSnapshot | null;
	publicSites: boolean;
	nanocoderBrowser: boolean;
	profiles: BrowserProfileList | null;
	loading: boolean;
	pending: boolean;
	error: string | null;
}

const sameBounds = (
	left: BrowserBounds | null,
	right: BrowserBounds | null,
): boolean =>
	left === right ||
	(left !== null &&
		right !== null &&
		left.x === right.x &&
		left.y === right.y &&
		left.width === right.width &&
		left.height === right.height);

type BrowserSettingsPatch = Partial<
	Pick<DesktopSettings, 'publicBrowsingEnabled' | 'nanocoderBrowserEnabled'>
>;

export type BrowserSettingsWriter = (
	patch: BrowserSettingsPatch,
) => Promise<IpcResult<DesktopSettings>>;

export class BrowserController {
	private state: BrowserState = {
		projectId: null,
		snapshot: null,
		publicSites: false,
		nanocoderBrowser: false,
		profiles: null,
		loading: false,
		pending: false,
		error: null,
	};
	private epoch = 0;
	private disposed = false;
	private sentBounds: BrowserBounds | null | undefined;
	private wantedBounds: BrowserBounds | null | undefined;
	private readonly unsubscribe: () => void;
	private readonly listeners = new Set<() => void>();

	constructor(
		private readonly bridge: BrowserBridge,
		private readonly changed: (state: BrowserState) => void,
		private readonly saveExternalSettings?: BrowserSettingsWriter,
	) {
		this.unsubscribe = bridge.browser.onEvent(event => {
			if (event.type !== 'snapshot') return;
			this.apply(event.snapshot);
		});
	}

	syncSettings(
		settings: Pick<
			DesktopSettings,
			'publicBrowsingEnabled' | 'nanocoderBrowserEnabled'
		>,
	): void {
		if (this.disposed) return;
		if (
			this.state.publicSites === settings.publicBrowsingEnabled &&
			this.state.nanocoderBrowser === settings.nanocoderBrowserEnabled
		)
			return;
		this.update({
			publicSites: settings.publicBrowsingEnabled,
			nanocoderBrowser: settings.nanocoderBrowserEnabled,
		});
	}

	getState = (): BrowserState => this.state;

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	async select(projectId: string | null): Promise<void> {
		const epoch = ++this.epoch;
		this.sentBounds = undefined;
		this.update({
			projectId,
			snapshot: null,
			profiles: null,
			loading: projectId !== null,
			pending: false,
			error: null,
		});
		if (!projectId) return;
		try {
			const [snapshot, settings, profiles] = await Promise.all([
				this.bridge.browser.get({projectId}),
				this.saveExternalSettings
					? Promise.resolve(undefined)
					: this.bridge.getSettings({}).catch(() => undefined),
				this.bridge.browser.profiles({projectId}).catch(() => undefined),
			]);
			if (!this.current(epoch)) return;
			if (settings?.ok)
				this.update({
					publicSites: settings.value.publicBrowsingEnabled,
					nanocoderBrowser: settings.value.nanocoderBrowserEnabled,
				});
			if (profiles?.ok) this.update({profiles: profiles.value});
			if (snapshot.ok) this.apply(snapshot.value);
			else this.update({error: snapshot.error.message});
			if (this.wantedBounds !== undefined) this.setBounds(this.wantedBounds);
		} catch {
			if (this.current(epoch))
				this.update({error: 'The browser could not be loaded'});
		} finally {
			if (this.current(epoch)) this.update({loading: false});
		}
	}

	async open(input: string): Promise<boolean> {
		const url = addressToUrl(input);
		if (url === '') return false;
		return this.request(projectId =>
			this.bridge.browser.open({projectId, url}),
		);
	}

	navigate(action: BrowserNavigation): Promise<boolean> {
		return this.request(projectId =>
			this.bridge.browser.navigate({projectId, action}),
		);
	}

	async setProfile(profile: string): Promise<boolean> {
		const changed = await this.request(projectId =>
			this.bridge.browser.setProfile({projectId, profile}),
		);
		if (changed) await this.refreshProfiles();
		return changed;
	}

	createProfile(name: string): Promise<boolean> {
		return this.profileRequest(projectId =>
			this.bridge.browser.createProfile({projectId, name}),
		);
	}

	deleteProfile(id: string): Promise<boolean> {
		return this.profileRequest(projectId =>
			this.bridge.browser.deleteProfile({projectId, id}),
		);
	}

	clearData(profile: string): Promise<boolean> {
		return this.request(projectId =>
			this.bridge.browser.clearData({projectId, profile}),
		);
	}

	async setAgentPaused(paused: boolean): Promise<boolean> {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return false;
		return this.snapshotCall(
			() => this.bridge.browser.setAgentPaused({projectId, paused}),
			'Agent control could not be changed',
		);
	}

	async interruptAgent(): Promise<boolean> {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return false;
		return this.snapshotCall(
			() => this.bridge.browser.interruptAgent({projectId}),
			'The agent action could not be stopped',
		);
	}

	async forgetSite(origin: string): Promise<boolean> {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return false;
		return this.snapshotCall(
			() => this.bridge.browser.forgetSite({projectId, origin}),
			'The site could not be forgotten',
		);
	}

	private async snapshotCall(
		call: () => Promise<IpcResult<BrowserSnapshot>>,
		failure: string,
	): Promise<boolean> {
		const epoch = this.epoch;
		try {
			const result = await call();
			if (!this.current(epoch)) return false;
			if (!result.ok) {
				this.update({error: result.error.message});
				return false;
			}
			this.apply(result.value);
			return true;
		} catch {
			if (this.current(epoch)) this.update({error: failure});
			return false;
		}
	}

	async openExternal(): Promise<boolean> {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return false;
		const epoch = this.epoch;
		try {
			const result = await this.bridge.browser.openExternal({projectId});
			if (!this.current(epoch)) return false;
			if (!result.ok) {
				this.update({error: result.error.message});
				return false;
			}
			return result.value.opened;
		} catch {
			if (this.current(epoch))
				this.update({error: 'The page could not be opened outside'});
			return false;
		}
	}

	setPublicSites(enabled: boolean): Promise<boolean> {
		return this.saveSetting({publicBrowsingEnabled: enabled});
	}

	setNanocoderBrowser(enabled: boolean): Promise<boolean> {
		return this.saveSetting({nanocoderBrowserEnabled: enabled});
	}

	private async saveSetting(patch: BrowserSettingsPatch): Promise<boolean> {
		if (this.disposed) return false;
		try {
			const result = this.saveExternalSettings
				? await this.saveExternalSettings(patch)
				: await this.bridge.updateSettings({patch});
			if (this.disposed) return false;
			if (!result.ok) {
				this.update({error: result.error.message});
				return false;
			}
			// When settings live in a shared controller, syncSettings carries the
			// authoritative state so a delayed reply cannot roll back a newer write.
			if (!this.saveExternalSettings)
				this.update({
					publicSites: result.value.publicBrowsingEnabled,
					nanocoderBrowser: result.value.nanocoderBrowserEnabled,
				});
			return true;
		} catch {
			if (!this.disposed)
				this.update({error: 'The setting could not be saved'});
			return false;
		}
	}

	async allowAndOpen(url: string): Promise<boolean> {
		return (await this.setPublicSites(true)) && this.open(url);
	}

	setBounds(bounds: BrowserBounds | null): void {
		this.wantedBounds = bounds;
		const {projectId} = this.state;
		if (!projectId || this.disposed) return;
		if (this.sentBounds !== undefined && sameBounds(this.sentBounds, bounds))
			return;
		this.sentBounds = bounds;
		void this.bridge.browser.setBounds({projectId, bounds}).catch(() => {});
	}

	dispose(): void {
		this.disposed = true;
		++this.epoch;
		this.listeners.clear();
		this.unsubscribe();
	}

	private async request(
		send: (projectId: string) => Promise<IpcResult<BrowserSnapshot>>,
	): Promise<boolean> {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return false;
		const epoch = this.epoch;
		this.update({pending: true, error: null});
		try {
			const result = await send(projectId);
			if (!this.current(epoch)) return false;
			if (!result.ok) {
				this.update({error: result.error.message});
				return false;
			}
			this.apply(result.value);
			return true;
		} catch {
			if (this.current(epoch))
				this.update({error: 'The browser request failed'});
			return false;
		} finally {
			if (this.current(epoch)) this.update({pending: false});
		}
	}

	private async refreshProfiles(): Promise<void> {
		const {projectId} = this.state;
		if (!projectId) return;
		const epoch = this.epoch;
		try {
			const result = await this.bridge.browser.profiles({projectId});
			if (this.current(epoch) && result.ok)
				this.update({profiles: result.value});
		} catch {}
	}

	private async profileRequest(
		send: (projectId: string) => Promise<IpcResult<BrowserProfileList>>,
	): Promise<boolean> {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return false;
		const epoch = this.epoch;
		this.update({pending: true, error: null});
		try {
			const result = await send(projectId);
			if (!this.current(epoch)) return false;
			if (!result.ok) {
				this.update({error: result.error.message});
				return false;
			}
			this.update({profiles: result.value});
			return true;
		} catch {
			if (this.current(epoch))
				this.update({error: 'The browser request failed'});
			return false;
		} finally {
			if (this.current(epoch)) this.update({pending: false});
		}
	}

	private apply(snapshot: BrowserSnapshot): void {
		if (snapshot.projectId !== this.state.projectId) return;
		if (snapshot.sequence <= (this.state.snapshot?.sequence ?? -1)) return;
		this.update({snapshot});
	}

	private current(epoch: number): boolean {
		return !this.disposed && epoch === this.epoch;
	}

	private update(patch: Partial<BrowserState>): void {
		this.state = {...this.state, ...patch};
		this.changed(this.state);
		for (const listener of this.listeners) listener();
	}
}
