import {Bot, GitBranch} from 'lucide-react';
import * as React from 'react';
import {HistoryTools} from '@/renderer/history-tools';
import {Icon} from '@/renderer/icons';
import {shortRoot} from '@/renderer/recency';
import type {Transcript} from '@/renderer/transcript';
import {transcriptRowKeys} from '@/renderer/transcript-find';
import {Button, Loading} from '@/renderer/ui';
import {type TranscriptStore, useTranscriptView} from '@/renderer/use-threads';
import type {ProjectInfo, ThreadInfo} from '@/shared/ipc';
import type {ReviewStatus} from '@/shared/review';
import {subagentLabel} from '@/shared/subagents';

export function previousAgentRuns(transcript: Transcript) {
	const keys = transcriptRowKeys(transcript.items);
	const runs: {key: string; label: string}[] = [];
	for (let index = transcript.items.length - 1; index >= 0; index--) {
		const item = transcript.items[index];
		if (item.kind === 'tool' && item.delegation) {
			if (
				item.delegation.history ||
				item.turnOutcome ||
				['completed', 'failed', 'cancelled'].includes(item.status)
			) {
				runs.push({
					key: keys[index],
					label:
						subagentLabel(item.delegation.task) ??
						subagentLabel(item.delegation.role, 160) ??
						subagentLabel(item.title) ??
						'Subagent',
				});
			}
		} else if (item.kind === 'subagent' && item.state === 'idle') {
			runs.push({
				key: keys[index],
				label:
					subagentLabel(item.description) ??
					subagentLabel(item.title) ??
					'Subagent',
			});
		}
	}
	return runs;
}

function GitDetails({
	projectId,
	onOpenReview,
}: {
	projectId: string;
	onOpenReview(): void;
}) {
	const countId = React.useId();
	const [review, setReview] = React.useState<ReviewStatus | null>(null);
	React.useEffect(() => {
		let current = true;
		void window.desktop.review.status({projectId, refresh: true}).then(
			result => {
				if (current)
					setReview(
						result.ok
							? result.value
							: {available: false, reason: result.error.message},
					);
			},
			() => {
				if (current) setReview({available: false, reason: 'Git unavailable'});
			},
		);
		return () => {
			current = false;
		};
	}, [projectId]);
	if (!review)
		return (
			<Loading className="thread-details-muted">reading Git status…</Loading>
		);
	if (!review.available) {
		return (
			<p role="status" className="thread-details-muted">
				{review.reason}
			</p>
		);
	}
	const count = review.entries.length + review.notShown;
	return (
		<>
			<p className="thread-details-row thread-details-muted">
				<GitBranch size={15} aria-hidden="true" />
				<span>
					<span className="overlay-sr-only">Git branch: </span>
					{review.branch ??
						(review.head
							? `Detached HEAD · ${review.head.slice(0, 8)}`
							: 'Unavailable')}
				</span>
			</p>
			<button
				className="thread-details-changes"
				type="button"
				aria-label="Open review of changes"
				aria-describedby={countId}
				onClick={onOpenReview}
			>
				<Icon name="review" />
				<span>Changes</span>
				<span className="thread-details-count" id={countId}>
					{count} {count === 1 ? 'file' : 'files'}
				</span>
				<Icon name="expand" size={14} />
			</button>
		</>
	);
}

const noAgentRuns = (): {key: string; label: string}[] => [];

export function ThreadDetails({
	project,
	thread,
	transcripts,
	onBranch,
	onHistoryOpen,
	onOpenReview,
}: {
	project: ProjectInfo;
	thread: ThreadInfo;
	transcripts: TranscriptStore;
	onBranch?: (text: string) => void;
	onHistoryOpen?: (id: string) => void;
	onOpenReview(): void;
}) {
	const dialog = React.useRef<HTMLDialogElement>(null);
	const id = React.useId();
	const [open, setOpen] = React.useState(false);
	const [openRevision, setOpenRevision] = React.useState(0);
	// Closed, it follows nothing, so a streamed reply does not re-render it.
	const agents = useTranscriptView(
		transcripts,
		open ? previousAgentRuns : noAgentRuns,
	);
	if (project.id !== thread.projectId) return null;
	return (
		<>
			<Button
				className="workspace-tool-button thread-details-trigger"
				title="Thread details"
				aria-label="Thread details"
				aria-haspopup="dialog"
				aria-controls={id}
				aria-expanded={open}
				onClick={() => {
					dialog.current?.showModal();
					setOpenRevision(revision => revision + 1);
					setOpen(true);
				}}
			>
				<Icon name="info" />
			</Button>
			<dialog
				id={id}
				ref={dialog}
				className="thread-details-dialog"
				aria-label="Thread details"
				closedby="any"
				onClose={event => {
					// The native close event is queued and can arrive after a reopen.
					if (!event.currentTarget.open) setOpen(false);
				}}
			>
				<div data-stream-announcement-host="modal" />
				<header>
					<Icon name="folder" />
					<h3>{project.displayName}</h3>
					<button
						type="button"
						className="dialog-close"
						aria-label="Close thread details"
						onClick={() => dialog.current?.close()}
					>
						<Icon name="close" size={14} />
					</button>
				</header>
				{open && (
					<>
						<p
							className="thread-details-root thread-details-muted"
							title={project.canonicalRoot}
						>
							<bdi>{shortRoot(project.canonicalRoot)}</bdi>
						</p>
						<p className="thread-details-row">
							<Icon name="thread" />
							<span>
								<span className="overlay-sr-only">Current thread: </span>
								{thread.title}
							</span>
						</p>
						{project.trusted && project.availability === 'available' ? (
							<GitDetails
								key={openRevision}
								projectId={project.id}
								onOpenReview={() => {
									dialog.current?.close();
									onOpenReview();
								}}
							/>
						) : (
							<p className="thread-details-muted">
								{project.trusted
									? 'Project unavailable'
									: 'Project not trusted'}
							</p>
						)}
						<details className="thread-details-agents">
							<summary>
								<Bot size={16} aria-hidden="true" />
								Previous agents
								<span className="thread-details-count">{agents.length}</span>
								<Icon name="expand" size={14} />
							</summary>
							{agents.length > 0 ? (
								<ul>
									{agents.map(run => (
										<li key={run.key}>{run.label}</li>
									))}
								</ul>
							) : (
								<p className="thread-details-muted">
									None reported in this thread
								</p>
							)}
						</details>
						{onBranch &&
							onHistoryOpen &&
							project.trusted &&
							project.availability === 'available' && (
								<HistoryTools
									thread={thread}
									transcripts={transcripts}
									onBranch={text => {
										dialog.current?.close();
										onBranch(text);
									}}
									onOpen={id => {
										dialog.current?.close();
										onHistoryOpen(id);
									}}
								/>
							)}
					</>
				)}
			</dialog>
		</>
	);
}
