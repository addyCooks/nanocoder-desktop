import {
	BROWSER_FIND_QUERY_LIMIT,
	type BrowserApi,
	type BrowserBounds,
	type BrowserEvent,
	type BrowserFindRequest,
	type BrowserNavigation,
	type BrowserProfileList,
	type BrowserSnapshot,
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
	pages?: ReadonlyMap<string, BrowserSnapshot>;
	projectId: string | null;
	snapshot: BrowserSnapshot | null;
	find: BrowserFindState | null;
	publicSites: boolean;
	nanocoderBrowser: boolean;
	profiles: BrowserProfileList | null;
	loading: boolean;
	pending: boolean;
	error: string | null;
}

interface BrowserFindState {
	query: string;
	matches: number;
	activeMatch: number;
	status: 'searching' | 'unavailable' | null;
	focusRequest: number;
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
		find: null,
		publicSites: false,
		nanocoderBrowser: false,
		profiles: null,
		loading: false,
		pending: false,
		error: null,
	};
	private epoch = 0;
	private tabId = 'browser';
	private readonly tabs = new Set(['browser']);
	private requests = 0;
	private disposed = false;
	private findRequestId = 0;
	private pendingFind: number | null = null;
	private findFocusRequest = 0;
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
			if (event.type === 'snapshot') this.apply(event.snapshot);
			else this.applyFind(event);
		});
	}

	selectTab(id: string) {
		const {projectId, pages} = this.state;
		if (!projectId || this.disposed || id === this.tabId) return;
		++this.epoch;
		this.tabs.add(id);
		this.tabId = id;
		this.sentBounds = undefined;
		this.pendingFind = null;
		this.update({
			snapshot: pages?.get(id) ?? null,
			find: null,
			loading: false,
			pending: false,
			error: null,
		});
		void this.request(projectId =>
			this.bridge.browser.tab({projectId, id, action: 'select'}),
		);
		if (this.wantedBounds !== undefined) this.setBounds(this.wantedBounds);
	}

	closeTab(id: string) {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return;
		this.tabs.delete(id);
		const pages = new Map(this.state.pages);
		pages.delete(id);
		if (id === this.tabId) {
			++this.epoch;
			this.tabId = '';
			this.pendingFind = null;
			this.update({snapshot: null, find: null, pending: false, error: null});
		}
		this.update({pages});
		void this.bridge.browser
			.tab({projectId, id, action: 'close'})
			.catch(() => {});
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
		this.tabId = 'browser';
		this.tabs.clear();
		this.tabs.add(this.tabId);
		this.sentBounds = undefined;
		this.pendingFind = null;
		this.update({
			projectId,
			pages: new Map(),
			snapshot: null,
			find: null,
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

	openFind(projectId: string | null): boolean {
		if (!this.findPage(projectId)) return false;
		this.update({
			find: {
				...(this.state.find ?? {
					query: '',
					matches: 0,
					activeMatch: 0,
					status: null,
				}),
				focusRequest: ++this.findFocusRequest,
			},
		});
		return true;
	}

	setFindQuery(value: string): void {
		const page = this.findPage();
		const find = this.state.find;
		const query = value.slice(0, BROWSER_FIND_QUERY_LIMIT);
		if (!page || !find || find.query === query) return;
		this.update({
			find: {
				...find,
				query,
				matches: 0,
				activeMatch: 0,
				status: query ? 'searching' : null,
			},
		});
		if (query)
			this.sendFind({
				...page,
				action: 'start',
				query,
				requestId: ++this.findRequestId,
			});
		else this.sendFind({...page, action: 'stop', focusPage: false});
	}

	stepFind(action: 'next' | 'previous'): void {
		const page = this.findPage();
		if (!page || !this.state.find?.matches) return;
		this.sendFind({...page, action, requestId: ++this.findRequestId});
	}

	closeFind(): void {
		const page = this.findPage();
		if (!page || !this.state.find) return;
		this.update({find: null});
		this.sendFind({...page, action: 'stop', focusPage: true});
	}

	private findPage(projectId = this.state.projectId) {
		const target = this.state.snapshot?.findTarget;
		if (
			this.disposed ||
			!projectId ||
			projectId !== this.state.projectId ||
			target == null ||
			this.sentBounds === null
		)
			return null;
		return {projectId, target};
	}

	private applyFind(event: Exclude<BrowserEvent, {type: 'snapshot'}>): void {
		if (this.findPage(event.projectId)?.target !== event.target) return;
		if (event.type === 'find-open') {
			this.openFind(event.projectId);
			return;
		}
		const find = this.state.find;
		if (!find || event.requestId !== this.pendingFind) return;
		this.pendingFind = null;
		this.update({
			find: {
				...find,
				matches: event.matches,
				activeMatch: event.activeMatch,
				status: null,
			},
		});
	}

	private sendFind(request: BrowserFindRequest): void {
		const requestId = request.action === 'stop' ? null : request.requestId;
		this.pendingFind = requestId;
		const failed = () => {
			const find = this.state.find;
			if (
				this.disposed ||
				!find ||
				requestId === null ||
				requestId !== this.pendingFind
			)
				return;
			this.pendingFind = null;
			this.update({
				find: {...find, matches: 0, activeMatch: 0, status: 'unavailable'},
			});
		};
		void this.bridge.browser.find(request).then(result => {
			if (!result.ok) failed();
		}, failed);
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

	async still(): Promise<string | null> {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return null;
		const result = await this.bridge.browser.still({projectId});
		return result.ok ? result.value : null;
	}

	setBounds(bounds: BrowserBounds | null): void {
		this.wantedBounds = bounds;
		const {projectId} = this.state;
		if (!projectId || this.disposed) return;
		if (this.sentBounds !== undefined && sameBounds(this.sentBounds, bounds))
			return;
		this.sentBounds = bounds;
		if (bounds === null && this.state.find) {
			this.pendingFind = null;
			this.update({find: null});
		}
		void this.bridge.browser.setBounds({projectId, bounds}).catch(() => {});
	}

	dispose(): void {
		this.disposed = true;
		++this.epoch;
		this.pendingFind = null;
		this.state = {...this.state, find: null};
		this.listeners.clear();
		this.unsubscribe();
	}

	private async request(
		send: (projectId: string) => Promise<IpcResult<BrowserSnapshot>>,
	): Promise<boolean> {
		const {projectId} = this.state;
		if (!projectId || this.disposed) return false;
		const epoch = this.epoch;
		// A newer request replaces this one, so only the latest may report back.
		const request = ++this.requests;
		const latest = () => this.current(epoch) && request === this.requests;
		this.update({pending: true, error: null});
		try {
			const result = await send(projectId);
			if (!latest()) return false;
			if (!result.ok) {
				this.update({error: result.error.message});
				return false;
			}
			this.apply(result.value);
			return true;
		} catch {
			if (latest()) this.update({error: 'The browser request failed'});
			return false;
		} finally {
			if (latest()) this.update({pending: false});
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
		const id = snapshot.tabId ?? 'browser';
		if (
			!this.tabs.has(id) ||
			snapshot.sequence <= (this.state.pages?.get(id)?.sequence ?? -1)
		)
			return;
		const pages = new Map(this.state.pages);
		pages.set(id, snapshot);
		if (id !== this.tabId) {
			this.update({pages});
			return;
		}
		if (snapshot.findTarget !== this.state.snapshot?.findTarget) {
			this.pendingFind = null;
			this.update({pages, snapshot, find: null});
		} else this.update({pages, snapshot});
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
