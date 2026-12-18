import test from 'ava';
import {correctSpeech, dictionary, insertSpeech} from '@/renderer/dictation';

test('dictation replaces only the selection, with spacing and a caret before trailing text', t => {
	t.deepEqual(insertSpeech('Check this file', 6, 10, '  my  '), {
		draft: 'Check my file',
		caret: 8,
	});
	t.deepEqual(insertSpeech('Readme', 4, 4, 'to'), {
		draft: 'Read to me',
		caret: 7,
	});
	t.deepEqual(insertSpeech('Test.', 4, 4, 'this'), {
		draft: 'Test this.',
		caret: 9,
	});
	t.deepEqual(insertSpeech('First\n', 6, 6, 'Next'), {
		draft: 'First\nNext',
		caret: 10,
	});
});

test('dictionary matches whole phrases once and accepts only technical terms', t => {
	const entries = dictionary(
		'nano coder = Nanocoder\nnode = Node.js\nnode js = Node.js',
	);
	t.is(
		correctSpeech('Nano coder uses node js, node and nodes.', entries),
		'Nanocoder uses Node.js, Node.js and nodes.',
	);
	for (const invalid of [
		'a = <html>',
		'hi = $(secret)',
		'hello = hi\nHELLO = echo',
		'node',
		'a = hi; run',
	])
		t.throws(() => dictionary(invalid));
});

test('speech matching treats dictionary keys as literal text', t => {
	const entries = new Map([['a+b', 'literal']]);
	t.is(correctSpeech('A+B and ab', entries), 'literal and ab');
});
