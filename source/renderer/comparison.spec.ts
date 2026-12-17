import test from 'ava';
import {comparisonRoots, replyExcerpt} from './comparison';

test('comparisons require two different trusted worktrees in the same repository', t => {
	const projects = ['/one', '/two', '/other', '/missing', '/untrusted'].map(
		canonicalRoot => ({
			canonicalRoot,
			sessionCwd: canonicalRoot,
			trusted: canonicalRoot !== '/untrusted',
			availability: canonicalRoot === '/missing' ? 'missing' : 'available',
		}),
	);
	const paths = ['/one', '/two', '/untrusted', '/missing'];
	t.deepEqual(
		comparisonRoots(projects, paths, '/one').map(x => x.canonicalRoot),
		['/two'],
	);
	t.deepEqual(comparisonRoots(projects, paths, '/other'), []);
});
test('comparison includes only answer text, bounded and excluding tool or thought events', t => {
	t.is(
		replyExcerpt([
			{type: 'thought', text: 'private'},
			{type: 'text', text: 'a'},
			{type: 'text', text: 'b'},
		]),
		'ab',
	);
	t.true(replyExcerpt([{type: 'text', text: 'x'.repeat(4000)}]).length <= 2000);
});
