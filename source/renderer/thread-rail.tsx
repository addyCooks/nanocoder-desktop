import {ChevronRight} from 'lucide-react';
import * as React from 'react';
import {retentionLabel} from '@/renderer/retention-notice';
import {
	compactAge,
	threadAppearance,
	threadGroups,
} from '@/renderer/thread-rail-model';
import type {ThreadInfo} from '@/shared/ipc';
import type {RetentionWarning} from '@/shared/retention';

interface ThreadRailProps {
	parents?: ReadonlyMap<string, string>;
	projectId: string | null;
	threads: readonly ThreadInfo[];
	activeThreadId: string | null;
	pending: boolean;
	now: Date;

	retention?: {hint: string; byThread: ReadonlyMap<string, RetentionWarning>};
	onActions?(threadId: string, opener: HTMLElement): void;
	onOpen(threadId: string): void;
}

export function ThreadRail(props: ThreadRailProps): React.ReactElement {
	const groups = threadGroups(props.projectId, props.threads, props.now);
	const active = groups.filter(
		group => group.id !== 'archived' && group.threads.length > 0,
	);
	const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
	const visible = active.flatMap(group => group.threads);
	const ids = new Set(visible.map(thread => thread.id));
	const children = new Map<string, ThreadInfo[]>();
	const nested = new Set<string>();
	for (const thread of visible) {
		const parent = props.parents?.get(thread.id);
		if (!parent || !ids.has(parent) || props.parents?.has(parent)) continue;
		const list = children.get(parent) ?? [];
		list.push(thread);
		children.set(parent, list);
		nested.add(thread.id);
	}
	const row = (thread: ThreadInfo): React.ReactElement => {
		const sessions = children.get(thread.id);
		const open = expanded.has(thread.id);

		const status = threadAppearance(thread);
		const selected = thread.id === props.activeThreadId;
		const risk = props.retention?.byThread.get(thread.id);
		const riskLabel = risk ? retentionLabel(risk) : null;
		const age = (
			<time className="thread-age" dateTime={thread.lastActivityAt}>
				{compactAge(thread.lastActivityAt, props.now)}
			</time>
		);
		return (
			<li
				key={thread.id}
				className="thread-row"
				data-parent={!!sessions}
				data-thread-id={thread.id}
				data-selected={selected}
			>
				{sessions && (
					<button
						type="button"
						className="thread-branches-toggle"
						aria-label={`Side chats for ${thread.title} (${sessions.length})`}
						aria-expanded={open}
						onClick={() =>
							setExpanded(previous => {
								const next = new Set(previous);
								if (open) next.delete(thread.id);
								else next.add(thread.id);
								return next;
							})
						}
					>
						<ChevronRight size={14} />
					</button>
				)}
				<button
					type="button"
					className="thread-open"
					aria-label={`${thread.title} · ${status.label}${riskLabel ? `, ${riskLabel}` : ''}`}
					aria-current={selected ? 'true' : undefined}
					title={
						riskLabel ? `${riskLabel}. ${props.retention?.hint}` : undefined
					}
					disabled={props.pending}
					onContextMenu={event => {
						if (!props.onActions) return;
						event.preventDefault();
						props.onActions(thread.id, event.currentTarget);
					}}
					onClick={() => props.onOpen(thread.id)}
				>
					{thread.runState !== 'ready' && thread.runState !== 'new' && (
						<span
							aria-hidden="true"
							className={`thread-glyph thread-glyph--${status.tone}`}
						>
							{status.glyph}
						</span>
					)}
					<span className="thread-copy">
						<span className="thread-title">{thread.title}</span>
						{riskLabel && <span className="thread-retention">{riskLabel}</span>}
					</span>
					{age}
				</button>
				{sessions && open && (
					<ol className="thread-list thread-branches">{sessions.map(row)}</ol>
				)}
			</li>
		);
	};
	return (
		<section className="thread-rail" aria-label="project threads">
			{active
				.map(group => ({
					...group,
					threads: group.threads.filter(thread => !nested.has(thread.id)),
				}))
				.filter(group => group.threads.length)
				.map(group => (
					<section
						key={group.id}
						className="thread-group"
						aria-label={`${group.id} threads`}
					>
						<h3 className="thread-group-heading">
							<span>{group.id}</span>
							<span className="thread-group-count">{group.threads.length}</span>
						</h3>
						<ol className="thread-list">{group.threads.map(row)}</ol>
					</section>
				))}
		</section>
	);
}
