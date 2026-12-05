import test from 'ava';
import {nativeBrowserRegionDirection} from '@/main/browser/keyboard';

const chord = {
	type: 'keyDown',
	key: 'F6',
	code: 'F6',
	control: true,
	meta: false,
	shift: false,
	alt: false,
	isComposing: false,
	isAutoRepeat: false,
};

test('#74 only routes a platform-modified native F6 keydown', t => {
	t.is(nativeBrowserRegionDirection(chord, 'linux'), 'forward');
	t.is(
		nativeBrowserRegionDirection({...chord, shift: true}, 'win32'),
		'backward',
	);
	t.is(
		nativeBrowserRegionDirection(
			{...chord, control: false, meta: true},
			'darwin',
		),
		'forward',
	);
	t.is(nativeBrowserRegionDirection(chord, 'darwin'), null);
	for (const patch of [
		{control: false},
		{control: false, shift: true},
		{meta: true},
		{alt: true},
		{isComposing: true},
		{isAutoRepeat: true},
		{type: 'keyUp'},
		{key: 'f', code: 'KeyF'},
		{key: 'x'},
	]) {
		t.is(nativeBrowserRegionDirection({...chord, ...patch}, 'linux'), null);
	}
});
