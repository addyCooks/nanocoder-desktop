import {GitBranch, History, Search} from 'lucide-react';
import * as React from 'react';
import {Icon} from '@/renderer/icons';
import {branchDraft, searchMessages} from '@/renderer/thread-history';
import {applyEvents, emptyTranscript} from '@/renderer/transcript';
import {Button} from '@/renderer/ui';
import type {TranscriptStore} from '@/renderer/use-threads';
import type {CheckpointFile, CheckpointResult} from '@/shared/checkpoints';
import type {ThreadInfo} from '@/shared/ipc';

function Checkpoints({thread}: {thread: ThreadInfo}) {
	const [files, setFiles] = React.useState<CheckpointFile[]>([]);
	const [note, setNote] = React.useState('');
	const [busy, setBusy] = React.useState(false);
	const [preview, setPreview] = React.useState<
		(Extract<CheckpointResult, {kind: 'preview'}> & CheckpointFile) | null
	>(null);
	const load = async (file?: CheckpointFile, digest?: string) => {
		const target = {threadId: thread.id, projectId: thread.projectId};
		setBusy(true);
		setNote('');
		if (!digest) setPreview(null);
		try {
			const result = await window.desktop.checkpoint(
				!file
					? {action: 'list', ...target}
					: digest
						? {
								action: 'restore',
								...target,
								path: file.path,
								checkpointId: file.checkpointId,
								digest,
							}
						: {
								action: 'preview',
								...target,
								path: file.path,
								checkpointId: file.checkpointId,
							},
			);
			if (!result.ok) {
				setNote(result.error.message);
				return;
			}
			const value = result.value;
			if (value.kind === 'list') {
				setFiles(value.files);
				setNote(
					!value.files.length
						? 'No earlier file versions available.'
						: value.limited
							? 'Showing the first 200 versions.'
							: '',
				);
			} else if (value.kind === 'preview' && file)
				setPreview({...file, ...value});
			else if (value.kind === 'restore' && value.saved) {
				setPreview(null);
				setNote('File restored. Reload any open editor for this file.');
			}
		} catch {
			setNote('Unable to access checkpoints.');
		} finally {
			setBusy(false);
		}
	};
	return (
		<details
			className="thread-details-agents"
			onToggle={event => {
				if (event.currentTarget.open && !busy) void load();
			}}
		>
			<summary>
				<History size={16} aria-hidden="true" />
				File checkpoints
				<Icon name="expand" size={14} />
			</summary>
			<p className="thread-details-muted">
				Preview and restore one existing text file. Chat history stays
				unchanged.
			</p>
			{busy && <p role="status">Reading checkpoint…</p>}
			{note && <p role="status">{note}</p>}
			{preview ? (
				<div>
					<p>
						{preview.path} · Before step {preview.seq}
					</p>
					<pre tabIndex={0}>{preview.before}</pre>
					<p>On disk</p>
					<pre tabIndex={0}>{preview.current}</pre>
					<div className="checkpoint-actions">
						<Button disabled={busy} onClick={() => setPreview(null)}>
							<Icon name="back" size={14} />
							Back
						</Button>
						<Button
							disabled={busy || preview.current === preview.before}
							onClick={() => void load(preview, preview.digest)}
						>
							Restore this file…
						</Button>
					</div>
				</div>
			) : (
				files.map((file, index) => (
					<button
						className="history-choice"
						key={file.checkpointId + ':' + index}
						type="button"
						disabled={busy}
						onClick={() => void load(file)}
					>
						<span>Step {file.seq}</span> {file.path}
					</button>
				))
			)}
		</details>
	);
}

function HistorySearch({
	projectId,
	onOpen,
}: {
	projectId: string;
	onOpen: (id: string) => void;
}) {
	const [hits, setHits] = React.useState<
		{thread: ThreadInfo; lines: string[]}[]
	>([]);
	const [query, setQuery] = React.useState('');
	const [note, setNote] = React.useState('');
	const epoch = React.useRef(0);
	React.useEffect(
		() => () => {
			epoch.current++;
		},
		[],
	);
	const search = async () => {
		const request = ++epoch.current;
		setNote('Searching…');
		setHits([]);
		try {
			const result = await window.desktop.listThreads({
				projectId,
				archiveState: 'active',
			});
			if (request !== epoch.current) return;
			if (!result.ok) {
				setNote(result.error.message);
				return;
			}
			const found = [];
			let checked = 0;
			for (const thread of result.value.slice(0, 100)) {
				if (request !== epoch.current) return;
				const snapshot = await window.desktop.getThreadSnapshot({
					projectId,
					threadId: thread.id,
				});
				if (
					!snapshot.ok ||
					snapshot.value.historyUnloaded ||
					snapshot.value.replaying
				)
					continue;
				checked++;
				const lines = searchMessages(
					applyEvents(emptyTranscript, snapshot.value.events).items,
					query,
				);
				if (lines.length) found.push({thread, lines});
			}
			if (request === epoch.current) {
				setHits(found);
				setNote(`${found.length} matched · ${checked} loaded threads searched`);
			}
		} catch {
			if (request === epoch.current) setNote('Search unavailable.');
		}
	};
	return (
		<details className="thread-details-agents">
			<summary>
				<Search size={16} aria-hidden="true" />
				Search loaded conversations
				<Icon name="expand" size={14} />
			</summary>
			<p className="thread-details-muted">
				Messages in the latest 100 active project threads opened this session.
			</p>
			<form
				onSubmit={e => {
					e.preventDefault();
					if (query.trim()) void search();
				}}
			>
				<input
					type="search"
					placeholder="Search messages"
					aria-label="Search conversation history"
					maxLength={160}
					value={query}
					onChange={event => {
						epoch.current++;
						setQuery(event.target.value);
						setNote('');
						setHits([]);
					}}
				/>
				<Button type="submit" disabled={!query.trim()}>
					Search
				</Button>
			</form>
			<p role="status">{note}</p>
			{hits.map(({thread, lines}) => (
				<button
					className="history-choice"
					type="button"
					key={thread.id}
					onClick={() => onOpen(thread.id)}
				>
					<strong>{thread.title}</strong>
					<br />
					{lines.join(' … ')}
				</button>
			))}
		</details>
	);
}

export function HistoryTools({
	thread,
	transcripts,
	onBranch,
	onOpen,
}: {
	thread: ThreadInfo;
	transcripts: TranscriptStore;
	onBranch: (text: string) => void;
	onOpen: (id: string) => void;
}) {
	const [items] = React.useState(() => transcripts.getTranscript().items);
	const prompts = items.flatMap((row, index) =>
		row.kind === 'user' ? [{index, text: row.text}] : [],
	);
	return (
		<div className="history-tools">
			{prompts.length > 0 && (
				<details className="thread-details-agents">
					<summary>
						<GitBranch size={16} aria-hidden="true" />
						Branch from a prompt
						<Icon name="expand" size={14} />
					</summary>
					<p className="thread-details-muted">
						Start an editable draft with earlier messages and this prompt. Older
						messages may be omitted to fit. Files and tools are excluded.
					</p>
					{prompts.map(({index, text}, i) => (
						<button
							className="history-choice"
							type="button"
							key={index}
							onClick={() => onBranch(branchDraft(items, index))}
						>
							<span>{i + 1}.</span> {text.slice(0, 120)}
						</button>
					))}
				</details>
			)}
			{thread.nanocoderSessionId && <Checkpoints thread={thread} />}
			<HistorySearch projectId={thread.projectId} onOpen={onOpen} />
		</div>
	);
}
