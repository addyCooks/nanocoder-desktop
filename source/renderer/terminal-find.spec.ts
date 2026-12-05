import type {ISearchResultChangeEvent} from '@xterm/addon-search';
import test from 'ava';
import {TerminalFind} from '@/renderer/terminal-find';

test('TERM-06/09 clearing terminal find releases highlights and ignores results from the old search', t => {
	const results: ISearchResultChangeEvent[] = [];
	const searches: {
		publish(result: ISearchResultChangeEvent): void;
		disposed: boolean;
	}[] = [];
	let selectionsCleared = 0;
	const find = new TerminalFind(
		() => {
			const search: (typeof searches)[number] = {
				publish() {},
				disposed: false,
			};
			searches.push(search);
			return {
				findNext: () => true,
				findPrevious: () => true,
				onDidChangeResults(callback) {
					search.publish = callback;
					return {dispose() {}};
				},
				dispose() {
					search.disposed = true;
				},
			};
		},
		() => {
			selectionsCleared++;
		},
		{},
		result => results.push(result),
	);
	find.search('server error', 'query');
	const old = {resultIndex: 0, resultCount: 2};
	searches[0].publish(old);
	find.clear();
	find.search('ready', 'query');
	const current = {resultIndex: 0, resultCount: 1};
	searches[1].publish(current);
	searches[0].publish(old);
	t.true(searches[0].disposed);
	t.is(selectionsCleared, 1);
	t.deepEqual(results, [old, current]);
});
