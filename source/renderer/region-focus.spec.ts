import test from 'ava';
import {focusRegionOrder, isRegionFocusKey} from '@/renderer/region-focus';

test('#74 cycles through the visible regions in either direction', t => {
	const visible = [
		'rail',
		'transcript',
		'composer',
		'workbench',
		'terminal',
	] as const;
	t.deepEqual(focusRegionOrder(visible, 'composer', 'forward', false), [
		'workbench',
		'terminal',
		'rail',
		'transcript',
		'composer',
	]);
	t.deepEqual(focusRegionOrder(visible, 'workbench', 'backward', false), [
		'composer',
		'transcript',
		'rail',
		'terminal',
		'workbench',
	]);
});

test('#74 skips hidden regions and leaves a modal in charge of focus', t => {
	const visible = ['rail', 'transcript', 'composer'] as const;
	t.deepEqual(focusRegionOrder(visible, 'composer', 'forward', false), visible);
	t.deepEqual(focusRegionOrder(visible, 'workbench', 'backward', false), [
		'composer',
		'transcript',
		'rail',
	]);
	t.deepEqual(focusRegionOrder(visible, null, 'backward', false), [
		'composer',
		'transcript',
		'rail',
	]);
	t.deepEqual(focusRegionOrder(visible, 'composer', 'forward', true), []);
	t.deepEqual(focusRegionOrder([], 'composer', 'forward', false), []);
});

test('#74 only unmodified F6 and Shift+F6 belong to the renderer region cycle', t => {
	const key = {key: 'F6', altKey: false, ctrlKey: false, metaKey: false};
	t.true(isRegionFocusKey(key));
	for (const patch of [
		{altKey: true},
		{ctrlKey: true},
		{metaKey: true},
		{key: 'Escape'},
	])
		t.false(isRegionFocusKey({...key, ...patch}));
});
