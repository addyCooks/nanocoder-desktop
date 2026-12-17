import * as React from 'react';
import {Icon} from '@/renderer/icons';
import {threadGroups} from '@/renderer/thread-rail-model';
import {Button} from '@/renderer/ui';
import {useProjectIds} from '@/renderer/use-projects';
import type {ProjectInfo, ThreadInfo} from '@/shared/ipc';

interface ProjectSwitchProps {
	tasks?: React.ReactNode;
	selected: ProjectInfo | undefined;
	expanded: boolean;
	pending: boolean;
	importReady: boolean;
	projects?: ProjectInfo[];
	hidden?: string[];
	onHide?(id: string): void;
	children?: React.ReactNode;
	onChoose?(project: ProjectInfo, action?: string): void;

	shortcut: string;
	ariaShortcut?: string;
	onToggle(): void;
	onNew(): void;
	onFiles(): void;
	onImport(opener: HTMLElement): void;
	onArchives(opener: HTMLElement): void;
	onOpen(opener: HTMLElement): void;
}

export function ProjectSwitch(props: ProjectSwitchProps): React.ReactElement {
	const {ids: pins, update} = useProjectIds('pinned-projects');
	const manage = React.useRef<HTMLButtonElement>(null);
	const projects = props.selected
		? [
				props.selected,
				...(props.projects ?? []).filter(p => p.id !== props.selected?.id),
			]
		: [];
	projects.sort(
		(a, b) =>
			Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
			a.createdAt.localeCompare(b.createdAt) ||
			a.id.localeCompare(b.id),
	);
	return (
		<section className="project-navigation" aria-label="projects">
			<Button
				className="thread-new"
				disabled={!props.selected || props.pending}
				title={!props.selected ? 'select a project first' : undefined}
				aria-label="new thread"
				aria-keyshortcuts={props.ariaShortcut}
				keyHint={props.shortcut}
				onClick={props.onNew}
			>
				<Icon name="newThread" /> New thread
			</Button>
			<div className="projects-heading">
				<h2>Projects</h2>
				{props.tasks}
				<button
					type="button"
					aria-label="Manage projects"
					ref={manage}
					onClick={event => props.onOpen(event.currentTarget)}
				>
					<Icon name="more" />
				</button>
			</div>

			{projects.length === 0 && <ProjectRow {...props} active />}
			{projects
				.filter(project => !props.hidden?.includes(project.id))
				.map(project => {
					const active = props.selected?.id === project.id;
					const pinned = pins.includes(project.id);
					return (
						<ProjectRow
							{...props}
							key={project.id}
							active={active}
							selected={project}
							pinned={pinned}
							onPin={() => update(project.id, !pinned)}
							remove={() => {
								update(project.id, false);
								props.onHide?.(project.id);
								manage.current?.focus();
							}}
						/>
					);
				})}
		</section>
	);
}
function ProjectRow(
	props: ProjectSwitchProps & {
		active: boolean;
		pinned?: boolean;
		onPin?(): void;
		remove?(): void;
	},
) {
	const project = props.selected;
	const [preview, setPreview] = React.useState(false);
	const expanded = props.active ? props.expanded : preview;
	const missing = project?.availability === 'missing';
	const choose = (action?: string) => {
		if (project) props.onChoose?.(project, action);
	};
	const create = props.active ? props.onNew : () => choose('new');
	const label = props.active
		? 'Project actions'
		: 'Actions for ' + project?.displayName;
	const trigger = React.useRef<HTMLButtonElement>(null);
	const menu = React.useRef<HTMLDivElement>(null);
	const id = React.useId();
	const [open, setOpen] = React.useState(false);
	const items = () =>
		Array.from(
			menu.current?.querySelectorAll<HTMLButtonElement>(
				'button:not(:disabled)',
			) ?? [],
		);
	const show = (last = false) => {
		menu.current?.showPopover();
		setOpen(true);
		items()
			.at(last ? -1 : 0)
			?.focus();
	};
	const dismiss = () => {
		menu.current?.hidePopover();
		setOpen(false);
		trigger.current?.focus();
	};
	const actions = [
		{
			label: 'New thread',
			icon: 'newThread',
			run: create,
			disabled: props.pending || missing,
		},
		...(props.onPin
			? [
					{
						label: props.pinned ? 'Unpin' : 'Pin',
						icon: props.pinned ? ('unpin' as const) : ('pin' as const),
						run: props.onPin,
						disabled: false,
					},
				]
			: []),
		...(props.active
			? [
					{
						label: 'Browse files',
						icon: 'files' as const,
						run: props.onFiles,
						disabled: !props.selected?.trusted,
					},
					{
						label: 'Import saved sessions…',
						icon: 'import' as const,
						run: () => trigger.current && props.onImport(trigger.current),
						disabled: !props.importReady,
					},
				]
			: [
					{
						label: missing ? 'Locate folder…' : 'Open project',
						icon: 'folderOpen' as const,
						run: () => choose(),
						disabled: props.pending,
					},
				]),
		{
			label: 'Archived threads',
			icon: 'archive',
			disabled: props.pending || missing,
			run: () => {
				if (!props.active) choose('archives');
				else if (trigger.current) props.onArchives(trigger.current);
			},
		},
		{
			label: 'Remove from sidebar',
			icon: 'remove',
			run: () => props.remove?.(),
			disabled: false,
		},
	] as const;
	return (
		<div className="project-group">
			<div
				className="project-navigation-row"
				onContextMenu={event => {
					if (!props.selected) return;
					event.preventDefault();
					show();
				}}
			>
				{project && !props.active && (
					<button
						className="project-disclosure"
						type="button"
						aria-label={
							(expanded ? 'Collapse ' : 'Expand ') +
							project.displayName +
							' chats'
						}
						aria-expanded={expanded}
						onClick={() => setPreview(!preview)}
					>
						<Icon name={expanded ? 'folderOpen' : 'folder'} />
					</button>
				)}
				<button
					type="button"
					className={props.active ? 'project-switch' : 'project-other'}
					aria-label={
						!project
							? undefined
							: props.active
								? (expanded
										? 'Collapse project threads'
										: 'Expand project threads') +
									' for ' +
									project.displayName
								: (missing ? 'Locate ' : 'Switch to ') + project.displayName
					}
					aria-expanded={props.active && project ? expanded : undefined}
					disabled={!props.active && props.pending}
					data-region-focus-target={props.active ? '' : undefined}
					aria-describedby={props.selected ? id + '-root' : undefined}
					aria-haspopup={!project ? 'dialog' : undefined}
					onClick={event =>
						!project
							? props.onOpen(event.currentTarget)
							: props.active
								? props.onToggle()
								: choose()
					}
					onKeyDown={event => {
						if (props.selected && event.shiftKey && event.key === 'F10') {
							event.preventDefault();
							show();
						}
					}}
				>
					{props.active && (
						<span className="project-folder-mark">
							<Icon name={project && expanded ? 'folderOpen' : 'folder'} />
						</span>
					)}
					{props.pinned && <Icon name="pin" size={12} />}
					<span className="project-switch-name">
						{props.selected?.displayName ?? 'Choose a project'}
					</span>
				</button>
				{props.selected && (
					<>
						<span
							id={id + '-root'}
							className={
								props.active
									? 'overlay-sr-only project-switch-root'
									: 'overlay-sr-only'
							}
						>
							{props.selected.canonicalRoot}
						</span>
						<button
							type="button"
							className="project-actions"
							ref={trigger}
							aria-label={label}
							aria-haspopup="menu"
							aria-expanded={open}
							aria-controls={id}
							onClick={() => (open ? dismiss() : show())}
							onKeyDown={event => {
								if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
									return;
								event.preventDefault();
								show(event.key === 'ArrowUp');
							}}
						>
							<Icon name="more" />
						</button>
						<button
							type="button"
							className="project-compose"
							aria-label={'New thread in ' + project?.displayName}
							disabled={missing || props.pending}
							onClick={create}
						>
							<Icon name="newThread" size={15} />
						</button>
						<div
							id={id}
							ref={menu}
							popover="auto"
							role="menu"
							aria-label={label}
							className="project-menu"
							onToggle={event =>
								setOpen(event.currentTarget.matches(':popover-open'))
							}
							onKeyDown={event => {
								const entries = items();
								const index = entries.indexOf(
									document.activeElement as HTMLButtonElement,
								);
								switch (event.key) {
									case 'Tab':
										dismiss();
										return;
									case 'Escape':
										dismiss();
										break;
									case 'End':
										entries.at(-1)?.focus();
										break;
									case 'Home':
										entries[0]?.focus();
										break;
									case 'ArrowUp':
										entries[
											(index - 1 + entries.length) % entries.length
										]?.focus();
										break;
									case 'ArrowDown':
										entries[(index + 1) % entries.length]?.focus();
										break;
									default:
										return;
								}
								event.preventDefault();
								event.stopPropagation();
							}}
						>
							{actions.map(action => (
								<button
									type="button"
									role="menuitem"
									tabIndex={-1}
									key={action.label}
									className={
										action.icon === 'remove' ? 'project-remove' : undefined
									}
									disabled={action.disabled}
									onClick={() => {
										dismiss();
										action.run();
									}}
								>
									<Icon name={action.icon} />
									{action.label}
								</button>
							))}
						</div>
					</>
				)}
			</div>
			{props.active
				? expanded && props.children
				: preview &&
					project && (
						<ProjectPreview
							project={project}
							choose={choose}
							pending={props.pending}
						/>
					)}
		</div>
	);
}
function ProjectPreview({
	project,
	choose,

	pending,
}: {
	project: ProjectInfo;
	choose: (id: string) => void;

	pending: boolean;
}) {
	const [rows, setRows] = React.useState<ThreadInfo[] | null>(null);
	const [all, setAll] = React.useState(false);
	React.useEffect(() => {
		let disposed = false;
		const load = async () => {
			const result = await window.desktop.listThreads({
				projectId: project.id,
				archiveState: 'active',
			});
			if (!disposed) setRows(result.ok ? result.value : []);
		};
		void load();
		const unsubscribe = window.desktop.onProjectEvent(event => {
			if (
				event.projectId === project.id &&
				(event.type === 'thread' || event.type === 'thread-removed')
			)
				void load();
		});
		return () => {
			disposed = true;
			unsubscribe();
		};
	}, [project.id]);
	const chats = threadGroups(project.id, rows ?? [], new Date()).flatMap(
		group => group.threads,
	);
	return (
		<div className="project-preview">
			{!rows && <span>Loading…</span>}
			{chats.slice(0, all ? undefined : 5).map(chat => (
				<button
					key={chat.id}
					type="button"
					disabled={pending}
					aria-label={'Open ' + chat.title + ' in ' + project.displayName}
					onClick={() => choose(chat.id)}
				>
					{chat.title}
				</button>
			))}
			{chats.length > 5 && (
				<button type="button" onClick={() => setAll(!all)}>
					{all ? 'Show less' : 'Show more'}
				</button>
			)}
		</div>
	);
}
