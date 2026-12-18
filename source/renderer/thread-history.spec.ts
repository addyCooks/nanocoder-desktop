import test from 'ava';
import {branchDraft, searchMessages} from '@/renderer/thread-history';
import type {TranscriptItem} from '@/renderer/transcript';

const items: TranscriptItem[] = [
	{kind: 'user', text: 'First'},
	{kind: 'thought', text: 'hidden'},
	{kind: 'agent', text: 'Answer'},
	{kind: 'user', text: 'Second'},
	{kind: 'agent', text: 'future'},
];

test('CHAT-04 branches include only public earlier exchanges and the editable prompt', t => {
	t.is(branchDraft(items, 0), 'First');
	const text = branchDraft(items, 3);
	t.true(text.includes('First'));
	t.true(text.includes('Answer'));
	t.true(text.endsWith('Second'));
	t.false(text.includes('hidden'));
	t.false(text.includes('future'));
	t.throws(() => branchDraft(items, 1));
});
test('search matches messages without disclosing private thinking', t => {
	t.deepEqual(searchMessages(items, 'hidden'), []);
	t.deepEqual(searchMessages(items, 'aNsWeR'), ['Answer']);
});
