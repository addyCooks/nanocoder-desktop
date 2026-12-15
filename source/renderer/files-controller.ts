import type {
	FileEntry,
	FileListing,
	FilePreview,
	FilesApi,
	FilesEvent,
} from '@/shared/files';
import type {ReviewMark} from '@/shared/review';

export interface DirectoryState {
	status: 'loading' | 'ready' | 'error';
	listing: FileListing | null;
	error: string | null;
}

export interface PreviewState {
	path: string;
	status: 'loading' | 'ready' | 'error';
	value: FilePreview | null;
	error: string | null;
	line?: number;
	// Bumped on each explicit open so navigating to a line in an open file scrolls again.
	openRevision?: number;
	// The editor holds text that is not saved; a change on disk does not replace it.
	dirty?: boolean;
	saving?: boolean;
	saveError?: string | null;
}

export interface FilesState {
	projectId: string | null;
	directories: Record<string, DirectoryState>;
	expanded: string[];
	selected: string | null;
	preview: PreviewState | null;
	watch: 'active' | 'limited';
}

export type FilesBridge = Pick<FilesApi, 'list' | 'preview' | 'onEvent'> &
	Partial<Pick<FilesApi, 'save'>>;

export const emptyFilesState = (projectId: string | null): FilesState => ({
	projectId,
	directories: {},
	expanded: [],
	selected: null,
	preview: null,
	watch: 'active',
});

const joinPath = (directory: string, name: string): string =>
	directory ? `${directory}/${name}` : name;

export const parentPath = (path: string): string =>
	path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

// Lazy project tree state: one directory per request, expanded folders kept,
// and any answer that arrives after the project or folder changed is dropped.
export class FilesController {
	private state: FilesState = emptyFilesState(null);
	private epoch = 0;
	private readonly sequence = new Map<string, number>();
	private readonly stale = new Set<string>();
	private previews = 0;
	private disposed = false;
	private readonly unsubscribe: () => void;
	private readonly listeners = new Set<() => void>();

	constructor(
		private readonly bridge: FilesBridge,
		private readonly changed: (state: FilesState) => void,
		private readonly confirmDiscard: (path: string) => boolean = () => true,
	) {
		this.unsubscribe = bridge.onEvent(event => this.receive(event));
	}

	getState = (): FilesState => this.state;

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	select(projectId: string | null): void {
		if (projectId === this.state.projectId) return;
		++this.epoch;
		this.sequence.clear();
		this.stale.clear();
		this.update(emptyFilesState(projectId));
		if (projectId) void this.load('');
	}

	toggle(path: string): void {
		const open = this.state.expanded.includes(path);
		this.update({
			...this.state,
			expanded: open
				? this.state.expanded.filter(value => value !== path)
				: [...this.state.expanded, path],
			selected: path,
		});
		if (open) return;
		const expandedSet = new Set(this.state.expanded);
		const ready = this.state.directories[path]?.status === 'ready';
		if (!ready || this.stale.has(path)) void this.load(path, ready);
		const prefix = `${path}/`;
		for (const descendant of this.state.expanded) {
			if (
				!descendant.startsWith(prefix) ||
				!this.isVisible(descendant, expandedSet)
			)
				continue;
			const descendantReady =
				this.state.directories[descendant]?.status === 'ready';
			if (!descendantReady || this.stale.has(descendant))
				void this.load(descendant, descendantReady);
		}
	}

	focus(path: string | null): void {
		if (path !== this.state.selected)
			this.update({...this.state, selected: path});
	}

	openInProject(projectId: string, path: string, line?: number): Promise<void> {
		if (this.state.projectId !== projectId) this.select(projectId);
		return this.open(path, line);
	}

	async open(path: string, line?: number): Promise<void> {
		const projectId = this.state.projectId;
		if (!projectId) return;
		const current = this.state.preview;
		if (current?.dirty) {
			if (current.path === path) {
				this.update({
					...this.state,
					selected: path,
					preview: {
						...current,
						...(line !== undefined ? {line} : {}),
						openRevision: ++this.previews,
					},
				});
				return;
			}
			if (!this.confirmDiscard(current.path)) return;
		}
		const safeLine =
			typeof line === 'number' && Number.isSafeInteger(line) && line >= 1
				? line
				: undefined;
		const epoch = this.epoch;
		const token = ++this.previews;
		this.update({
			...this.state,
			selected: path,
			preview: {
				path,
				status: 'loading',
				value: null,
				error: null,
				...(safeLine !== undefined ? {line: safeLine} : {}),
				openRevision: token,
			},
		});
		const result = await this.bridge
			.preview({projectId, path})
			.catch(() => null);
		if (this.disposed || epoch !== this.epoch || token !== this.previews)
			return;
		this.update({
			...this.state,
			preview: result?.ok
				? {
						path,
						status: 'ready',
						value: result.value,
						error: null,
						...(safeLine !== undefined ? {line: safeLine} : {}),
						openRevision: token,
					}
				: {
						path,
						status: 'error',
						value: null,
						error: result ? result.error.message : 'The file could not be read',
						...(safeLine !== undefined ? {line: safeLine} : {}),
						openRevision: token,
					},
		});
	}

	closePreview(): boolean {
		const current = this.state.preview;
		if (current?.dirty && !this.confirmDiscard(current.path)) return false;
		++this.previews;
		this.update({...this.state, preview: null});
		return true;
	}

	edit(dirty: boolean): void {
		const preview = this.state.preview;
		if (
			!preview ||
			preview.status !== 'ready' ||
			Boolean(preview.dirty) === dirty
		)
			return;
		this.update({...this.state, preview: {...preview, dirty, saveError: null}});
	}

	async save(text: string): Promise<boolean> {
		const projectId = this.state.projectId;
		const preview = this.state.preview;
		const value = preview?.value;
		if (!projectId || !preview || value?.kind !== 'text' || !this.bridge.save)
			return false;
		if (preview.saving) return false;
		const epoch = this.epoch;
		const token = this.previews;
		this.update({
			...this.state,
			preview: {...preview, saving: true, saveError: null},
		});
		const result = await this.bridge
			.save({
				projectId,
				path: preview.path,
				text,
				expected: {size: value.size, modified: value.modified},
			})
			.catch(() => null);
		const latest = this.state.preview;
		if (
			this.disposed ||
			epoch !== this.epoch ||
			token !== this.previews ||
			!latest ||
			latest.path !== preview.path
		)
			return false;
		if (!result?.ok) {
			this.update({
				...this.state,
				preview: {
					...latest,
					saving: false,
					saveError: result
						? result.error.message
						: 'The file could not be saved',
				},
			});
			return false;
		}
		this.update({
			...this.state,
			preview: {
				...latest,
				value: result.value,
				saving: false,
				saveError: null,
			},
		});
		return true;
	}

	// A change on disk: read again in place, keeping the shown text until the
	// answer arrives, and never over unsaved edits.
	private async reload(): Promise<void> {
		const projectId = this.state.projectId;
		const preview = this.state.preview;
		if (!projectId || preview?.status !== 'ready' || preview.dirty) return;
		const epoch = this.epoch;
		const token = this.previews;
		const result = await this.bridge
			.preview({projectId, path: preview.path})
			.catch(() => null);
		const latest = this.state.preview;
		if (
			this.disposed ||
			epoch !== this.epoch ||
			token !== this.previews ||
			!latest ||
			latest.path !== preview.path ||
			latest.dirty ||
			latest.saving ||
			!result?.ok
		)
			return;
		this.update({...this.state, preview: {...latest, value: result.value}});
	}

	// Lists the root and every visible open folder again; hidden folders are marked stale.
	async refresh(): Promise<void> {
		const expandedSet = new Set(this.state.expanded);
		const visible = ['', ...this.state.expanded].filter(dir =>
			this.isVisible(dir, expandedSet),
		);
		for (const directory of Object.keys(this.state.directories))
			if (!this.isVisible(directory, expandedSet)) this.stale.add(directory);
		await Promise.all(visible.map(path => this.load(path, true)));
		void this.reload();
	}

	dispose(): void {
		this.disposed = true;
		++this.epoch;
		this.listeners.clear();
		this.unsubscribe();
	}

	private async load(path: string, keep = false): Promise<void> {
		const projectId = this.state.projectId;
		if (!projectId) return;
		this.stale.delete(path);
		const epoch = this.epoch;
		const token = (this.sequence.get(path) ?? 0) + 1;
		this.sequence.set(path, token);
		const previous = this.state.directories[path];
		this.setDirectory(path, {
			status: keep && previous?.listing ? 'ready' : 'loading',
			listing: previous?.listing ?? null,
			error: null,
		});
		const result = await this.bridge.list({projectId, path}).catch(() => null);
		if (
			this.disposed ||
			epoch !== this.epoch ||
			token !== this.sequence.get(path)
		)
			return;
		if (result?.ok) {
			this.setDirectory(path, {
				status: 'ready',
				listing: result.value,
				error: null,
			});
			if (result.value.watch !== this.state.watch)
				this.update({...this.state, watch: result.value.watch});
			return;
		}
		if (result && !result.ok && result.error.code === 'NOT_FOUND' && path) {
			// The folder is gone: close it and drop what was shown inside it.
			const directories = {...this.state.directories};
			for (const key of Object.keys(directories))
				if (key === path || key.startsWith(`${path}/`)) {
					delete directories[key];
					this.stale.delete(key);
				}
			this.update({
				...this.state,
				directories,
				expanded: this.state.expanded.filter(
					value => value !== path && !value.startsWith(`${path}/`),
				),
			});
			return;
		}
		this.setDirectory(path, {
			status: 'error',
			listing: previous?.listing ?? null,
			error: result ? result.error.message : 'The folder could not be listed',
		});
	}

	private setDirectory(path: string, value: DirectoryState): void {
		this.update({
			...this.state,
			directories: {...this.state.directories, [path]: value},
		});
	}

	private isVisible(path: string, expanded: ReadonlySet<string>): boolean {
		if (!path) return true;
		let current = '';
		for (const part of path.split('/')) {
			current = current ? `${current}/${part}` : part;
			if (!expanded.has(current)) return false;
		}
		return true;
	}

	private isAliasedDirectory(path: string): boolean {
		if (!path) return false;
		const parts = path.split('/');
		let parent = '';
		for (const part of parts) {
			const entry = this.state.directories[parent]?.listing?.entries.find(
				item => item.name === part,
			);
			if (entry?.link === 'inside') return true;
			parent = parent ? `${parent}/${part}` : part;
		}
		return false;
	}

	private receive(event: FilesEvent): void {
		if (this.disposed || event.projectId !== this.state.projectId) return;
		if (event.type === 'watch-limit') {
			this.update({...this.state, watch: 'limited'});
			return;
		}
		if (event.type !== 'changed') return;
		if (event.overflow) {
			void this.refresh();
			return;
		}
		const expandedSet = new Set(this.state.expanded);
		for (const directory of event.directories)
			if (this.isVisible(directory, expandedSet))
				void this.load(directory, true);
			else if (directory in this.state.directories) this.stale.add(directory);
		if (event.directories.length > 0)
			for (const cached of Object.keys(this.state.directories))
				if (
					!this.isVisible(cached, expandedSet) &&
					this.isAliasedDirectory(cached)
				)
					this.stale.add(cached);
		const preview = this.state.preview;
		if (
			preview?.status === 'ready' &&
			event.directories.includes(parentPath(preview.path))
		)
			void this.reload();
	}

	private update(next: FilesState): void {
		if (this.disposed) return;
		this.state = next;
		this.changed(next);
		for (const listener of this.listeners) listener();
	}
}

export interface EntryRow {
	type: 'entry';
	path: string;
	name: string;
	depth: number;
	parent: string;
	kind: FileEntry['kind'];
	link: FileEntry['link'];
	expandable: boolean;
	expanded: boolean;
	busy: boolean;
	mark: ReviewMark | null;
	ignored: boolean;
	unreadable: boolean;
	size: number | null;
	index: number;
	count: number;
}

export interface NoticeRow {
	type: 'notice';
	path: string;
	depth: number;
	parent: string;
	text: string;
}

export type TreeRow = EntryRow | NoticeRow;

// The visible rows in order, with the position data tree semantics need.
export function flattenTree(state: FilesState): TreeRow[] {
	const rows: TreeRow[] = [];
	const walk = (directory: string, depth: number) => {
		const node = state.directories[directory];
		if (!node?.listing) {
			if (node?.status === 'error')
				rows.push({
					type: 'notice',
					path: `${directory}\u0000error`,
					depth,
					parent: directory,
					text: node.error ?? 'This folder could not be listed',
				});
			return;
		}
		const {entries, notShown, incomplete} = node.listing;
		entries.forEach((entry, index) => {
			const path = joinPath(directory, entry.name);
			const followable = entry.kind === 'directory' && entry.link !== 'outside';
			const expanded = followable && state.expanded.includes(path);
			rows.push({
				type: 'entry',
				path,
				name: entry.name,
				depth,
				parent: directory,
				kind: entry.kind,
				link: entry.link,
				expandable: followable,
				expanded,
				busy: expanded && state.directories[path]?.status === 'loading',
				mark: entry.mark,
				ignored: entry.ignored,
				unreadable: entry.unreadable,
				size: entry.size,
				index: index + 1,
				count: entries.length,
			});
			if (expanded) walk(path, depth + 1);
		});
		if (notShown > 0)
			rows.push({
				type: 'notice',
				path: `${directory}\u0000more`,
				depth,
				parent: directory,
				text: `${notShown.toLocaleString('en')}${incomplete ? '+' : ''} more not shown`,
			});
		if (node.status === 'error')
			rows.push({
				type: 'notice',
				path: `${directory}\u0000error`,
				depth,
				parent: directory,
				text: node.error ?? 'This folder could not be refreshed',
			});
	};
	walk('', 0);
	return rows;
}

export type TreeAction =
	| {type: 'focus'; path: string}
	| {type: 'toggle'; path: string}
	| {type: 'open'; path: string}
	| {type: 'attach'; path: string};

// WAI-ARIA tree keys: arrows move and expand, Enter opens, Shift+Enter attaches.
export function treeKey(
	rows: readonly TreeRow[],
	focused: string | null,
	key: string,
	shift = false,
): TreeAction | null {
	const entries = rows.filter((row): row is EntryRow => row.type === 'entry');
	if (!entries.length) return null;
	const at = entries.findIndex(row => row.path === focused);
	const current = at >= 0 ? entries[at] : undefined;
	const go = (index: number): TreeAction => ({
		type: 'focus',
		path: entries[Math.max(0, Math.min(entries.length - 1, index))].path,
	});
	switch (key) {
		case 'ArrowDown':
			return go(at < 0 ? 0 : at + 1);
		case 'ArrowUp':
			return go(at < 0 ? 0 : at - 1);
		case 'Home':
			return go(0);
		case 'End':
			return go(entries.length - 1);
		case 'ArrowRight':
			if (!current) return go(0);
			if (current.expandable && !current.expanded)
				return {type: 'toggle', path: current.path};
			if (current.expanded) {
				const child = entries[at + 1];
				return child?.parent === current.path ? go(at + 1) : null;
			}
			return null;
		case 'ArrowLeft':
			if (!current) return null;
			if (current.expanded) return {type: 'toggle', path: current.path};
			return current.parent ? {type: 'focus', path: current.parent} : null;
		case 'Enter':
		case ' ':
			if (!current) return null;
			if (shift && current.kind === 'file')
				return {type: 'attach', path: current.path};
			return current.expandable
				? {type: 'toggle', path: current.path}
				: current.kind === 'file'
					? {type: 'open', path: current.path}
					: null;
		default:
			return null;
	}
}
