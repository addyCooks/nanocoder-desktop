import {useEffect, useEffectEvent, useRef, useState} from 'react';
import {claimDue, type LocalTask, settleTask} from '@/renderer/local-tasks';
import type {ActivityState} from '@/renderer/project-activity';
import type {ProjectActivityStatus, ProjectInfo} from '@/shared/ipc';

interface Entry {
	projectId: string;
	time: number;
	status: ProjectActivityStatus;
}
export function useLocalTasks(
	projects: ProjectInfo[],
	activity: ActivityState,
) {
	const [tasks, setTasks] = useState<LocalTask[]>([]);
	const [inbox, setInbox] = useState<Entry[]>([]);
	const [notes, setNotes] = useState<
		Record<string, {root: string; text: string}>
	>({});
	const [unread, setUnread] = useState(false);
	const active = useRef(new Set<string>());
	useEffect(
		() =>
			window.desktop.onProjectEvent(event => {
				if (event.type === 'project') {
					const {id, canonicalRoot} = event.project;
					setTasks(list =>
						list.filter(t => t.projectId !== id || t.root === canonicalRoot),
					);
					setNotes(prev => {
						if (!prev[id] || prev[id].root === canonicalRoot) return prev;
						const {[id]: _old, ...rest} = prev;
						return rest;
					});
				}
				if (event.type === 'project-removed') {
					const removed = event.projectId;
					setTasks(list => list.filter(t => t.projectId !== removed));
					setInbox(list => list.filter(e => e.projectId !== removed));
					setNotes(({[removed]: _removed, ...rest}) => rest);
				}
				if (event.type !== 'project-activity' || event.status === 'idle')
					return;
				const entry = {
					projectId: event.projectId,
					time: Date.now(),
					status: event.status,
				};
				setInbox(list => [entry, ...list].slice(0, 50));
				if (event.status !== 'running') setUnread(true);
			}),
		[],
	);
	const tick = useEffectEvent(() => {
		const now = Date.now();
		setTasks(list => claimDue(list, projects, activity, now));
	});
	const run = useEffectEvent(async (task: LocalTask) => {
		const {id, projectId} = task;
		const update = (apply: (item: LocalTask) => LocalTask) =>
			setTasks(list => list.map(item => (item.id === id ? apply(item) : item)));
		const complete = (success: boolean, detail: string) => {
			const now = Date.now();
			update(item => ({...settleTask(item, success, now), detail}));
			setUnread(true);
		};
		try {
			const created = await window.desktop.createThread({
				projectId,
				backgroundRoot: task.root,
			});
			if (!created.ok) return complete(false, created.error.message);
			const threadId = created.value.id;
			update(item => ({...item, threadId}));
			const result = await window.desktop.promptThread({
				projectId,
				threadId,
				text: task.text,
			});
			if (!result.ok) return complete(false, result.error.message);
			const done = result.value.stopReason === 'end_turn';
			complete(
				done,
				done
					? 'Last run finished.'
					: 'Stopped (' + result.value.stopReason.replaceAll('_', ' ') + ')',
			);
		} catch {
			complete(
				false,
				'Could not reach Nanocoder. Review the project before trying again.',
			);
		} finally {
			active.current.delete(id);
		}
	});
	useEffect(() => {
		if (!tasks.some(t => t.status === 'approved')) return;
		tick();
		const timer = setInterval(tick, 5000);
		return () => clearInterval(timer);
	}, [tasks]);
	useEffect(() => {
		for (const task of tasks) {
			if (task.status !== 'running' || active.current.has(task.id)) continue;
			active.current.add(task.id);
			void run(task);
		}
	}, [tasks]);
	return {tasks, setTasks, notes, setNotes, inbox, unread, setUnread};
}
