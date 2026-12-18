import type {TurnEvent} from '@/shared/ipc';
import {joinUserMessagePresentation} from '@/shared/user-message-presentation';

const SNAPSHOT_LIMIT = 16 * 1024 * 1024;
const CHUNK_LIMIT = 64 * 1024;
const TRIMMED_TITLE = 'earlier messages are no longer held here';

const sizes = new WeakMap<TurnEvent, number>();
const totals = new WeakMap<TurnEvent[], number>();

function sizeOf(event: TurnEvent): number {
	let size = sizes.get(event);
	if (size === undefined) {
		size = JSON.stringify(event).length + 1;
		sizes.set(event, size);
	}
	return size;
}

const sum = (events: readonly TurnEvent[]) =>
	events.reduce((total, event) => total + sizeOf(event), 0);

type StateEvent = Extract<
	TurnEvent,
	{type: 'commands' | 'mode' | 'config' | 'context'}
>;

// These create no transcript row and only their latest value is shown.
const isState = (event: TurnEvent): event is StateEvent =>
	!event.metadata &&
	(event.type === 'commands' ||
		event.type === 'mode' ||
		event.type === 'config' ||
		event.type === 'context');

function join(previous: TurnEvent, next: TurnEvent): TurnEvent | undefined {
	// Metadata attaches to whatever precedes it, so nothing joins past it.
	if (previous.metadata) return undefined;
	switch (next.type) {
		case 'user':
		case 'text':
		case 'thought':
			return previous.type === next.type &&
				previous.messageId === next.messageId &&
				(next.type !== 'user' || next.messageId !== undefined) &&
				previous.text.length < CHUNK_LIMIT
				? {
						...(next.type === 'user' ? {...next, ...previous} : next),
						...(previous.type === 'user' && next.type === 'user'
							? joinUserMessagePresentation(previous, next)
							: {}),
						text: previous.text + next.text,
						...(next.metadata && {metadata: next.metadata}),
					}
				: undefined;
		case 'compaction-chunk':
			return previous.type === next.type &&
				previous.id === next.id &&
				previous.text.length < CHUNK_LIMIT
				? {...next, text: previous.text + next.text}
				: undefined;
		case 'session-message':
			return previous.type === next.type &&
				previous.id === next.id &&
				previous.append &&
				next.append &&
				previous.text !== undefined &&
				next.text !== undefined &&
				previous.text.length < CHUNK_LIMIT
				? {
						...previous,
						...next,
						sender: next.sender ?? previous.sender,
						recipient: next.recipient ?? previous.recipient,
						text: previous.text + next.text,
					}
				: undefined;
		case 'tool': {
			if (
				previous.type !== 'tool' ||
				previous.id !== next.id ||
				previous.status !== next.status ||
				previous.history ||
				next.history
			)
				return undefined;
			const details = (previous.details || next.details) && {
				...previous.details,
				...next.details,
			};
			const delegation = previous.delegation ?? next.delegation;
			return {
				...previous,
				...next,
				title: next.title ?? previous.title,
				toolKind: next.toolKind || previous.toolKind,
				...(details && {details}),
				...(delegation && {delegation}),
				...((previous.approvalOnly || next.approvalOnly) && {
					approvalOnly: true as const,
				}),
			};
		}
		default:
			return undefined;
	}
}

const isOpenPermission = (event: TurnEvent, id: string) =>
	event.type === 'permission' && !event.metadata && event.request.id === id;

function add(log: TurnEvent[], event: TurnEvent): number {
	let tail = log.length;
	while (tail > 0 && isState(log[tail - 1])) tail--;
	if (isState(event)) {
		for (let index = tail; index < log.length; index++) {
			if (log[index].type !== event.type) continue;
			const [replaced] = log.splice(index, 1);
			log.push(event);
			return sizeOf(event) - sizeOf(replaced);
		}
	} else if (event.type === 'permission-closed' && !event.metadata) {
		let open = log.length - 1;
		while (open >= 0 && !isOpenPermission(log[open], event.id)) open--;
		if (open >= 0) return -sizeOf(log.splice(open, 1)[0]);
	} else if (tail > 0) {
		const previous = log[tail - 1];
		const joined = join(previous, event);
		if (joined) {
			// Measuring only the added text keeps a long reply from costing O(n^2).
			if (
				event.type !== 'tool' &&
				'text' in event &&
				!event.metadata &&
				!(
					event.type === 'user' &&
					(event.attachmentSummary ||
						(joined.type === 'user' && joined.displayText !== undefined))
				)
			)
				sizes.set(
					joined,
					sizeOf(previous) + JSON.stringify(event.text).length - 2,
				);
			log[tail - 1] = joined;
			return sizeOf(joined) - sizeOf(previous);
		}
	}
	log.push(event);
	return sizeOf(event);
}

function withoutOldest(log: TurnEvent[], target: number): TurnEvent[] {
	const held = log.filter(
		event => !(event.type === 'notice' && event.title === TRIMMED_TITLE),
	);
	const notice: TurnEvent = {
		type: 'notice',
		severity: 'info',
		title: TRIMMED_TITLE,
	};
	const budget = target - sizeOf(notice);
	let size = sum(held);
	let start = 0;
	let lastTurn = 0;
	for (let index = 0; index < held.length; index++) {
		if (index > 0 && held[index].type === 'user') {
			lastTurn = index;
			start = index;
			if (size <= budget) break;
		}
		size -= sizeOf(held[index]);
	}
	const turns = held.slice(start);
	const kept = start === lastTurn && sum(turns) > budget;
	const prompt = turns[0]?.type === 'user' && (kept || start === 0) ? 1 : 0;
	let cut = prompt;
	let remaining = sum(turns);
	while (cut < turns.length - 1 && remaining > budget)
		remaining -= sizeOf(turns[cut++]);

	const dropped = [...held.slice(0, start), ...turns.slice(prompt, cut)];
	const rest = turns.slice(cut);
	const states = new Map<TurnEvent['type'], TurnEvent>();
	for (const event of dropped)
		if (isState(event)) states.set(event.type, event);
	for (const event of rest) states.delete(event.type);
	const carried = [
		...states.values(),
		...dropped.filter(event => event.type === 'permission'),
	];
	return [...turns.slice(0, prompt), notice, ...carried, ...rest];
}

export function appendToSnapshot(
	log: TurnEvent[],
	incoming: readonly TurnEvent[],
	limit = SNAPSHOT_LIMIT,
): void {
	let total = totals.get(log) ?? sum(log);
	for (const event of incoming) {
		total += add(log, event);
		if (total <= limit) continue;
		const trimmed = withoutOldest(log, Math.floor(limit * 0.75));
		log.length = 0;
		for (const kept of trimmed) log.push(kept);
		total = sum(log);
	}
	totals.set(log, total);
}
