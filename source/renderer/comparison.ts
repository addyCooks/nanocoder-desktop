import type {TurnEvent} from '@/shared/ipc';

export function comparisonRoots<
	T extends {
		canonicalRoot: string;
		sessionCwd: string;
		availability: string;
		trusted: boolean;
	},
>(projects: T[], paths: string[], root: string) {
	const eligible = projects.filter(
		p =>
			p.trusted &&
			p.availability === 'available' &&
			p.sessionCwd === p.canonicalRoot &&
			paths.includes(p.canonicalRoot),
	);
	return eligible.some(p => p.canonicalRoot === root)
		? eligible.filter(p => p.canonicalRoot !== root)
		: [];
}

export function replyExcerpt(events: TurnEvent[]) {
	let text = '';
	for (const e of events)
		if (e.type === 'text') text = (text + e.text).slice(-2000);
	return text;
}
