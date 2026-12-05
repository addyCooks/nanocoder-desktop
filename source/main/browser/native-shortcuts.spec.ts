import test from 'ava';
import {nativeBrowserShortcut} from '@/main/browser/native-shortcuts';

const key = {
	type: 'keyDown',
	key: 'f',
	control: true,
	meta: false,
	alt: false,
	shift: false,
	isAutoRepeat: false,
	isComposing: false,
};

test('#75 BRW-02 native browser routes only the plain platform Find chord', t => {
	t.is(nativeBrowserShortcut(key, 'linux'), 'find');
	t.is(nativeBrowserShortcut(key, 'win32'), 'find');
	t.is(
		nativeBrowserShortcut({...key, control: false, meta: true}, 'darwin'),
		'find',
	);
	t.is(nativeBrowserShortcut(key, 'darwin'), null);
	for (const other of [
		{type: 'keyUp'},
		{key: 'F6'},
		{key: 'Escape'},
		{control: false},
		{control: false, meta: true},
		{meta: true},
		{alt: true},
		{shift: true},
		{isAutoRepeat: true},
		{isComposing: true},
	])
		t.is(nativeBrowserShortcut({...key, ...other}, 'linux'), null);
});
