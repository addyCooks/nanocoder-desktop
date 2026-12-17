import type {TranscriptItem} from '@/renderer/transcript';

export function indexTurns(
	items: readonly TranscriptItem[],
	keys: readonly string[],
) {
	const turns: {key: string; prompt: string; answer: string}[] = [];
	for (const [i, item] of items.entries()) {
		if (item.kind === 'user')
			turns.push({key: keys[i], prompt: item.text.slice(0, 300), answer: ''});
		const turn = turns.at(-1);
		if (turn && item.kind === 'agent' && turn.answer.length < 500)
			turn.answer = (turn.answer + ' ' + item.text.slice(0, 500))
				.trim()
				.slice(0, 500);
	}
	return turns;
}
