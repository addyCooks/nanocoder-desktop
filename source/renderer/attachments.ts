import {
	type Citation,
	MAX_CITATION_QUOTE_LENGTH,
	MAX_CITATIONS,
} from '@/shared/composer';
import {
	MAX_PROMPT_IMAGES,
	type PromptAttachment,
	type PromptImage,
} from '@/shared/ipc';

export const MAX_ATTACHMENTS = 20;

export type EditableImage = Extract<PromptAttachment, {kind: 'image' | 'file'}>;
export interface AttachmentChip {
	image?: EditableImage;
	id: string;
	thumbnail?: string;
	label: string;
	page?: {title: string; origin: string; url: string};
}

// Attachments belong to one thread and live only in memory until the next
// prompt carries them (CHAT-16): nothing here is written anywhere.
export type PendingAttachment =
	| Exclude<PromptAttachment, {kind: 'citation'}>
	| {
			kind: 'browser-page';
			url: string;
			displayTitle: string;
	  };

export type AttachmentStore = Record<string, PendingAttachment[]>;

// Rebuild the strict page request. Main resolves the title from the live page.
export function promptAttachments(
	items: readonly PendingAttachment[],
): PromptAttachment[] {
	return items.map(item =>
		item.kind === 'browser-page' && 'displayTitle' in item
			? {kind: 'browser-page', url: item.url, expectedTitle: item.displayTitle}
			: item,
	);
}

// Cited passages wait in main (not here) and go with the next message only.
export const citationAttachments = (
	citations: readonly Citation[],
): PromptAttachment[] =>
	citations.map(({quote, comment}) => ({kind: 'citation', quote, comment}));

// A send drops only the passages it carried; any cited since stay for the next one.
export const citationsAfterSend = (
	held: readonly Citation[],
	sent: readonly Citation[],
): Citation[] => {
	const gone = new Set(sent.map(item => item.id));
	return held.filter(item => !gone.has(item.id));
};

// Why a passage cannot be cited, or null. Too much is refused, never cut down.
export function citeRefusal(
	citations: readonly Citation[],
	quote: string,
): string | null {
	if (quote.length > MAX_CITATION_QUOTE_LENGTH)
		return `select less to cite: a passage can have up to ${MAX_CITATION_QUOTE_LENGTH} characters`;
	if (citations.length >= MAX_CITATIONS)
		return `you can cite up to ${MAX_CITATIONS} passages in one message`;
	return null;
}

export const attachmentKey = (projectId: string, threadId: string): string =>
	`${projectId}\u0000${threadId}`;

export function labelFor(item: PendingAttachment): string {
	if (item.kind === 'image') return item.note ?? 'Image';
	if (item.kind === 'file') return item.path;
	if (item.kind === 'browser-page') {
		try {
			const url = new URL(item.url);
			if ('displayTitle' in item && item.displayTitle)
				return `${item.displayTitle} · ${url.origin}`;
			return `page ${url.host}`;
		} catch {
			return 'page';
		}
	}
	return item.startLine === item.endLine
		? `${item.path}:${item.startLine} (comment)`
		: `${item.path}:${item.startLine}-${item.endLine} (comment)`;
}

export function chips(list: readonly PendingAttachment[]): AttachmentChip[] {
	return list.map((item, index) => {
		const label = labelFor(item);
		const chip: AttachmentChip = {id: `${index}:${label}`, label};
		if (
			item.kind === 'image' ||
			(item.kind === 'file' &&
				/\.(png|jpe?g|webp|gif|bmp|avif|ico)$/i.test(item.path))
		)
			chip.image = item;
		if (item.kind === 'image')
			chip.thumbnail = 'data:' + item.mimeType + ';base64,' + item.data;
		if (item.kind === 'browser-page') {
			try {
				const origin = new URL(item.url).origin;
				chip.page = {
					title:
						('displayTitle' in item && item.displayTitle) || 'browser page',
					origin,
					url: item.url,
				};
			} catch {}
		}
		return chip;
	});
}

// A file already attached is not attached twice; comments are always separate.
export function addAttachment(
	store: AttachmentStore,
	key: string,
	item: PendingAttachment,
): AttachmentStore {
	const current = store[key] ?? [];
	if (item.kind === 'browser-page') {
		const others = current.filter(other => other.kind !== 'browser-page');
		return others.length >= MAX_ATTACHMENTS
			? store
			: {...store, [key]: [...others, item]};
	}
	if (current.length >= MAX_ATTACHMENTS) return store;
	if (
		item.kind === 'image' &&
		current.filter(a => a.kind === 'image').length >= MAX_PROMPT_IMAGES
	)
		return store;
	if (
		item.kind === 'file' &&
		current.some(other => other.kind === 'file' && other.path === item.path)
	)
		return store;
	return {...store, [key]: [...current, item]};
}

export function removeAttachment(
	store: AttachmentStore,
	key: string,
	id: string,
): AttachmentStore {
	const current = store[key] ?? [];
	const kept = current.filter(
		(item, index) => `${index}:${labelFor(item)}` !== id,
	);
	if (kept.length === current.length) return store;
	const {[key]: _removed, ...rest} = store;
	return kept.length ? {...rest, [key]: kept} : rest;
}

export function clearAttachments(
	store: AttachmentStore,
	key: string,
): AttachmentStore {
	if (!(key in store)) return store;
	const {[key]: _removed, ...rest} = store;
	return rest;
}

// Forgets every thread of a project that has left the desktop, and no other.
export function forgetProjectAttachments(
	store: AttachmentStore,
	projectId: string,
): AttachmentStore {
	const prefix = attachmentKey(projectId, '');
	let next: AttachmentStore | null = null;
	for (const [key, list] of Object.entries(store)) {
		if (key.startsWith(prefix)) {
			if (!next) {
				next = {};
				for (const [keptKey, keptList] of Object.entries(store)) {
					if (keptKey === key) break;
					next[keptKey] = keptList;
				}
			}
		} else if (next) {
			next[key] = list;
		}
	}
	return next ?? store;
}

export function replaceImage(
	store: AttachmentStore,
	key: string,
	original: EditableImage,
	image: PromptImage,
): AttachmentStore {
	const list = store[key];
	const index = list?.indexOf(original) ?? -1;
	if (index < 0) return store;
	const next = list.slice();
	next[index] = image;
	return {...store, [key]: next};
}
