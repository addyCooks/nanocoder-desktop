import * as React from 'react';
import {Icon} from '@/renderer/icons';
import {Button} from '@/renderer/ui';
import type {ProjectInfo} from '@/shared/ipc';

interface ProjectSwitchProps {
	selected: ProjectInfo | undefined;
	expanded: boolean;
	pending: boolean;
	importReady: boolean;
	shortcut: string;
	ariaShortcut?: string;
	onToggle(): void;
	onNew(): void;
	onFiles(): void;
	onImport(opener: HTMLElement): void;
	onOpen(opener: HTMLElement): void;
}

export function ProjectSwitch(props: ProjectSwitchProps): React.ReactElement {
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
			run: props.onNew,
			disabled: props.pending,
		},
		{
			label: 'Show files',
			icon: 'files',
			run: props.onFiles,
			disabled: !props.selected?.trusted,
		},
		{
			label: 'Import saved sessions…',
			icon: 'import',
			run: () => trigger.current && props.onImport(trigger.current),
			disabled: !props.importReady,
		},
		{
			label: 'Manage projects…',
			icon: 'folder',
			run: () => trigger.current && props.onOpen(trigger.current),
			disabled: false,
		},
	] as const;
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
			<h2>Projects</h2>
			<div
				className="project-navigation-row"
				onContextMenu={event => {
					if (!props.selected) return;
					event.preventDefault();
					show();
				}}
			>
				{props.selected && (
					<button
						className="project-disclosure"
						type="button"
						aria-label={
							props.expanded
								? 'Collapse project threads'
								: 'Expand project threads'
						}
						aria-expanded={props.expanded}
						onClick={props.onToggle}
					>
						<Icon name={props.expanded ? 'collapse' : 'expand'} />
					</button>
				)}
				<button
					type="button"
					className="project-switch"
					aria-label="switch project"
					data-region-focus-target=""
					aria-describedby={props.selected ? id + '-root' : undefined}
					title={props.selected?.canonicalRoot ?? 'Choose a project'}
					aria-haspopup="dialog"
					onClick={event => props.onOpen(event.currentTarget)}
					onKeyDown={event => {
						if (props.selected && event.shiftKey && event.key === 'F10') {
							event.preventDefault();
							show();
						}
					}}
				>
					<Icon name="folder" />
					<span className="project-switch-name">
						{props.selected?.displayName ?? 'Choose a project'}
					</span>
				</button>
				{props.selected && (
					<>
						<span
							id={id + '-root'}
							className="overlay-sr-only project-switch-root"
						>
							{props.selected.canonicalRoot}
						</span>
						<button
							type="button"
							className="project-actions"
							ref={trigger}
							aria-label="Project actions"
							title="Project actions"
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
						<div
							id={id}
							ref={menu}
							popover="auto"
							role="menu"
							aria-label="Project actions"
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
		</section>
	);
}
