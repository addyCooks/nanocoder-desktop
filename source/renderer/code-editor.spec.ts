import test from 'ava';
import {clampLine} from '@/renderer/code-editor';

test('FILE-03 clampLine bounds requested line numbers to the document line count', t => {
	t.is(clampLine(1, 10), 1);
	t.is(clampLine(5, 10), 5);
	t.is(clampLine(99, 10), 10);
	t.is(clampLine(0, 10), 1);
	t.is(clampLine(-4, 10), 1);
	t.is(clampLine(3.7, 10), 1);
	t.is(clampLine(Number.NaN, 10), 1);
	t.is(clampLine(2, 0), 1);
});
