import {moveSelection} from '@/renderer/overlay-model';
import type {
	FileSearchEntry,
	FileSearchTruncationReason,
	FilesApi,
} from '@/shared/files';

export interface FilePickerState {
	projectId: string | null;
	open: boolean;
	query: string;
	status: 'idle' | 'loading' | 'ready' | 'error';
	entries: FileSearchEntry[];
	reasons: FileSearchTruncationReason[];
	error: string | null;
	selectedIndex: number;
}

export type FilePickerBridge = Pick<FilesApi, 'search'>;

export type SearchScheduler = (
	callback: () => void,
	delayMs: number,
) => () => void;

const defaultScheduler: SearchScheduler = (callback, delayMs) => {
	if (delayMs <= 0) {
		callback();
		return () => {};
	}
	const timer = window.setTimeout(callback, delayMs);
	return () => window.clearTimeout(timer);
};

export const emptyFilePickerState = (
	projectId: string | null,
): FilePickerState => ({
	projectId,
	open: false,
	query: '',
	status: 'idle',
	entries: [],
	reasons: [],
	error: null,
	selectedIndex: -1,
});

const REASON_LABELS: Record<
	Exclude<FileSearchTruncationReason, 'result-limit'>,
	string
> = {
	'directory-cap': 'directory scan limit reached',
	'entry-limit': 'stopped at the file scan limit',
	'depth-limit': 'deeper folders were skipped',
	'time-limit': 'stopped at the search time limit',
};

export function formatTruncationNotice(
	reasons: readonly FileSearchTruncationReason[],
): string | null {
	const parts = reasons
		.filter(reason => reason !== 'result-limit')
		.map(reason => REASON_LABELS[reason]);
	if (!parts.length) return null;
	return `results are truncated: ${parts.join(' · ')}. refine your search to narrow matches.`;
}

export function canTriggerFilePicker(context: {
	modalOpen: boolean;
	inTerminal: boolean;
	hasTrustedProject: boolean;
}): boolean {
	return !context.modalOpen && !context.inTerminal && context.hasTrustedProject;
}

const DEBOUNCE_MS = 60;

export class FilePickerController {
	private state: FilePickerState = emptyFilePickerState(null);
	private epoch = 0;
	private token = 0;
	private cancelScheduled: (() => void) | null = null;
	private disposed = false;

	constructor(
		private readonly bridge: FilePickerBridge,
		private readonly changed: (state: FilePickerState) => void,
		private readonly schedule: SearchScheduler = defaultScheduler,
	) {}

	getState(): FilePickerState {
		return this.state;
	}

	setProject(projectId: string | null): void {
		if (projectId === this.state.projectId) return;
		++this.epoch;
		++this.token;
		this.clearScheduled();
		this.update(emptyFilePickerState(projectId));
	}

	open(query = ''): void {
		if (!this.state.projectId) return;
		this.clearScheduled();
		this.update({
			...emptyFilePickerState(this.state.projectId),
			open: true,
			query,
			status: 'loading',
		});
		void this.runSearch(query);
	}

	close(): void {
		++this.token;
		this.clearScheduled();
		if (!this.state.open) return;
		this.update(emptyFilePickerState(this.state.projectId));
	}

	setQuery(query: string): void {
		if (!this.state.open || !this.state.projectId) return;
		++this.token;
		this.clearScheduled();
		this.update({
			...this.state,
			query,
			status: 'loading',
			entries: [],
			reasons: [],
			error: null,
			selectedIndex: -1,
		});
		const delay = query.trim() === '' ? 0 : DEBOUNCE_MS;
		this.cancelScheduled = this.schedule(() => {
			this.cancelScheduled = null;
			void this.runSearch(query);
		}, delay);
	}

	move(direction: 1 | -1 | 'home' | 'end'): void {
		const count = this.state.entries.length;
		if (!count) return;
		const next =
			direction === 'home'
				? 0
				: direction === 'end'
					? count - 1
					: moveSelection(this.state.selectedIndex, direction, count);
		if (next !== this.state.selectedIndex)
			this.update({...this.state, selectedIndex: next});
	}

	selectIndex(index: number): void {
		if (index < 0 || index >= this.state.entries.length) return;
		if (index !== this.state.selectedIndex)
			this.update({...this.state, selectedIndex: index});
	}

	selectedEntry(): FileSearchEntry | null {
		return this.state.entries[this.state.selectedIndex] ?? null;
	}

	dispose(): void {
		this.disposed = true;
		++this.epoch;
		++this.token;
		this.clearScheduled();
	}

	private clearScheduled(): void {
		this.cancelScheduled?.();
		this.cancelScheduled = null;
	}

	private async runSearch(query: string): Promise<void> {
		const projectId = this.state.projectId;
		if (!projectId || !this.state.open) return;
		const epoch = this.epoch;
		const token = ++this.token;
		const result = await this.bridge
			.search({projectId, query})
			.catch(() => null);
		if (
			this.disposed ||
			epoch !== this.epoch ||
			token !== this.token ||
			!this.state.open
		)
			return;
		if (result?.ok) {
			const entries = result.value.entries;
			this.update({
				...this.state,
				status: 'ready',
				entries,
				reasons: result.value.reasons,
				error: null,
				selectedIndex: entries.length > 0 ? 0 : -1,
			});
			return;
		}
		this.update({
			...this.state,
			status: 'error',
			entries: [],
			reasons: [],
			error: result
				? result.error.message
				: 'Project files could not be searched',
			selectedIndex: -1,
		});
	}

	private update(next: FilePickerState): void {
		if (this.disposed) return;
		this.state = next;
		this.changed(next);
	}
}
