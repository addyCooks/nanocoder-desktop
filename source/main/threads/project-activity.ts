import type {
	ProjectActivityStatus,
	ProjectEvent,
	ThreadRunState,
} from '@/shared/ipc';

const UNFINISHED = new Set<ThreadRunState>(['running', 'waiting-approval']);

export interface ProjectActivityChange {
	projectId: string;
	previous: ProjectActivityStatus;
	status: ProjectActivityStatus;
}

interface ProjectState {
	threads: Map<string, ThreadRunState>;
	// Ended-turn attention for background projects, published to the renderer rail.
	backgroundAttention: 'finished' | 'failed' | null;
	// Ended-turn attention for the active project while the window is unfocused
	// (main-only window/OS attention, cleared on focus or project switch).
	unfocusedAttention: 'finished' | 'failed' | null;
	published: ProjectActivityStatus;
	notified: ProjectActivityStatus;
}

// What each project needs from the user, from the thread states main already publishes
// (CHAT-22). Metadata only: no message, command or file name is ever seen here.
export class ProjectActivityTracker {
	private readonly projects = new Map<string, ProjectState>();
	private readonly listeners = new Set<
		(change: ProjectActivityChange) => void
	>();

	constructor(
		private readonly options: {
			active(): string | undefined;
			windowFocused(): boolean;
			publish(projectId: string, status: ProjectActivityStatus): void;
		},
	) {}

	observe(event: ProjectEvent): void {
		if (event.type === 'thread') {
			const state = this.state(event.projectId);
			const previous = state.threads.get(event.thread.id);
			const next = event.thread.runState;
			state.threads.set(event.thread.id, next);
			if (
				previous &&
				UNFINISHED.has(previous) &&
				!UNFINISHED.has(next) &&
				!this.viewing(event.projectId)
			) {
				const ended =
					next === 'ready'
						? 'finished'
						: next === 'failed' || next === 'interrupted'
							? 'failed'
							: null;
				if (ended) {
					if (this.options.active() === event.projectId)
						state.unfocusedAttention = ended;
					else state.backgroundAttention = ended;
				}
			}
			this.refresh(event.projectId);
		} else if (event.type === 'thread-removed') {
			this.projects.get(event.projectId)?.threads.delete(event.threadId);
			this.refresh(event.projectId);
		} else if (event.type === 'project-removed') {
			const state = this.projects.get(event.projectId);
			if (!state) return;
			state.threads.clear();
			state.backgroundAttention = null;
			state.unfocusedAttention = null;
			this.refresh(event.projectId);
			this.projects.delete(event.projectId);
		}
	}

	// The user opened the project, so there is nothing left to notice.
	// Also clear unfocused active-project attention from any previous active project
	// without disturbing background markers or emitting renderer IPC for it.
	activate(projectId: string): void {
		const state = this.projects.get(projectId);
		if (state) {
			state.backgroundAttention = null;
			state.unfocusedAttention = null;
			this.refresh(projectId);
		}
		for (const [id, entry] of this.projects) {
			if (id !== projectId && entry.unfocusedAttention !== null) {
				entry.unfocusedAttention = null;
				this.refresh(id);
			}
		}
	}

	// The window regained focus, so the viewed project's ended-turn attention is cleared.
	focusWindow(): void {
		const projectId = this.options.active();
		if (!projectId) return;
		const state = this.projects.get(projectId);
		if (!state) return;
		state.backgroundAttention = null;
		state.unfocusedAttention = null;
		this.refresh(projectId);
	}

	// The renderer detached, which stopped every running turn, so there is nothing to mark.
	reset(): void {
		for (const [projectId, state] of this.projects) {
			state.threads.clear();
			state.backgroundAttention = null;
			state.unfocusedAttention = null;
			this.refresh(projectId);
		}
		this.projects.clear();
	}

	// Projects with a turn that is running or waiting for the user, active or not.
	unfinished(): string[] {
		return [...this.projects]
			.filter(([, state]) =>
				[...state.threads.values()].some(run => UNFINISHED.has(run)),
			)
			.map(([projectId]) => projectId);
	}

	onChange(listener: (change: ProjectActivityChange) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private viewing(projectId: string): boolean {
		return this.options.active() === projectId && this.options.windowFocused();
	}

	private state(projectId: string): ProjectState {
		let state = this.projects.get(projectId);
		if (!state) {
			state = {
				threads: new Map(),
				backgroundAttention: null,
				unfocusedAttention: null,
				published: 'idle',
				notified: 'idle',
			};
			this.projects.set(projectId, state);
		}
		return state;
	}

	private publishedStatus(state: ProjectState): ProjectActivityStatus {
		const runs = [...state.threads.values()];
		if (runs.includes('waiting-approval')) return 'needs-approval';
		if (runs.includes('running')) return 'running';
		return state.backgroundAttention ?? 'idle';
	}

	private attentionStatus(state: ProjectState): ProjectActivityStatus {
		const runs = [...state.threads.values()];
		if (runs.includes('waiting-approval')) return 'needs-approval';
		if (runs.includes('running')) return 'running';
		return state.backgroundAttention ?? state.unfocusedAttention ?? 'idle';
	}

	private refresh(projectId: string): void {
		const state = this.projects.get(projectId);
		if (!state) return;
		const published = this.publishedStatus(state);
		if (published !== state.published) {
			state.published = published;
			this.options.publish(projectId, published);
		}
		const status = this.attentionStatus(state);
		if (status !== state.notified) {
			const previous = state.notified;
			state.notified = status;
			for (const listener of this.listeners)
				listener({projectId, previous, status});
		}
	}
}
