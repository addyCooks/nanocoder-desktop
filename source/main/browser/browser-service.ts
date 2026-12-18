import path from 'node:path';
import {
	type AgentContext,
	type AgentPolicy,
	AgentRefusal,
	localOnlyPolicy,
} from '@/main/browser/agent-policy';
import {checkPage, pageOrigin, pageSecurity} from '@/main/browser/origin';
import {
	type BrowserProfileRef,
	browserPartition,
	browserWebPreferences,
	parseProfileKey,
	profileKey,
} from '@/main/browser/profile';
import type {BrowserProfiles} from '@/main/browser/profiles';
import type {SiteAccess} from '@/main/browser/site-access';
import {IpcFailure} from '@/main/ipc/handle-request';
import {
	BROWSER_BOUNDS_LIMIT,
	BROWSER_FIND_MATCH_LIMIT,
	type BrowserAgentActivity,
	type BrowserBlockReason,
	type BrowserBounds,
	type BrowserDownload,
	type BrowserEvent,
	type BrowserFindRequest,
	type BrowserProfileList,
	type BrowserRequests,
	type BrowserSnapshot,
} from '@/shared/browser';

const TITLE_LIMIT = 200;
const URL_LIMIT = 2_048;
const DOWNLOAD_LIMIT = 5;
const FILE_NAME_LIMIT = 120;

export interface BrowserDownloadItem {
	url: string;
	filename: string;
	totalBytes: number;
	setDestination(options: {defaultPath: string; title: string}): void;
	cancel(): void;
	onProgress(listener: (received: number, total: number) => void): void;
	onDone(
		listener: (state: 'completed' | 'cancelled' | 'interrupted') => void,
	): void;
}

function safeFileName(raw: string): string {
	const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '');
	const base = (cleaned.split(/[\\/]/).pop() ?? '')
		.trim()
		.replace(/[. ]+$/, '');
	if (base === '') return 'download';
	const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base);
	return `${reserved ? '_' : ''}${base}`.slice(0, FILE_NAME_LIMIT);
}

const LOAD_FAILED = 'The page could not load';

// Short reasons for the failures people meet most. The code itself is never shown, and any
// other failure keeps the generic text.
function loadFailureReason(code: number | undefined): string {
	if (code === undefined) return LOAD_FAILED;
	if (code <= -200 && code > -300)
		return code === -201
			? "The site's certificate is not valid for the current date"
			: "The site's certificate is not trusted";
	switch (code) {
		case -102:
			return 'Nothing is listening at that address';
		case -105:
			return 'That address could not be found';
		case -106:
			return 'There is no internet connection';
		case -7:
		case -118:
			return 'The page took too long to answer';
		case -312:
			return 'That port is blocked by the browser';
		default:
			return LOAD_FAILED;
	}
}

export interface BrowserPage {
	favicon?: string | null;
	url: string;
	title: string;
	canGoBack: boolean;
	canGoForward: boolean;
}

export interface BrowserViewHooks {
	allow(url: string): boolean;
	// Whether an embedded frame may load this address; never reported as a page block.
	frame(url: string): boolean;
	// Whether a request from the page may go ahead; only agent actions restrict it, and may ask.
	request(method: string, url: string): boolean | Promise<boolean>;
	navigationStarted(): void;
	navigated(page: BrowserPage, kind?: 'document' | 'in-page'): void;
	loading(loading: boolean): void;
	openFind(): boolean;
	foundInPage(result: {
		requestId: number;
		matches: number;
		activeMatchOrdinal: number;
		finalUpdate: boolean;
	}): void;
	failed(code?: number): void;
	popup(url: string): void;
	download(item: BrowserDownloadItem): void;
	keyboardProject(): string | null;
}

export interface BrowserViewHandle {
	load(url: string): Promise<'loaded' | 'aborted'>;
	goBack(): void;
	goForward(): void;
	peek(action: 'back' | 'forward'): string | null;
	reload(): void;
	stop(): void;
	setBounds(bounds: BrowserBounds | null): void;
	find(query: string, action: 'start' | 'next' | 'previous'): number;
	stopFind(): void;
	focusPage(): void;
	still(): Promise<string | null>;
	destroy(): void;
	driver?: PageDriver;
}

// What the agent's broker may do to the page: fixed scripts and real input, nothing else (SEC-13).
export interface PageDriver {
	run(code: string): Promise<unknown>;
	click(x: number, y: number): Promise<void>;
	insertText(text: string): Promise<void>;
	capture(): Promise<{
		data: string;
		mimeType: 'image/jpeg';
		width: number;
		height: number;
	}>;
}

export {AgentRefusal} from '@/main/browser/agent-policy';

export interface BrowserViewLaunch {
	partition: string;
	preferences: ReturnType<typeof browserWebPreferences>;
}

export type AgentCancellation = 'navigation' | 'request' | 'download';

export interface AgentOutcome<T> {
	value: T;
	page: BrowserSnapshot;
	cancelled: AgentCancellation[];
}

// What a broker step gets while it acts: the page, the user's stop, and the desktop's questions.
export interface AgentAction {
	driver: PageDriver;
	signal: AbortSignal;
	note(text: string): void;
	approve(title: string): Promise<boolean>;
	// After the user approved it, this action may send data or download (BRW-13).
	permit(kind: 'data' | 'downloads'): void;
}

interface RunningAction {
	context: AgentContext;
	abort: AbortController;
	hold: boolean;
	data: boolean;
	downloads: boolean;
	activity: BrowserAgentActivity;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// A page may send data on a timer or debounce after the agent's step (BRW-13).
const QUIET_MS = 5000;
const ACTIVITY_LIMIT = 20;
const ACTIVITY_TEXT = 200;

type State = Omit<
	BrowserSnapshot,
	'origin' | 'security' | 'agent' | 'findTarget'
>;

const closedState = (projectId: string, sequence: number): State => ({
	projectId,
	sequence,
	status: 'closed',
	url: null,
	title: null,
	canGoBack: false,
	canGoForward: false,
	blocked: null,
	downloads: [],
	reason: null,
});

let nextFindTarget = 0;
export class BrowserService {
	private activeId: string | null = null;
	private closed = false;
	private generation = 0;
	private openSeq = 0;
	private blockedOpen = 0;
	private committedOpen = 0;
	private opening = false;
	private blockedCount = 0;
	private downloadCount = 0;
	private view: BrowserViewHandle | undefined;
	private viewPartition: string | null = null;
	private viewProfile: BrowserProfileRef | null = null;
	private committed: BrowserPage | null = null;
	private bounds: BrowserBounds | null | undefined;
	private findTarget = ++nextFindTarget;
	private findDocument: string | null = null;
	private navigating = false;
	private search: {query: string; nativeId: number; requestId: number} | null =
		null;
	private state: State = closedState('', 0);
	private agentQueue: Promise<unknown> = Promise.resolve();
	private readonly cancelled = new Set<AgentCancellation>();
	private action: RunningAction | null = null;
	private quiet: (RunningAction & {until: number}) | null = null;
	private paused = false;
	private activity: BrowserAgentActivity[] = [];
	private activityCount = 0;

	constructor(
		private readonly options: {
			tabId?: string;
			resetPeers?(partition?: string): void;
			partitionInUse?(partition: string): boolean;
			project(id: string): {id: string; displayName: string} | undefined;
			emit(event: BrowserEvent): void;
			publicSites(): boolean;
			downloadsPath(): string;
			profiles: Pick<
				BrowserProfiles,
				'list' | 'resolve' | 'create' | 'assign' | 'delete'
			>;
			clearData(partition: string): Promise<void>;
			openExternal(url: string): Promise<boolean>;
			createView(
				launch: BrowserViewLaunch,
				hooks: BrowserViewHooks,
			): BrowserViewHandle;
			delay?: (ms: number) => Promise<void>;
			now?: () => number;
			policy?: AgentPolicy;
			sites?: SiteAccess;
		},
	) {}

	private get policy(): AgentPolicy {
		return this.options.policy ?? localOnlyPolicy;
	}

	activate(projectId: string | null): void {
		this.activeId = projectId;
		++this.generation;
		this.endQuiet();
		this.destroyView();
		this.state = closedState(projectId ?? '', this.state.sequence);
		this.publish();
	}

	get({projectId}: BrowserRequests['get']): BrowserSnapshot {
		this.check(projectId);
		return this.snapshot();
	}

	// A read for the agent's browser server, which refuses rather than throws.
	pageFor(projectId: string): BrowserSnapshot | null {
		if (
			this.closed ||
			projectId !== this.activeId ||
			projectId !== this.state.projectId ||
			!this.options.project(projectId)
		)
			return null;
		return this.snapshot();
	}

	agentOpen(context: AgentContext, url: string): Promise<AgentOutcome<null>> {
		return this.agent(context, `open ${url}`, false, true, async action => {
			await this.policy.admit(context, url, action.signal);
			try {
				await this.open({projectId: context.projectId, url});
			} catch (error) {
				if (error instanceof IpcFailure) throw new AgentRefusal(error.message);
				throw error;
			}
			return null;
		});
	}

	agentNavigate(
		context: AgentContext,
		action: 'back' | 'reload',
	): Promise<AgentOutcome<null>> {
		return this.agent(context, action, true, true, async running => {
			const target =
				action === 'back' ? this.view?.peek('back') : this.state.url;
			if (!target) throw new AgentRefusal('There is no earlier page.');
			await this.policy.admit(context, target, running.signal);
			this.navigate({projectId: context.projectId, action});
			return null;
		});
	}

	agentUse<T>(
		context: AgentContext,
		label: string,
		use: (action: AgentAction) => Promise<T>,
	): Promise<AgentOutcome<T>> {
		return this.agent(context, label, true, true, use);
	}

	// Looking at the page holds nothing, so the user's own requests are never cancelled by it.
	agentRead<T>(
		context: AgentContext,
		label: string,
		read: (action: AgentAction) => Promise<T>,
	): Promise<AgentOutcome<T>> {
		return this.agent(context, label, true, false, read);
	}

	setAgentPaused({
		projectId,
		paused,
	}: BrowserRequests['setAgentPaused']): BrowserSnapshot {
		this.check(projectId);
		this.paused = paused;
		if (paused) {
			this.action?.abort.abort();
			this.endQuiet();
		}
		this.publish();
		return this.snapshot();
	}

	forgetSite({
		projectId,
		origin,
	}: BrowserRequests['forgetSite']): BrowserSnapshot {
		this.check(projectId);
		this.options.sites?.forget(origin);
		this.publish();
		return this.snapshot();
	}

	interruptAgent({
		projectId,
	}: BrowserRequests['interruptAgent']): BrowserSnapshot {
		this.check(projectId);
		this.action?.abort.abort();
		this.endQuiet();
		return this.snapshot();
	}

	private agent<T>(
		context: AgentContext,
		label: string,
		needsPage: boolean,
		hold: boolean,
		act: (action: AgentAction) => Promise<T>,
	): Promise<AgentOutcome<T>> {
		const run = this.agentQueue.then(async () => {
			this.agentCheck(context.projectId, needsPage);
			const generation = this.generation;
			const running: RunningAction = {
				context,
				abort: new AbortController(),
				hold,
				data: false,
				downloads: false,
				activity: {
					id: ++this.activityCount,
					text: bounded(label, ACTIVITY_TEXT),
					outcome: 'running',
				},
			};
			this.cancelled.clear();
			this.endQuiet();
			this.action = running;
			this.activity = [...this.activity, running.activity].slice(
				-ACTIVITY_LIMIT,
			);
			this.publish();
			const finish = (outcome: BrowserAgentActivity['outcome']) => {
				running.activity.outcome = outcome;
				if (this.action === running) {
					this.action = null;
					if (
						hold &&
						outcome !== 'interrupted' &&
						generation === this.generation
					)
						this.quiet = {
							...running,
							abort: new AbortController(),
							until: this.now() + QUIET_MS,
						};
				}
				this.publish();
			};
			try {
				if (needsPage && this.state.url !== null)
					await this.policy.admit(
						context,
						this.state.url,
						running.abort.signal,
					);
				const driver = this.view?.driver;
				if (needsPage && !driver)
					throw new AgentRefusal('The in-app browser cannot be driven.');
				const value = await act({
					driver: driver as PageDriver,
					signal: running.abort.signal,
					note: text => {
						running.activity.text = bounded(text, ACTIVITY_TEXT);
						this.publish();
					},
					approve: title =>
						this.policy.approve(context, title, running.abort.signal),
					permit: kind => {
						if (kind === 'data') running.data = true;
						else running.downloads = true;
					},
				});
				if (hold) await this.settle(generation);
				if (running.abort.signal.aborted)
					throw new AgentRefusal(
						this.paused
							? 'The user took control of the browser, so the action stopped.'
							: 'The user interrupted the action.',
					);
				if (generation !== this.generation || this.closed)
					throw new AgentRefusal(
						'The in-app browser changed during the action, so its result is unknown.',
					);
				finish('done');
				return {value, page: this.snapshot(), cancelled: [...this.cancelled]};
			} catch (error) {
				const stopped = running.abort.signal.aborted;
				finish(stopped ? 'interrupted' : 'refused');
				// Whatever the step reported, the user's stop is the reason it ended.
				if (stopped)
					throw new AgentRefusal(
						this.paused
							? 'The user took control of the browser, so the action stopped.'
							: 'The user interrupted the action.',
					);
				throw error;
			}
		});
		this.agentQueue = run.catch(() => undefined);
		return run;
	}

	private agentCheck(projectId: string, needsPage: boolean): void {
		if (this.pageFor(projectId) === null)
			throw new AgentRefusal(
				'The in-app browser is not showing this project. The user can open this project in Nanocoder Desktop to use it.',
			);
		if (this.paused)
			throw new AgentRefusal(
				'The user has paused agent control of the browser. Ask the user to let you continue.',
			);
		// The agent acts only where the user can see it.
		if (!this.bounds)
			throw new AgentRefusal(
				'The in-app browser is not on screen. Ask the user to open the browser tab, then try again.',
			);
		if (!needsPage) return;
		if (!this.view || this.state.url === null || this.state.status === 'closed')
			throw new AgentRefusal(
				'No page is open in the in-app browser. Use desktop_browser_open first.',
			);
	}

	private now(): number {
		return (this.options.now ?? Date.now)();
	}

	private endQuiet(): void {
		this.quiet?.abort.abort();
		this.quiet = null;
	}

	// The running action, or the one that just ended while its quiet period lasts.
	private holding(): RunningAction | null {
		if (this.action?.hold) return this.action;
		if (this.quiet && this.now() > this.quiet.until) this.endQuiet();
		return this.quiet;
	}

	// Gives a navigation the action started time to begin, then to finish.
	private async settle(generation: number): Promise<void> {
		const delay =
			this.options.delay ??
			((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
		const live = () => generation === this.generation && !this.closed;
		for (let i = 0; i < 8 && live() && this.state.status !== 'loading'; i++)
			await delay(50);
		for (let i = 0; i < 200 && live() && this.state.status === 'loading'; i++)
			await delay(50);
	}

	async open(request: BrowserRequests['open']): Promise<BrowserSnapshot> {
		this.check(request.projectId);
		if (!this.action) this.endQuiet();
		const verdict = checkPage(request.url, {
			publicSites: this.options.publicSites(),
		});
		if (!verdict.allowed) {
			if (verdict.reason === 'invalid') {
				// The user has moved on, so an earlier refusal must not hide this error.
				if (this.state.blocked) {
					this.state = {...this.state, blocked: null};
					this.publish();
				}
				throw new IpcFailure('VALIDATION', 'That address is not valid');
			}
			this.block(request.url, verdict.reason);
			throw new IpcFailure(
				'DENIED',
				verdict.reason === 'public-off'
					? 'Public sites are off. Turn them on to open this page.'
					: 'Only http and https pages open here',
			);
		}
		const generation = this.generation;
		const openId = ++this.openSeq;
		const previous = this.state;
		let view: BrowserViewHandle;
		try {
			view = this.ensureView(request.projectId);
		} catch {
			this.state = {
				...this.state,
				status: 'failed',
				url: request.url,
				reason: 'The browser could not start',
			};
			this.publish();
			throw new IpcFailure('UNAVAILABLE', 'The browser could not start');
		}
		this.beginNavigation();
		this.opening = true;
		this.state = {
			...this.state,
			status: 'loading',
			title: null,
			favicon: null,
			url: request.url,
			blocked: null,
			reason: null,
		};
		this.publish();
		let outcome: 'loaded' | 'aborted';
		try {
			outcome = await view.load(request.url);
		} catch {
			if (this.stale(generation, openId)) throw this.changed();
			throw this.failOpen(openId);
		}
		if (this.stale(generation, openId)) throw this.changed();
		this.opening = false;
		this.navigating = false;
		if (outcome === 'aborted') {
			if (this.blockedOpen === openId) throw this.failOpen(openId);
			return this.cancelOpen(openId, previous);
		}
		this.state = {...this.state, status: 'ready', reason: null};
		this.publish();
		return this.snapshot();
	}

	private block(url: string, reason: BrowserBlockReason): void {
		this.state = {
			...this.state,
			blocked: {
				url: bounded(url, URL_LIMIT),
				reason,
				id: ++this.blockedCount,
			},
		};
		this.publish();
	}

	private failOpen(openId: number): IpcFailure {
		const blocked = this.blockedOpen === openId;
		// The view reports the cause just before it rejects the load, and an open starts with none.
		const cause = this.state.reason ?? LOAD_FAILED;
		this.opening = false;
		this.loseFindDocument();
		this.state = {
			...this.state,
			status: 'failed',
			reason: blocked
				? 'The page tried to open a site that is not allowed'
				: cause,
		};
		this.publish();
		return blocked
			? new IpcFailure('DENIED', 'The page tried to open a blocked site')
			: new IpcFailure('UNAVAILABLE', cause);
	}

	private cancelOpen(openId: number, previous: State): BrowserSnapshot {
		if (this.committedOpen === openId)
			this.state = {...this.state, status: 'ready', reason: null};
		else {
			const page =
				previous.status === 'failed' ? previous : (this.committed ?? previous);
			this.state = {
				...this.state,
				url: page.url,
				title: page.title,
				favicon: page.favicon,
				canGoBack: page.canGoBack,
				canGoForward: page.canGoForward,
				status:
					page.url === null
						? 'closed'
						: previous.status === 'loading'
							? 'ready'
							: previous.status,
				reason: null,
			};
		}
		this.publish();
		return this.snapshot();
	}

	navigate({projectId, action}: BrowserRequests['navigate']): BrowserSnapshot {
		this.check(projectId);
		if (!this.action) this.endQuiet();
		const view = this.view;
		if (!view) throw new IpcFailure('UNAVAILABLE', 'Open a page first');
		const target =
			action === 'reload'
				? this.state.url
				: action === 'back' || action === 'forward'
					? view.peek(action)
					: null;
		if (target !== null) {
			const verdict = checkPage(target, {
				publicSites: this.options.publicSites(),
			});
			if (!verdict.allowed && verdict.reason !== 'invalid') {
				this.block(target, verdict.reason);
				throw new IpcFailure(
					'DENIED',
					verdict.reason === 'public-off'
						? 'Public sites are off. Turn them on to open this page.'
						: 'Only http and https pages open here',
				);
			}
			if (action === 'reload') {
				this.beginNavigation();
				this.publish();
			}
		}
		if (action === 'back') view.goBack();
		else if (action === 'forward') view.goForward();
		else if (action === 'reload') view.reload();
		else view.stop();
		return this.snapshot();
	}

	setBounds({projectId, bounds}: BrowserRequests['setBounds']): null {
		this.check(projectId);
		if (bounds && !validBounds(bounds))
			throw new IpcFailure('VALIDATION', 'Invalid browser dimensions');
		const wasSearchable = Boolean(this.findView());
		this.bounds = bounds;
		const searchable = Boolean(this.findView());
		if (wasSearchable && !searchable) this.retireFind();
		this.view?.setBounds(bounds);
		if (wasSearchable !== searchable) this.publish();
		return null;
	}

	async still({projectId}: BrowserRequests['still']): Promise<string | null> {
		this.check(projectId);
		if (!this.bounds?.width || !this.bounds.height) return null;
		return (await this.view?.still()) ?? null;
	}

	find(request: BrowserFindRequest): null {
		this.check(request.projectId);
		const view = this.findView();
		if (!view || request.target !== this.findTarget)
			throw new IpcFailure('DENIED', 'The browser page is no longer visible');
		if (request.action === 'stop') {
			this.stopFind();
			if (request.focusPage) view.focusPage();
			return null;
		}
		const query =
			request.action === 'start' ? request.query : this.search?.query;
		if (query === undefined)
			throw new IpcFailure('UNAVAILABLE', 'Start a page search first');
		const nativeId = view.find(query, request.action);
		this.search = {query, nativeId, requestId: request.requestId};
		return null;
	}

	private findView(): BrowserViewHandle | undefined {
		if (
			this.closed ||
			this.state.projectId !== this.activeId ||
			!this.bounds?.width ||
			!this.bounds.height ||
			(this.state.status !== 'ready' && this.state.status !== 'loading') ||
			this.navigating ||
			this.findDocument === null ||
			this.state.url !== this.findDocument
		)
			return;
		return this.view;
	}

	private stopFind(): void {
		if (!this.search) return;
		this.search = null;
		this.view?.stopFind();
	}

	private retireFind(): void {
		this.findTarget = ++nextFindTarget;
		this.stopFind();
	}

	private beginNavigation(): void {
		if (this.navigating) return;
		this.navigating = true;
		this.retireFind();
	}

	private loseFindDocument(): void {
		this.navigating = false;
		this.findDocument = null;
		this.retireFind();
	}

	closeView({projectId}: BrowserRequests['close']): BrowserSnapshot {
		this.check(projectId);
		this.resetView(projectId);
		return this.snapshot();
	}

	currentPage({
		projectId,
	}: {
		projectId: string;
	}): {url: string; title: string} | null {
		this.check(projectId);
		if (!this.committed) return null;
		const {url, title} = this.committed;
		return {url, title};
	}

	profiles({projectId}: BrowserRequests['profiles']): BrowserProfileList {
		this.check(projectId);
		return this.profileList(projectId);
	}

	setProfile({
		projectId,
		profile,
	}: BrowserRequests['setProfile']): BrowserSnapshot {
		this.check(projectId);
		const choice = parseProfileKey(profile);
		if (!choice) throw new IpcFailure('VALIDATION', 'Unknown browser profile');
		const current = this.options.profiles.resolve(projectId);
		if (profileKey(current) === profileKey(choice)) return this.snapshot();
		this.options.profiles.assign(projectId, choice);
		this.options.resetPeers?.();
		this.resetView(projectId);
		return this.snapshot();
	}

	createProfile({
		projectId,
		name,
	}: BrowserRequests['createProfile']): BrowserProfileList {
		this.check(projectId);
		this.options.profiles.create(name);
		return this.profileList(projectId);
	}

	async deleteProfile({
		projectId,
		id,
	}: BrowserRequests['deleteProfile']): Promise<BrowserProfileList> {
		this.check(projectId);
		this.options.profiles.delete(id);
		const partition = browserPartition(null, {kind: 'named', id});
		this.options.resetPeers?.(partition);
		if (this.viewPartition === partition) this.resetView(projectId);
		await this.options.clearData(partition);
		return this.profileList(projectId);
	}

	async clearData({
		projectId,
		profile,
	}: BrowserRequests['clearData']): Promise<BrowserSnapshot> {
		this.check(projectId);
		const choice = parseProfileKey(profile);
		if (!choice) throw new IpcFailure('VALIDATION', 'Unknown browser profile');
		if (
			choice.kind === 'named' &&
			!this.options.profiles.list().some(entry => entry.id === choice.id)
		)
			throw new IpcFailure('NOT_FOUND', 'That browser profile does not exist');
		const partition = browserPartition(projectId, choice);
		this.options.resetPeers?.(partition);
		if (this.viewPartition === partition) this.resetView(projectId);
		await this.options.clearData(partition);
		return this.snapshot();
	}

	async openExternal({
		projectId,
	}: BrowserRequests['openExternal']): Promise<{opened: boolean}> {
		this.check(projectId);
		const {url} = this.state;
		if (url === null) throw new IpcFailure('UNAVAILABLE', 'Open a page first');
		if (!checkPage(url, {publicSites: true}).allowed)
			throw new IpcFailure('DENIED', 'Only http and https pages open outside');
		return {opened: await this.options.openExternal(url)};
	}

	close(): Promise<void> {
		this.action?.abort.abort();
		this.closed = true;
		++this.generation;
		this.endQuiet();
		this.destroyView();
		return Promise.resolve();
	}

	private hooks(generation: number, projectId: string): BrowserViewHooks {
		const live = () => generation === this.generation && !this.closed;
		return {
			keyboardProject: () =>
				live() &&
				this.activeId === projectId &&
				this.state.projectId === projectId &&
				this.options.project(projectId) &&
				this.view &&
				this.bounds &&
				this.bounds.width > 0 &&
				this.bounds.height > 0
					? projectId
					: null,
			allow: url => {
				if (!live()) return false;
				const acting = this.action?.hold ? this.action : null;
				if (acting && !this.policy.admitted(acting.context, url)) {
					this.cancelled.add('navigation');
					return false;
				}
				const verdict = checkPage(url, {
					publicSites: this.options.publicSites(),
				});
				if (verdict.allowed) return true;
				if (verdict.reason !== 'invalid') {
					this.blockedOpen = this.openSeq;
					this.block(url, verdict.reason);
				}
				return false;
			},
			frame: url => {
				if (!live()) return false;
				const acting = this.action?.hold ? this.action : null;
				if (acting && !this.policy.admitted(acting.context, url)) {
					this.cancelled.add('navigation');
					return false;
				}
				return checkPage(url, {publicSites: this.options.publicSites()})
					.allowed;
			},
			navigationStarted: () => {
				if (!live() || this.navigating) return;
				this.beginNavigation();
				this.publish();
			},
			navigated: (page, kind) => {
				if (!live()) return;
				const url = bounded(page.url, URL_LIMIT);
				const awaitingCommit =
					this.opening && this.committedOpen !== this.openSeq;
				const openedInPage =
					kind === 'in-page' &&
					awaitingCommit &&
					page.url === URL.parse(this.state.url ?? '')?.href;
				const outgoing = this.navigating && kind === undefined;
				if (outgoing && url !== this.committed?.url) return;
				if (this.navigating && kind === 'in-page' && !openedInPage) return;
				if (kind) this.retireFind();
				const verdict = checkPage(page.url, {
					publicSites: this.options.publicSites(),
				});
				if (kind === 'document' || openedInPage) this.navigating = false;
				if (kind === 'document') {
					this.findDocument = verdict.allowed ? url : null;
				} else if (kind === 'in-page' && this.findDocument !== null)
					this.findDocument = verdict.allowed ? url : null;
				if (!verdict.allowed) {
					if (!outgoing && verdict.reason === 'public-off') {
						this.block(page.url, verdict.reason);
						this.view?.stop();
					}
					return;
				}
				if (kind) this.committedOpen = this.openSeq;
				this.committed = {
					...page,
					url,
					title: bounded(page.title, TITLE_LIMIT),
				};
				if (outgoing && awaitingCommit) return;
				this.state = {
					...this.state,
					...this.committed,
					blocked: outgoing ? this.state.blocked : null,
				};
				this.publish();
			},
			loading: loading => {
				if (!live()) return;
				const endedNavigation = !loading && !this.opening && this.navigating;
				if (endedNavigation) this.navigating = false;
				if (loading)
					this.state = {...this.state, status: 'loading', reason: null};
				else if (this.state.status === 'loading')
					this.state = {...this.state, status: 'ready'};
				else if (!endedNavigation) return;
				this.publish();
			},
			openFind: () => {
				const projectId = this.state.projectId;
				if (!live() || !this.findView() || !this.options.project(projectId))
					return false;
				this.options.emit({
					type: 'find-open',
					projectId,
					target: this.findTarget,
				});
				return true;
			},
			foundInPage: result => {
				const search = this.search;
				if (
					!search ||
					!live() ||
					!this.findView() ||
					!result.finalUpdate ||
					search.nativeId !== result.requestId
				)
					return;
				const matches = boundedCount(result.matches, BROWSER_FIND_MATCH_LIMIT);
				this.options.emit({
					type: 'find-result',
					projectId: this.state.projectId,
					target: this.findTarget,
					requestId: search.requestId,
					matches,
					activeMatch: boundedCount(result.activeMatchOrdinal, matches),
				});
			},
			request: (method, url) => {
				const acting = this.holding();
				if (!acting || acting.data || SAFE_METHODS.has(method.toUpperCase()))
					return true;
				// The page tries to send data while the agent acts: the user decides (BRW-13).
				return this.policy
					.approve(
						acting.context,
						`The page wants to send data (${bounded(method.toUpperCase(), 10)} to ${pageOrigin(url) ?? 'another address'}) after the agent's action. Allow it?`,
						acting.abort.signal,
					)
					.then(allowed => {
						if (!allowed) this.cancelled.add('request');
						return allowed;
					});
			},
			download: item => {
				if (!live()) {
					item.cancel();
					return;
				}
				if (this.action?.hold && !this.action.downloads) {
					item.cancel();
					this.cancelled.add('download');
					return;
				}
				const target = item.url.startsWith('blob:')
					? item.url.slice('blob:'.length)
					: item.url;
				const verdict = checkPage(target, {
					publicSites: this.options.publicSites(),
				});
				if (!verdict.allowed) {
					item.cancel();
					if (verdict.reason !== 'invalid')
						this.block(item.url, verdict.reason);
					return;
				}
				const id = ++this.downloadCount;
				const name = safeFileName(item.filename);
				const entry: BrowserDownload = {
					id,
					name,
					state: 'asking',
					received: 0,
					total: Math.max(0, item.totalBytes),
				};
				this.state = {
					...this.state,
					downloads: [...this.state.downloads, entry].slice(-DOWNLOAD_LIMIT),
				};
				this.publish();
				item.setDestination({
					defaultPath: path.join(this.options.downloadsPath(), name),
					title: 'Save download',
				});
				const update = (patch: Partial<BrowserDownload>) => {
					if (!live()) return;
					if (!this.state.downloads.some(candidate => candidate.id === id))
						return;
					this.state = {
						...this.state,
						downloads: this.state.downloads.map(candidate =>
							candidate.id === id ? {...candidate, ...patch} : candidate,
						),
					};
					this.publish();
				};
				item.onProgress((received, total) =>
					update({state: 'progress', received, total: Math.max(0, total)}),
				);
				item.onDone(state =>
					update({
						state:
							state === 'completed'
								? 'done'
								: state === 'cancelled'
									? 'cancelled'
									: 'failed',
					}),
				);
			},
			popup: url => {
				if (!live()) return;
				this.block(url, 'popup');
			},
			failed: code => {
				if (!live()) return;
				this.loseFindDocument();
				this.state = {
					...this.state,
					status: 'failed',
					reason: loadFailureReason(code),
				};
				this.publish();
			},
		};
	}

	private profileList(projectId: string): BrowserProfileList {
		return {
			profiles: this.options.profiles.list(),
			current: profileKey(this.options.profiles.resolve(projectId)),
		};
	}

	usesPartition(partition: string) {
		return this.viewPartition === partition;
	}
	resetForProfile(partition?: string) {
		if (this.activeId && (!partition || this.usesPartition(partition)))
			this.resetView(this.activeId);
	}
	private resetView(projectId: string): void {
		++this.generation;
		this.endQuiet();
		this.destroyView();
		this.state = closedState(projectId, this.state.sequence);
		this.publish();
	}

	private ensureView(projectId: string): BrowserViewHandle {
		if (this.view) return this.view;
		const profile = this.options.profiles.resolve(projectId);
		const partition = browserPartition(projectId, profile);
		const view = this.options.createView(
			{partition, preferences: browserWebPreferences(partition)},
			this.hooks(this.generation, projectId),
		);
		if (this.bounds !== undefined) view.setBounds(this.bounds);
		this.view = view;
		this.viewPartition = partition;
		this.viewProfile = profile;
		return view;
	}

	private destroyView(): void {
		this.opening = false;
		this.loseFindDocument();
		const view = this.view;
		const partition = this.viewPartition;
		const incognito = this.viewProfile?.kind === 'incognito';
		this.view = undefined;
		this.committed = null;
		this.viewPartition = null;
		this.viewProfile = null;
		view?.destroy();
		if (
			view &&
			incognito &&
			partition &&
			!this.options.partitionInUse?.(partition)
		)
			void this.options.clearData(partition).catch(() => {});
	}

	private stale(generation: number, openId: number): boolean {
		return (
			generation !== this.generation || this.closed || openId !== this.openSeq
		);
	}

	private snapshot(): BrowserSnapshot {
		const {url} = this.state;
		return {
			...this.state,
			...(this.options.tabId ? {tabId: this.options.tabId} : {}),
			findTarget: this.findView() ? this.findTarget : null,
			origin: url === null ? null : pageOrigin(url),
			security: url === null ? null : pageSecurity(url),
			agent: {
				paused: this.paused,
				busy: this.action !== null,
				activity: this.activity.map(entry => ({...entry})),
				sites: this.options.sites?.list() ?? [],
			},
		};
	}

	private check(id: string): void {
		if (this.closed || id !== this.activeId || id !== this.state.projectId)
			throw this.changed();
		if (!this.options.project(id))
			throw new IpcFailure('NOT_FOUND', 'Project not found');
	}

	private changed(): IpcFailure {
		return new IpcFailure(
			'DENIED',
			'The browser belongs to the active project only',
		);
	}

	private publish(): void {
		if (this.closed) return;
		++this.state.sequence;
		this.options.emit({type: 'snapshot', snapshot: this.snapshot()});
	}
}

function bounded(value: string, limit: number): string {
	return value.length > limit ? value.slice(0, limit) : value;
}

function boundedCount(value: number, limit: number): number {
	return Number.isInteger(value) ? Math.min(limit, Math.max(0, value)) : 0;
}

function validBounds(bounds: BrowserBounds): boolean {
	return [bounds.x, bounds.y, bounds.width, bounds.height].every(
		value =>
			Number.isInteger(value) && value >= 0 && value <= BROWSER_BOUNDS_LIMIT,
	);
}
