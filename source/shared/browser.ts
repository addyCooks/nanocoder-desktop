import type {IpcResult} from '@/shared/ipc';

export const BROWSER_CHANNELS = {
	get: 'browser:get',
	tab: 'browser:tab',
	open: 'browser:open',
	navigate: 'browser:navigate',
	setBounds: 'browser:set-bounds',
	still: 'browser:still',
	find: 'browser:find',
	close: 'browser:close',
	profiles: 'browser:profiles',
	setProfile: 'browser:set-profile',
	createProfile: 'browser:create-profile',
	deleteProfile: 'browser:delete-profile',
	clearData: 'browser:clear-data',
	openExternal: 'browser:open-external',
	setAgentPaused: 'browser:set-agent-paused',
	interruptAgent: 'browser:interrupt-agent',
	forgetSite: 'browser:forget-site',
	event: 'browser:event',
	regionFocus: 'browser:region-focus',
} as const;

export const BROWSER_BOUNDS_LIMIT = 16_384;
export const BROWSER_FIND_QUERY_LIMIT = 256;
export const BROWSER_FIND_MATCH_LIMIT = 100_000;

export interface BrowserBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export type BrowserBlockReason = 'public-off' | 'scheme' | 'popup';

export interface BrowserSnapshot {
	tabId?: string;
	projectId: string;
	sequence: number;
	status: 'closed' | 'loading' | 'ready' | 'failed';
	// An opaque token for the currently searchable page.
	findTarget: number | null;
	url: string | null;
	title: string | null;
	favicon?: string | null;
	origin: string | null;
	security: 'local' | 'secure' | 'insecure' | null;
	canGoBack: boolean;
	canGoForward: boolean;
	// The last address the policy refused, so the panel can explain and offer the setting.
	blocked: {url: string; reason: BrowserBlockReason; id: number} | null;
	downloads: BrowserDownload[];
	reason: string | null;
	agent: BrowserAgentState;
}

// What the agent is doing in the browser, for the user to watch and stop (BRW-12, BRW-14).
export interface BrowserAgentState {
	paused: boolean;
	busy: boolean;
	activity: BrowserAgentActivity[];
	// The user's always-allowed sites (DEC-50), the same in every project.
	sites: string[];
}

export interface BrowserAgentActivity {
	id: number;
	text: string;
	outcome: 'running' | 'done' | 'refused' | 'interrupted';
}

export interface BrowserDownload {
	id: number;
	name: string;
	state: 'asking' | 'progress' | 'done' | 'cancelled' | 'failed';
	received: number;
	total: number;
}

export interface BrowserProfileList {
	profiles: Array<{id: string; name: string}>;
	// 'project', 'default', 'incognito' or the id of a named profile.
	current: string;
}

export type BrowserNavigation = 'back' | 'forward' | 'reload' | 'stop';

export type BrowserFindRequest = {projectId: string; target: number} & (
	| {action: 'start'; query: string; requestId: number}
	| {action: 'next' | 'previous'; requestId: number}
	| {action: 'stop'; focusPage: boolean}
);

export type BrowserEvent =
	| {type: 'snapshot'; snapshot: BrowserSnapshot}
	| {type: 'find-open'; projectId: string; target: number}
	| {
			type: 'find-result';
			projectId: string;
			target: number;
			requestId: number;
			matches: number;
			activeMatch: number;
	  };

export type RegionFocusDirection = 'forward' | 'backward';

export interface BrowserRegionFocus {
	projectId: string;
	direction: RegionFocusDirection;
}

export interface BrowserRequests {
	tab: {projectId: string; id: string; action: 'select' | 'close'};
	get: {projectId: string};
	open: {projectId: string; url: string};
	navigate: {projectId: string; action: BrowserNavigation};
	setBounds: {projectId: string; bounds: BrowserBounds | null};
	still: {projectId: string};
	find: BrowserFindRequest;
	close: {projectId: string};
	profiles: {projectId: string};
	setProfile: {projectId: string; profile: string};
	createProfile: {projectId: string; name: string};
	deleteProfile: {projectId: string; id: string};
	clearData: {projectId: string; profile: string};
	openExternal: {projectId: string};
	setAgentPaused: {projectId: string; paused: boolean};
	interruptAgent: {projectId: string};
	forgetSite: {projectId: string; origin: string};
}

// Layout reports are frequent, so they return no snapshot.
export interface BrowserResults {
	tab: BrowserSnapshot;
	get: BrowserSnapshot;
	open: BrowserSnapshot;
	navigate: BrowserSnapshot;
	setBounds: null;
	still: string | null;
	find: null;
	close: BrowserSnapshot;
	profiles: BrowserProfileList;
	setProfile: BrowserSnapshot;
	createProfile: BrowserProfileList;
	deleteProfile: BrowserProfileList;
	clearData: BrowserSnapshot;
	openExternal: {opened: boolean};
	setAgentPaused: BrowserSnapshot;
	interruptAgent: BrowserSnapshot;
	forgetSite: BrowserSnapshot;
}

export type BrowserApi = {
	[K in keyof BrowserRequests]: (
		request: BrowserRequests[K],
	) => Promise<IpcResult<BrowserResults[K]>>;
} & {
	onEvent(listener: (event: BrowserEvent) => void): () => void;
	onRegionFocus(listener: (event: BrowserRegionFocus) => void): () => void;
};
