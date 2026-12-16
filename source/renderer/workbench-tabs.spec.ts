import test from 'ava';
import {closeTab, openTab, type TabState} from '@/renderer/workbench-tabs';

test('UI-12 tabs replace the launcher, reuse tools and return to a neighbour on close', t => {
	let state: TabState = {tabs: [], active: null};
	for (const tab of ['files', 'new', 'terminal', 'new', 'files'] as const)
		state = openTab(state, tab);
	t.deepEqual(state, {active: 'files', tabs: ['files', 'terminal']});
	t.deepEqual(closeTab(state, 'files'), {
		tabs: ['terminal'],
		active: 'terminal',
	});
});
test('UI-12 the limit leaves all existing tabs untouched and permits switching', t => {
	let state: TabState = {tabs: [], active: null};
	for (let i = 0; i < 8; i++) state = openTab(state, `chat:${i}`);
	t.is(openTab(state, 'new'), state);
	t.is(openTab(state, 'chat:2').active, 'chat:2');
	t.is(closeTab(state, 'chat:1').active, 'chat:7');
});
