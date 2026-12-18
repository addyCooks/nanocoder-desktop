import test from 'ava';
import {indexTurns} from './turn-index';

test('turn previews pair prompts with public answers only and preserve the original jump key', t => {
	const result = indexTurns(
		[
			{kind: 'user', text: 'First'},
			{kind: 'thought', text: 'private'},
			{kind: 'agent', text: 'Answer'},
			{kind: 'user', text: 'Next'},
		],
		['a', 'b', 'c', 'd'],
	);
	t.deepEqual(result, [
		{key: 'a', prompt: 'First', answer: 'Answer'},
		{key: 'd', prompt: 'Next', answer: ''},
	]);
});
