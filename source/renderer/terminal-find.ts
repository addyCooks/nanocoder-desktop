import type {
	ISearchOptions,
	ISearchResultChangeEvent,
	SearchAddon,
} from '@xterm/addon-search';

type Addon = Pick<
	SearchAddon,
	'dispose' | 'findNext' | 'findPrevious' | 'onDidChangeResults'
>;

export const terminalFindQueryLimit = 256;
export const terminalFindMatchLimit = 1_000;

export class TerminalFind {
	private active: {addon: Addon; results: {dispose(): void}} | undefined;

	constructor(
		private readonly loadAddon: () => Addon,
		private readonly clearSelection: () => void,
		private readonly options: ISearchOptions,
		private readonly onResults: (results: ISearchResultChangeEvent) => void,
	) {}

	search(query: string, direction: 'query' | 'next' | 'previous'): void {
		if (!query) {
			this.clear();
			return;
		}
		if (!this.active) {
			const addon = this.loadAddon();
			const results = addon.onDidChangeResults(result => {
				if (this.active?.addon === addon) this.onResults(result);
			});
			this.active = {addon, results};
		}
		const {addon} = this.active;
		// The addon's plain search lowercases the line and can shift match offsets.
		const term = query
			.slice(0, terminalFindQueryLimit)
			.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
		const options = {
			...this.options,
			regex: true,
			caseSensitive: false,
			incremental: direction === 'query',
		};
		if (direction === 'previous') addon.findPrevious(term, options);
		else addon.findNext(term, options);
	}

	clear(): void {
		const active = this.active;
		if (!active) return;
		this.active = undefined;
		active.results.dispose();
		// Disposal also cancels xterm's deferred refresh after an output write.
		active.addon.dispose();
		this.clearSelection();
	}
}
