import test from 'ava';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {emptyTranscript, type Transcript} from '@/renderer/transcript';
import {UsageBody} from '@/renderer/usage-body';

function render(transcript: Transcript | null) {
	return renderToStaticMarkup(
		createElement(UsageBody, {
			thread: transcript ? {title: 'Example', transcript} : null,
		}),
	);
}

test('usage distinguishes no selection, an empty transcript and unreported metrics', t => {
	t.true(render(null).includes('Select a thread'));
	const empty = render(emptyTranscript);
	t.true(empty.includes('No turn usage reported'));
	t.true(empty.includes('<dt>Your messages</dt><dd>0</dd>'));
	t.false(empty.includes('Context window'));
	t.false(empty.includes('Estimated cost'));
});

test('loaded activity and the latest report retain their own scopes', t => {
	const html = render({
		permissions: [],
		context: {used: 23, size: 100, cost: {amount: 2, currency: 'EUR'}},
		items: [
			{kind: 'user', text: 'one'},
			{kind: 'agent', text: 'ok', metadata: {usage: {totalTokens: 80}}},
			{kind: 'user', text: 'two'},
			{kind: 'tool', id: 'one', status: 'completed', title: 'read'},
			{
				kind: 'tool',
				id: 'two',
				status: 'pending',
				title: 'read',
				approvalOnly: true,
			},
			{kind: 'turn-metadata', metadata: {usage: {outputTokens: 0, cost: 0}}},
		],
	});
	t.true(html.includes('<dt>Your messages</dt><dd>2</dd>'));
	t.true(html.includes('<dt>Tool calls</dt><dd>1</dd>'));
	t.true(html.includes('23 / 100 tokens'));
	t.regex(html, /<meter[^>]+max="100" value="23"/);
	t.true(html.includes('2 EUR'));
	t.true(html.includes('<dt>Output tokens</dt><dd>0</dd>'));
	t.true(html.includes('<dt>Estimated cost</dt><dd>0 USD</dd>'));
	t.false(html.includes('Total tokens'));
	t.false(html.includes('Input tokens'));
});

test('ACP zero padding is ambiguous for total-only and one-sided token reports', t => {
	for (const [inputTokens, outputTokens] of [
		[0, 0],
		[400, 0],
		[0, 400],
		[320, 80],
	] as const) {
		const html = render({
			...emptyTranscript,
			items: [
				{
					kind: 'turn-metadata',
					metadata: {usage: {totalTokens: 400, inputTokens, outputTokens}},
				},
			],
		});
		t.true(
			/Total tokens<\/dt><dd>(?:<meter[^>]*><\/meter>)?400<\/dd>/.test(html),
		);
		t.is(html.includes('<meter'), inputTokens > 0 || outputTokens > 0);
		t.is(html.includes('Input tokens'), inputTokens > 0);
		t.is(html.includes('Output tokens'), outputTokens > 0);
	}
});

test('partial token counts share one scale and retain an explicit zero', t => {
	const html = render({
		...emptyTranscript,
		items: [
			{
				kind: 'turn-metadata',
				metadata: {
					usage: {inputTokens: 60, thoughtTokens: 12, cachedReadTokens: 0},
				},
			},
		],
	});
	t.deepEqual(
		Array.from(
			html.matchAll(
				/<meter aria-hidden="true" min="0" max="60" value="(\d+)"/g,
			),
			match => match[1],
		),
		['60', '12', '0'],
	);
	t.false(html.includes('Total tokens'));
});
