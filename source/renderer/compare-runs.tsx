import {GitCompare} from 'lucide-react';
import {useRef, useState} from 'react';
import {comparisonRoots, replyExcerpt} from '@/renderer/comparison';
import {Dropdown} from '@/renderer/dropdown';
import {TaskSection} from '@/renderer/task-section';
import {Button} from '@/renderer/ui';
import type {ProjectInfo, StartSelection} from '@/shared/ipc';

interface Lane {
	project: ProjectInfo;
	provider?: string;
	models: string[];
	model?: string;
}
interface Report {
	root: string;
	label: string;
	projectId: string;
	threadId?: string;
	busy: boolean;
	message: string;
}
async function peers(project: ProjectInfo, projects: ProjectInfo[]) {
	const result = await window.desktop.gitAction({
		projectId: project.id,
		action: 'list',
	});
	if (!result.ok) throw new Error(result.error.message);
	return comparisonRoots(
		projects,
		result.value.worktrees?.map(w => w.path) ?? [],
		project.canonicalRoot,
	);
}
async function lane(project: ProjectInfo): Promise<Lane> {
	const result = await window.desktop.listStartModels({projectId: project.id});
	if (!result.ok) return {project, models: []};
	const {provider, model, models} = result.value;
	return {project, provider, model, models};
}
export function useComparison() {
	const [reports, setReports] = useState<Report[]>([]);
	const running = useRef(false);
	const run = async (lanes: Lane[], text: string, projects: ProjectInfo[]) => {
		if (running.current || !text.trim() || lanes.length !== 2) return;
		running.current = true;
		try {
			const [a, b] = lanes;
			if (
				!(await peers(a.project, projects)).some(
					p =>
						p.id === b.project.id &&
						p.canonicalRoot === b.project.canonicalRoot,
				)
			)
				throw new Error('Refresh worktrees before running.');
			setReports(
				lanes.map(({project, model}) => ({
					root: project.canonicalRoot,
					projectId: project.id,
					label: model ?? 'Project default',
					busy: true,
					message: 'Starting',
				})),
			);
			await Promise.all(
				lanes.map(async ({project, model, provider}) => {
					const projectId = project.id;
					const patch = (change: Partial<Report>) =>
						setReports(rows =>
							rows.map(r =>
								r.projectId === projectId ? {...r, ...change} : r,
							),
						);
					const started = Date.now();
					try {
						const created = await window.desktop.createThread({
							projectId,
							backgroundRoot: project.canonicalRoot,
						});
						if (!created.ok) throw new Error(created.error.message);
						const threadId = created.value.id;
						patch({
							threadId,
							message: 'Running. Open the project to review requests.',
						});
						const start: StartSelection | undefined =
							model && provider
								? {provider, model, requireConfirmation: true}
								: undefined;
						const result = await window.desktop.promptThread({
							projectId,
							threadId,
							text,
							...(start && {start}),
						});
						if (!result.ok) throw new Error(result.error.message);
						const snapshot = await window.desktop.getThreadSnapshot({
							projectId,
							threadId,
						});
						const answer = snapshot.ok
							? replyExcerpt(snapshot.value.events)
							: '';
						patch({
							message:
								[
									result.value.stopReason.replaceAll('_', ' '),
									Math.round((Date.now() - started) / 1000) + 's',
								].join(' · ') +
								'\n' +
								answer,
						});
					} catch (error) {
						patch({
							message: error instanceof Error ? error.message : 'Run failed.',
						});
					} finally {
						patch({busy: false});
					}
				}),
			);
		} finally {
			running.current = false;
		}
	};
	return {reports, run};
}

export function CompareRuns({
	project,
	projects,
	state,
}: {
	project: ProjectInfo;
	projects: ProjectInfo[];
	state: ReturnType<typeof useComparison>;
}) {
	const [others, setOthers] = useState<ProjectInfo[]>([]);
	const [lanes, setLanes] = useState<Lane[]>([]);
	const [prompt, setPrompt] = useState('');
	const [error, setError] = useState('');
	const [loading, setLoading] = useState(false);
	const busy = loading || state.reports.some(row => row.busy);
	const load = async (id?: string) => {
		setLoading(true);
		setError('');
		setLanes([]);
		try {
			const list = await peers(project, projects);
			setOthers(list);
			const target = id ? list.find(p => p.id === id) : list[0];
			if (!target)
				throw new Error('Open and trust another worktree from Review first.');
			setLanes(await Promise.all([lane(project), lane(target)]));
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Could not load worktrees.');
		} finally {
			setLoading(false);
		}
	};
	return (
		<TaskSection title="Compare worktrees" icon={GitCompare}>
			<section>
				<p>
					Send one request to two trusted checkouts in normal mode. Each run can
					edit its own files and use provider credits. Worktrees share Git
					history.
				</p>
				<div className="task-actions">
					<Button type="button" disabled={busy} onClick={() => void load()}>
						Find worktrees
					</Button>
					{lanes.length === 2 && (
						<Dropdown
							aria-label="Second worktree"
							disabled={busy}
							value={lanes[1].project.id}
							onChange={id => void load(id)}
							options={others.map(p => ({value: p.id, label: p.canonicalRoot}))}
						/>
					)}
				</div>
				{lanes.map((l, i) => (
					<div className="task-lane" key={l.project.id}>
						{l.project.canonicalRoot} · {l.provider ?? 'Project default'}
						{l.models.length > 0 && (
							<Dropdown
								aria-label={'Model for ' + l.project.displayName}
								disabled={busy}
								value={l.model ?? ''}
								options={l.models.map(m => ({value: m, label: m}))}
								onChange={model =>
									setLanes(
										lanes.map((item, j) => (i === j ? {...item, model} : item)),
									)
								}
							/>
						)}
					</div>
				))}
				{lanes.length === 2 && (
					<>
						<textarea
							aria-label="Comparison prompt"
							value={prompt}
							onChange={e => setPrompt(e.target.value)}
						/>
						<Button
							type="button"
							className="task-primary"
							disabled={busy || !prompt.trim()}
							onClick={() => {
								setLoading(true);
								setError('');
								void state
									.run(lanes, prompt, projects)
									.catch(() =>
										setError('Check the selected worktrees and try again.'),
									)
									.finally(() => setLoading(false));
							}}
						>
							Run in both worktrees
						</Button>
					</>
				)}
				{error && <p role="alert">{error}</p>}
				{state.reports
					.filter(r =>
						projects.some(
							p =>
								p.id === r.projectId && p.trusted && p.canonicalRoot === r.root,
						),
					)
					.map(r => (
						<article key={r.projectId}>
							<strong>
								{r.root} · {r.label}
							</strong>
							<pre>{r.message}</pre>
							{r.busy && r.threadId && (
								<Button
									type="button"
									onClick={() =>
										void window.desktop.cancelThread({
											projectId: r.projectId,
											threadId: r.threadId as string,
										})
									}
								>
									Stop run
								</Button>
							)}
						</article>
					))}
			</section>
		</TaskSection>
	);
}
