import * as React from 'react';
import {Button} from '@/renderer/ui';
import type {ThreadInfo} from '@/shared/ipc';

interface ArchivesProps {
	threads: readonly ThreadInfo[];
	now: Date;
	pending: boolean;
	onBack(): void;
	onUnarchive(threadId: string): void;
}

export function archivedAge(lastActivityAt: string, now: Date): string {
	const elapsed = now.getTime() - Date.parse(lastActivityAt);
	if (Number.isNaN(elapsed)) return 'time unknown';
	const days = Math.floor(elapsed / 86400000);
	if (days < 1) return 'today';
	if (days === 1) return '1 day ago';
	if (days < 7) return `${days} days ago`;
	const weeks = Math.floor(days / 7);
	return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`;
}

export function ArchivedThreads({
	threads,
	now,
	pending,
	onUnarchive,
	onBack,
}: ArchivesProps): React.ReactElement {
	const root = React.useRef<HTMLDivElement>(null);
	const back = React.useRef<HTMLButtonElement>(null);
	React.useLayoutEffect(() => {
		back.current?.focus();
	}, []);
	const rows = threads.length;
	// Disabling the clicked button drops focus, so move it to a neighbouring row.
	const focusIndex = React.useRef<number | null>(null);
	React.useLayoutEffect(() => {
		if (pending || focusIndex.current === null) return;
		const index = focusIndex.current;
		focusIndex.current = null;
		if (rows === 0) {
			back.current?.focus();
			return;
		}
		root.current
			?.querySelectorAll('button')
			[Math.min(index, rows - 1)]?.focus();
	}, [pending, rows]);
	return (
		<section
			className="archive-page"
			aria-label="archived threads"
			onKeyDown={event => {
				if (event.key === 'Escape') onBack();
			}}
		>
			<Button ref={back} onClick={onBack}>
				Back to conversation
			</Button>
			<div ref={root}>
				<p>
					Unarchive a thread to return it to the project list. Open it
					separately to resume in Nanocoder.
				</p>
				{rows === 0 ? (
					<p>no archived threads</p>
				) : (
					<ol className="archives-dialog-list" aria-label="archived threads">
						{threads.map((thread, index) => (
							<li key={thread.id} className="archives-dialog-row">
								<span className="archives-dialog-text">
									<span className="archives-dialog-title">{thread.title}</span>
									<span className="archives-dialog-meta">
										{archivedAge(thread.lastActivityAt, now)}
									</span>
								</span>
								<Button
									aria-label={`unarchive ${thread.title}`}
									disabled={pending}
									onClick={() => {
										focusIndex.current = index;
										onUnarchive(thread.id);
									}}
								>
									unarchive
								</Button>
							</li>
						))}
					</ol>
				)}
			</div>
		</section>
	);
}
