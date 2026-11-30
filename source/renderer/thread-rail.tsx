import * as React from 'react';
import {Icon} from '@/renderer/icons';
import {retentionLabel} from '@/renderer/retention-notice';
import {
	compactAge,
	threadAppearance,
	threadGroups,
} from '@/renderer/thread-rail-model';
import type {ThreadInfo} from '@/shared/ipc';
import type {RetentionWarning} from '@/shared/retention';

interface ThreadRailProps {
	projectId: string | null;
	threads: readonly ThreadInfo[];
	activeThreadId: string | null;
	pending: boolean;
	now: Date;
	retention?: {hint: string; byThread: ReadonlyMap<string, RetentionWarning>};
	onOpen(threadId: string): void;
	onOpenArchives(opener: HTMLElement): void;
}

export function ThreadRail(props: ThreadRailProps): React.ReactElement {
	const groups = threadGroups(props.projectId, props.threads, props.now);
	const archived = groups.find(group => group.id === 'archived')?.threads ?? [];
	const active = groups.filter(
		group => group.id !== 'archived' && group.threads.length > 0,
	);
	const row = (thread: ThreadInfo) => {
		const status = threadAppearance(thread);
		const selected = thread.id === props.activeThreadId;
		const risk = props.retention?.byThread.get(thread.id);
		const riskLabel = risk ? retentionLabel(risk) : null;
		const age = (
			<time
				className="thread-age"
				dateTime={thread.lastActivityAt}
				title={new Date(thread.lastActivityAt).toLocaleString()}
			>
				{compactAge(thread.lastActivityAt, props.now)}
			</time>
		);
		return (
			<li
				key={thread.id}
				className="thread-row"
				data-thread-id={thread.id}
				data-selected={selected}
			>
				<button
					type="button"
					className="thread-open"
					aria-label={`${thread.title} · ${status.label}${riskLabel ? `, ${riskLabel}` : ''}`}
					aria-current={selected ? 'true' : undefined}
					title={`${thread.title} · ${status.label}${thread.viewOnlyReason ? `: ${thread.viewOnlyReason}` : ''}${riskLabel ? `\n${riskLabel}. ${props.retention?.hint}` : ''}`}
					disabled={props.pending}
					onClick={() => props.onOpen(thread.id)}
				>
					<span
						aria-hidden="true"
						className={`thread-glyph thread-glyph--${status.tone}`}
					>
						{thread.runState === 'ready' ? (
							<Icon name="thread" size={14} />
						) : (
							status.glyph
						)}
					</span>
					<span className="thread-copy">
						<span className="thread-title">{thread.title}</span>
						{riskLabel && <span className="thread-retention">{riskLabel}</span>}
					</span>
					{age}
				</button>
			</li>
		);
	};
	return (
		<section className="thread-rail" aria-label="project threads">
			{props.projectId && groups.every(group => group.threads.length === 0) && (
				<p className="thread-rail-note">no threads yet</p>
			)}
			{active.map(group => (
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
			{props.projectId && (
				<button
					type="button"
					className="sidebar-link"
					onClick={event => props.onOpenArchives(event.currentTarget)}
				>
					<Icon name="archive" />
					<span className="sidebar-link-label">archived</span>
					<span className="sidebar-link-count">{archived.length}</span>
				</button>
			)}
		</section>
	);
}
