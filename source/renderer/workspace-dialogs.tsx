import * as React from 'react';
import {
	CapabilitiesDialogBody,
	CapabilitiesDialogFooter,
	type CapabilitiesDialogProps,
} from '@/renderer/capabilities-dialog';
import {
	DiagnosticsDialogBody,
	DiagnosticsDialogFooter,
	type DiagnosticsDialogProps,
} from '@/renderer/diagnostics-dialog';
import {DialogShell} from '@/renderer/dialog-shell';
import {
	type WorkspaceDialog,
	workspaceDialogLabels,
} from '@/renderer/overlay-model';
import {
	ProjectsDialogBody,
	ProjectsDialogFooter,
	type ProjectsDialogProps,
} from '@/renderer/projects-dialog';
import type {RuntimeDialogProps} from '@/renderer/runtime-dialog';
import {
	SettingsDialog,
	type SettingsDialogProps,
} from '@/renderer/settings-dialog';

import {type ThreadUsage, UsageBody} from '@/renderer/usage-body';

export interface WorkspaceDialogsProps {
	usage: ThreadUsage | null;
	kind: WorkspaceDialog;
	onClose(): void;
	projects: ProjectsDialogProps;
	runtime: RuntimeDialogProps;
	capabilities: CapabilitiesDialogProps;
	diagnostics: DiagnosticsDialogProps | null;
	settings: Omit<SettingsDialogProps, 'onClose'>;
}

// Renders inside the shared overlay dialog, which owns focus return and Escape.
export function WorkspaceDialogs({
	kind,
	usage,
	onClose,
	projects,
	runtime,
	capabilities,
	diagnostics,
	settings,
}: WorkspaceDialogsProps): React.ReactElement | null {
	const closeLabel = 'dismiss dialog';
	switch (kind) {
		case 'usage':
			return (
				<DialogShell
					className="dialog-shell--usage"
					title={workspaceDialogLabels.usage}
					closeLabel={closeLabel}
					onClose={onClose}
				>
					<UsageBody thread={usage} />
				</DialogShell>
			);
		case 'projects':
			return (
				<DialogShell
					className="projects-dialog"
					title={workspaceDialogLabels.projects}
					closeLabel={closeLabel}
					onClose={onClose}
					footer={
						<ProjectsDialogFooter
							pending={projects.pending}
							onAdd={projects.onAdd}
						/>
					}
				>
					<ProjectsDialogBody {...projects} />
				</DialogShell>
			);
		case 'capabilities':
			return (
				<DialogShell
					title={workspaceDialogLabels.capabilities}
					closeLabel={closeLabel}
					onClose={onClose}
					footer={<CapabilitiesDialogFooter onClose={onClose} />}
				>
					<CapabilitiesDialogBody {...capabilities} />
				</DialogShell>
			);
		case 'diagnostics':
			if (!diagnostics) return null;
			return (
				<DialogShell
					title={workspaceDialogLabels.diagnostics}
					closeLabel={closeLabel}
					onClose={onClose}
					footer={
						<DiagnosticsDialogFooter
							busy={diagnostics.busy}
							onExport={diagnostics.onExport}
							onClose={onClose}
						/>
					}
				>
					<DiagnosticsDialogBody
						snapshot={diagnostics.snapshot}
						message={diagnostics.message}
					/>
				</DialogShell>
			);
		case 'runtime':
		case 'settings':
			return (
				<SettingsDialog
					{...settings}
					runtime={runtime}
					initialSection={
						kind === 'runtime' ? 'runtime' : settings.initialSection
					}
					onClose={onClose}
				/>
			);
		default:
			return null;
	}
}
