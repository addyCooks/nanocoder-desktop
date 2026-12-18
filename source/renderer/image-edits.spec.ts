import test from 'ava';
import {annotation, fitSize, removeBackground} from '@/renderer/image-edits';

test('CHAT-16 scale within bounds without distorting tall or tiny images', t => {
	t.deepEqual(fitSize(800, 3200), {width: 512, height: 2048});
	t.deepEqual(fitSize(1, 1), {width: 1, height: 1});
	t.deepEqual(fitSize(400, 200, 100), {width: 100, height: 50});
});
test('CHAT-16 remove only connected background and respect the selected area', t => {
	const pixels = new Uint8ClampedArray(
		Array.from('0000001110010100111000000', n => [+n * 255, 0, 0, 255]).flat(),
	);
	const alpha = (i: number) => pixels[4 * i + 3];
	removeBackground(pixels, 5, 0);
	t.is(alpha(0), 0);
	t.is(alpha(24), 0);
	t.is(alpha(6), 255);
	t.is(alpha(12), 255);
	removeBackground(pixels, 5, 0, {x: 0.5, y: 0.5});
	t.is(alpha(12), 0);
	t.is(alpha(6), 255);
});
test('CHAT-16 pin coordinates match the preview after resizing', t => {
	t.is(
		annotation('  Look here ', [{x: 0.255, y: 0.125, text: ' Move left '}]),
		'Look here\n1. (25.5% right, 12.5% down from top left) Move left',
	);
});
