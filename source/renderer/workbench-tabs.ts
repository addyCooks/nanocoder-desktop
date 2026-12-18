export type ToolTab = 'files' | 'review' | 'browser' | 'terminal';
export type BrowserTabId = 'browser' | `browser:${number}`;
export function isBrowserTab(tab: WorkbenchTab | null): tab is BrowserTabId {
	return tab === 'browser' || !!tab?.startsWith('browser:');
}
export function nextBrowserTab(tabs: readonly WorkbenchTab[]): BrowserTabId {
	let id: BrowserTabId = 'browser';
	for (let n = 2; tabs.includes(id) && n <= tabLimit; n++) id = `browser:${n}`;
	return id;
}
export type WorkbenchTab =
	| BrowserTabId
	| ToolTab
	| 'new'
	| `chat:${number}`
	| `file:${string}`;
export interface TabState {
	tabs: WorkbenchTab[];
	active: WorkbenchTab | null;
}
export const tabLimit = 8;
export function isTool(tab: WorkbenchTab): tab is ToolTab {
	return (
		tab === 'files' ||
		tab === 'review' ||
		tab === 'browser' ||
		tab === 'terminal'
	);
}
export function openTab(state: TabState, tab: WorkbenchTab | null): TabState {
	if (tab === state.active) return state;
	if (!tab) return {...state, active: null};
	const tabs: WorkbenchTab[] = state.tabs.filter(id => id !== 'new');
	if (!tabs.includes(tab)) {
		if (tabs.length >= tabLimit) return state;
		tabs.push(tab);
	}
	return {tabs, active: tab};
}
export function closeTab(state: TabState, tab: WorkbenchTab): TabState {
	const index = state.tabs.indexOf(tab);
	if (index < 0) return state;
	const tabs = state.tabs.filter(id => id !== tab);
	const active =
		state.active === tab ? (tabs[index] ?? tabs.at(-1) ?? null) : state.active;
	return {tabs, active};
}
