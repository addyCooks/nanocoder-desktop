import {
	CalendarClock,
	Folder,
	Inbox,
	ListChecks,
	NotebookPen,
	Repeat2,
	X,
} from 'lucide-react';
import {type ReactNode, useRef, useState} from 'react';
import {Dropdown} from '@/renderer/dropdown';
import type {LocalTask} from '@/renderer/local-tasks';
import {TaskSection} from '@/renderer/task-section';
import {Button} from '@/renderer/ui';
import type {useLocalTasks} from '@/renderer/use-local-tasks';
import type {ProjectInfo} from '@/shared/ipc';

function localTime(value: number) {
	const date = new Date(value);
	return new Date(value - date.getTimezoneOffset() * 60000)
		.toISOString()
		.slice(0, 16);
}

export function TaskCentre({
	state,
	children,
	contextPanel,
	project,
	projects,
	onProject,
	onThread,
}: {
	children?: ReactNode;
	contextPanel(close: () => void): ReactNode;
	state: ReturnType<typeof useLocalTasks>;
	project: ProjectInfo;
	projects: ProjectInfo[];
	onProject(id: string): void;
	onThread(id: string): void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [text, setText] = useState('');
	const [scheduled, setScheduled] = useState(false);
	const [start, setStart] = useState('');
	const [interval, setIntervalValue] = useState(0);
	const [editing, setEditing] = useState<string | null>(null);
	const [review, setReview] = useState(false);
	const {tasks, setTasks, notes, setNotes, inbox, unread, setUnread} = state;
	const matches = (task: LocalTask) =>
		task.projectId === project.id && task.root === project.canonicalRoot;
	const reset = () => {
		setText('');
		setEditing(null);
		setReview(false);
		setStart('');
		setScheduled(false);
		setIntervalValue(0);
	};
	const edit = (task: LocalTask) => {
		setTasks(list =>
			list.map(t =>
				t.id === task.id
					? {...t, status: 'paused', detail: 'Review to resume.'}
					: t,
			),
		);
		setText(task.text);
		setEditing(task.id);
		setScheduled(task.due > Date.now());
		setStart(task.due > Date.now() ? localTime(task.due) : '');
		setIntervalValue(task.interval);
		setReview(false);
	};
	const due = scheduled ? new Date(start).getTime() : Date.now();
	const valid =
		project.trusted &&
		project.availability === 'available' &&
		text.trim() &&
		Number.isFinite(due) &&
		(editing || tasks.length < 30);
	const approve = () => {
		if (!valid) return;
		const task: LocalTask = {
			id: editing ?? crypto.randomUUID(),
			projectId: project.id,
			root: project.canonicalRoot,
			text: text.trim(),
			due,
			interval,
			status: 'approved',
		};
		setTasks(list =>
			editing
				? list.map(t => (t.id === editing && t.status === 'paused' ? task : t))
				: [task, ...list],
		);
		reset();
		dialog.current?.close();
	};
	const note = notes[project.id];
	const memory = note?.root === project.canonicalRoot ? note.text : '';
	return (
		<>
			<button
				type="button"
				aria-label="Tasks and activity"
				title="Tasks and activity"
				className="tasks-trigger"
				data-unread={unread}
				onClick={() => {
					dialog.current?.showModal();
					setUnread(false);
				}}
			>
				<ListChecks size={16} aria-hidden="true" />
			</button>
			<dialog
				className="tasks-dialog"
				ref={dialog}
				aria-label="Tasks and activity"
				onClose={() => setReview(false)}
			>
				<header>
					<h2>
						<ListChecks size={19} aria-hidden="true" />
						Tasks and activity
					</h2>
					<Button
						className="close-button"
						aria-label="Close tasks"
						onClick={() => dialog.current?.close()}
					>
						<X size={16} />
					</Button>
				</header>
				<div className="task-project">
					<Folder size={14} aria-hidden="true" />
					<strong title={project.canonicalRoot}>{project.displayName}</strong>
					<span>Plans and notes clear on reload or quit.</span>
				</div>
				{review ? (
					<section>
						<h3>Approve this plan?</h3>
						<p>{project.canonicalRoot}</p>
						<pre>{text.trim()}</pre>
						<p>
							{start ? new Date(due).toLocaleString() : 'As soon as available'}{' '}
							·{' '}
							{interval === 0
								? 'Once'
								: interval === 3600000
									? 'Repeat hourly'
									: 'Repeat every 24 hours'}
						</p>
						<p>
							Each run starts a new chat in normal mode using the current
							project model. Runs may cost money and modify this folder.
							Existing tool permissions apply. Missed runs execute once when
							available.
						</p>
						<div className="task-actions">
							<Button type="button" onClick={() => setReview(false)}>
								Back to editing
							</Button>
							<Button
								type="button"
								className="task-primary"
								disabled={!valid}
								onClick={approve}
							>
								Approve and {start || interval ? 'schedule' : 'run'}
							</Button>
						</div>
					</section>
				) : (
					<>
						<section>
							<h3>{editing ? 'Edit plan' : 'New plan'}</h3>
							<textarea
								aria-label="Task plan"
								placeholder="Describe the steps for Nanocoder…"
								rows={3}
								maxLength={8000}
								value={text}
								onChange={e => setText(e.target.value)}
							/>
							<div className="task-schedule">
								<div className="task-choice">
									<CalendarClock size={15} aria-hidden="true" />
									<Dropdown
										aria-label="Start plan"
										value={scheduled ? 'scheduled' : 'now'}
										options={[
											{value: 'now', label: 'After approval'},
											{value: 'scheduled', label: 'Schedule…'},
										]}
										onChange={value => {
											setScheduled(value === 'scheduled');
											if (value === 'now') setStart('');
										}}
									/>
								</div>
								<div className="task-choice">
									<Repeat2 size={15} aria-hidden="true" />
									<Dropdown
										aria-label="Repeat task"
										value={String(interval)}
										options={[
											{value: '0', label: 'Once'},
											{value: '3600000', label: 'Hourly'},
											{value: '86400000', label: 'Every 24 hours'},
										]}
										onChange={value => setIntervalValue(Number(value))}
									/>
								</div>
								<div className="task-actions">
									{editing && <Button onClick={reset}>Cancel edit</Button>}
									<Button
										className="task-primary"
										disabled={!valid}
										onClick={() => setReview(true)}
									>
										Review plan
									</Button>
								</div>
							</div>
							{scheduled && (
								<label className="task-date">
									Start time
									<input
										type="datetime-local"
										aria-label="Start time"
										value={start}
										onChange={e => setStart(e.target.value)}
									/>
								</label>
							)}
							{!project.trusted || project.availability !== 'available' ? (
								<p>Open a trusted folder to run tasks.</p>
							) : !editing && tasks.length >= 30 ? (
								<p>Remove a plan to schedule another.</p>
							) : interval ? (
								<p>Recurring plans stop if a run fails.</p>
							) : null}
						</section>
						<div className="task-sections">
							{project.trusted &&
								project.availability === 'available' &&
								contextPanel(() => dialog.current?.close())}
							<TaskSection title="Project notes" icon={NotebookPen}>
								<textarea
									aria-label="Project notes"
									rows={2}
									placeholder="Conventions and reminders for this folder"
									maxLength={3000}
									value={memory}
									onChange={e => {
										const value = e.target.value;
										setNotes(prev => ({
											...prev,
											[project.id]: {root: project.canonicalRoot, text: value},
										}));
									}}
								/>
								<Button
									type="button"
									disabled={
										!memory.trim() || text.length + memory.length + 2 > 8000
									}
									onClick={() =>
										setText([text, memory].filter(Boolean).join('\n\n'))
									}
								>
									Add notes to plan
								</Button>
							</TaskSection>
							{children}
						</div>
						{tasks.filter(matches).map(task => (
							<section key={task.id}>
								<strong>{task.text.slice(0, 140)}</strong>
								<p>
									{task.status === 'approved'
										? 'Scheduled for ' + new Date(task.due).toLocaleString()
										: task.status}{' '}
									{task.detail}
								</p>
								<div className="task-actions">
									{task.threadId && (
										<Button
											type="button"
											onClick={() => {
												dialog.current?.close();
												if (task.threadId) onThread(task.threadId);
											}}
										>
											View chat
										</Button>
									)}
									{task.status === 'running' ? (
										task.threadId && (
											<Button
												type="button"
												onClick={() => {
													if (task.threadId)
														void window.desktop.cancelThread({
															projectId: project.id,
															threadId: task.threadId,
														});
												}}
											>
												Stop run
											</Button>
										)
									) : (
										<>
											<Button type="button" onClick={() => edit(task)}>
												{task.status === 'approved'
													? 'Pause and edit'
													: 'Edit plan'}
											</Button>
											<Button
												type="button"
												onClick={() => {
													if (editing === task.id) reset();
													setTasks(list => list.filter(t => t.id !== task.id));
												}}
											>
												Remove plan
											</Button>
										</>
									)}
								</div>
							</section>
						))}
						<section>
							<h3>
								<Inbox size={16} aria-hidden="true" />
								Activity inbox
							</h3>
							{!inbox.length && (
								<p>Run updates and approval requests will appear here.</p>
							)}
							{inbox.map((entry, index) => {
								const target = projects.find(p => p.id === entry.projectId);
								if (!target) return null;
								return (
									<Button
										key={entry.time + '-' + index}
										className="task-entry"
										data-state={entry.status}
										type="button"
										onClick={() => {
											dialog.current?.close();
											onProject(target.id);
										}}
									>
										<span className="task-name">{target.displayName}</span>
										<span className="task-state">
											{
												{
													running: 'Running',
													finished: 'Finished',
													failed: 'Failed',
													'needs-approval': 'Approval needed',
													idle: 'Idle',
												}[entry.status]
											}
										</span>
										<time>
											{new Date(entry.time).toLocaleTimeString(undefined, {
												hour: 'numeric',
												minute: '2-digit',
											})}
										</time>
									</Button>
								);
							})}
						</section>
					</>
				)}
			</dialog>
		</>
	);
}
