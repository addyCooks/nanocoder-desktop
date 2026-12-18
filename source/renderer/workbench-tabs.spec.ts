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

test('BRW-04 selecting Page in the launcher allocates a fresh browser slot', async t => {
	const {nextBrowserTab} = await import('@/renderer/workbench-tabs');
	const first = openTab({tabs: [], active: null}, 'browser');
	const launcher = openTab(first, 'new');
	const second = openTab(launcher, nextBrowserTab(launcher.tabs));
	t.deepEqual(second.tabs, ['browser', 'browser:2']);
	t.is(closeTab(second, 'browser:2').active, 'browser');
	t.is(nextBrowserTab(closeTab(second, 'browser').tabs), 'browser');
});
