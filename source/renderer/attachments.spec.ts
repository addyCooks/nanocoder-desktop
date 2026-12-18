import test from 'ava';
import {
	addAttachment,
	attachmentKey,
	chips,
	citationAttachments,
	citationsAfterSend,
	citeRefusal,
	clearAttachments,
	forgetProjectAttachments,
	labelFor,
	MAX_ATTACHMENTS,
	promptAttachments,
	removeAttachment,
	replaceImage,
} from '@/renderer/attachments';
import {MAX_CITATION_QUOTE_LENGTH, MAX_CITATIONS} from '@/shared/composer';
import type {PromptAttachment} from '@/shared/ipc';

const file = (path: string): PromptAttachment => ({kind: 'file', path});
const comment = (
	path: string,
	startLine = 1,
	endLine = startLine,
): PromptAttachment => ({
	kind: 'review-comment',
	path,
	startLine,
	endLine,
	side: 'unstaged',
	comment: 'why',
	excerpt: '',
});

test('CHAT-16 attachments are kept per thread, never shared between threads or projects', t => {
	const one = attachmentKey('p', 'a');
	const two = attachmentKey('p', 'b');
	const other = attachmentKey('q', 'a');
	t.not(one, two);
	t.not(one, other);
	let store = addAttachment({}, one, file('a.ts'));
	store = addAttachment(store, two, file('b.ts'));
	t.deepEqual(store[one], [file('a.ts')]);
	t.deepEqual(store[two], [file('b.ts')]);
	t.is(store[other], undefined);
});

test('FILE-08 the same file is attached once, but each review comment is its own attachment', t => {
	const key = attachmentKey('p', 't');
	let store = addAttachment({}, key, file('a.ts'));
	const same = addAttachment(store, key, file('a.ts'));
	t.is(same, store);
	store = addAttachment(store, key, comment('a.ts', 4));
	store = addAttachment(store, key, comment('a.ts', 4));
	t.is(store[key].length, 3);
});

test('CHAT-16 at most 20 attachments ride with one message', t => {
	const key = attachmentKey('p', 't');
	let store = {};
	for (let index = 0; index < MAX_ATTACHMENTS + 5; index++)
		store = addAttachment(store, key, file(`f${index}.ts`));
	t.is((store as Record<string, unknown[]>)[key].length, MAX_ATTACHMENTS);
});

test('CHAT-16 chips show a plain label and can each be removed', t => {
	const key = attachmentKey('p', 't');
	let store = addAttachment({}, key, file('src/a.ts'));
	store = addAttachment(store, key, comment('src/a.ts', 3, 5));
	store = addAttachment(store, key, comment('src/b.ts', 9));
	t.deepEqual(
		chips(store[key]).map(chip => chip.label),
		['src/a.ts', 'src/a.ts:3-5 (comment)', 'src/b.ts:9 (comment)'],
	);
	const [first, second] = chips(store[key]);
	store = removeAttachment(store, key, second.id);
	t.deepEqual(
		chips(store[key]).map(chip => chip.label),
		['src/a.ts', 'src/b.ts:9 (comment)'],
	);
	t.is(removeAttachment(store, key, 'missing'), store);
	t.is(removeAttachment(store, 'unknown', first.id), store);
	store = removeAttachment(store, key, chips(store[key])[0].id);
	store = removeAttachment(store, key, chips(store[key])[0].id);
	t.false(key in store);
	t.is(labelFor(comment('x', 2, 2)), 'x:2 (comment)');
});

test('CHAT-16 clearing after a send forgets only that thread', t => {
	const one = attachmentKey('p', 'a');
	const two = attachmentKey('p', 'b');
	let store = addAttachment({}, one, file('a.ts'));
	store = addAttachment(store, two, file('b.ts'));
	const cleared = clearAttachments(store, one);
	t.false(one in cleared);
	t.deepEqual(cleared[two], [file('b.ts')]);
	t.is(clearAttachments(cleared, one), cleared);
});

test('BRW-10 a page chip names the site and a second page replaces the first', t => {
	const page = (url: string): PromptAttachment => ({kind: 'browser-page', url});
	t.is(labelFor(page('http://localhost:5173/app?x=1')), 'page localhost:5173');
	t.is(labelFor(page('https://example.com/a')), 'page example.com');
	const key = attachmentKey('p', 't');
	let store = addAttachment({}, key, file('a.ts'));
	store = addAttachment(store, key, page('http://localhost:3000/'));
	store = addAttachment(store, key, page('http://localhost:5173/'));
	t.deepEqual(store[key], [file('a.ts'), page('http://localhost:5173/')]);
});

test('a project that leaves the desktop forgets its own threads only (CHAT-16)', t => {
	const mine = attachmentKey('p', 'a');
	const sibling = attachmentKey('pq', 'a');
	let store = addAttachment({}, mine, file('a.ts'));
	store = addAttachment(store, attachmentKey('p', 'b'), file('b.ts'));
	store = addAttachment(store, sibling, file('c.ts'));
	t.deepEqual(forgetProjectAttachments(store, 'p'), {
		[sibling]: [file('c.ts')],
	});
	t.is(forgetProjectAttachments(store, 'missing'), store);
});

test('UI-12 the page tile sends its reviewed title and URL for revalidation', t => {
	const page = {
		kind: 'browser-page' as const,
		url: 'http://localhost:5173/detail',
		displayTitle: 'Harbor preview',
	};
	t.deepEqual(chips([page])[0].page, {
		title: 'Harbor preview',
		origin: 'http://localhost:5173',
		url: page.url,
	});
	t.deepEqual(promptAttachments([page]), [
		{kind: 'browser-page', url: page.url, expectedTitle: page.displayTitle},
	]);
});

test('CHAT-16 editing replaces one image in its own draft even at capacity', t => {
	const original = {kind: 'file', path: 'screen.PNG'} as const;
	const edited = {kind: 'image', mimeType: 'image/png', data: 'copy'} as const;
	const list = [
		original,
		...Array.from({length: 19}, (_, i) => file(String(i))),
	];
	const store = {a: list, b: [original]};
	t.is(chips(list)[0].image, original);
	t.is(chips(list)[1].image, undefined);
	const next = replaceImage(store, 'a', original, edited);
	t.deepEqual(next.a, [edited, ...list.slice(1)]);
	t.is(next.b, store.b);
	t.is(store.a[0], original);
	t.is(replaceImage(next, 'a', original, edited), next);
	t.is(replaceImage(next, 'missing', edited, edited), next);
});

test('#73 a cited passage is sent as one citation attachment with its comment, in order', t => {
	t.deepEqual(
		citationAttachments([
			{id: 'a', quote: 'first', comment: 'why'},
			{id: 'b', quote: 'second', comment: ''},
		]),
		[
			{kind: 'citation', quote: 'first', comment: 'why'},
			{kind: 'citation', quote: 'second', comment: ''},
		],
	);
	t.deepEqual(citationAttachments([]), []);
});

test('#73 a passage over the limit or a sixth citation is refused with a reason, never cut down', t => {
	const one = {id: 'a', quote: 'q', comment: ''};
	t.is(citeRefusal([], 'x'.repeat(MAX_CITATION_QUOTE_LENGTH)), null);
	t.regex(
		citeRefusal([], 'x'.repeat(MAX_CITATION_QUOTE_LENGTH + 1)) ?? '',
		/select less to cite.*2000 characters/,
	);
	t.is(citeRefusal(Array(MAX_CITATIONS - 1).fill(one), 'q'), null);
	t.regex(
		citeRefusal(Array(MAX_CITATIONS).fill(one), 'q') ?? '',
		/up to 5 passages/,
	);
});

test('#73 a send drops only the passages it carried, so one cited while it was in flight stays', t => {
	const sent = [
		{id: 'a', quote: 'first', comment: 'one'},
		{id: 'b', quote: 'second', comment: ''},
	];
	const late = {id: 'c', quote: 'cited during the send', comment: ''};
	t.deepEqual(citationsAfterSend([...sent, late], sent), [late]);
	t.deepEqual(citationsAfterSend(sent, sent), []);
	t.deepEqual(citationsAfterSend([], sent), []);
});
