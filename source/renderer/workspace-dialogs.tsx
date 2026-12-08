import * as React from 'react';
import type {BrowserController} from '@/renderer/browser-controller';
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
	type SettingsBrowserProps,
	SettingsDialog,
	type SettingsDialogProps,
} from '@/renderer/settings-dialog';
import type {Transcript} from '@/renderer/transcript';
import {UsageBody} from '@/renderer/usage-body';
import {useBrowserView} from '@/renderer/use-browser';
import {type TranscriptStore, useTranscriptView} from '@/renderer/use-threads';

export interface WorkspaceDialogsProps {
	usage: {title: string; transcripts: TranscriptStore} | null;
	kind: WorkspaceDialog;
	onClose(): void;
	projects: ProjectsDialogProps;
	runtime: RuntimeDialogProps;
	capabilities: CapabilitiesDialogProps;
	diagnostics: DiagnosticsDialogProps | null;
	settings: Omit<SettingsDialogProps, 'onClose' | 'browser'> & {
		browser: Omit<
			SettingsBrowserProps,
			'snapshot' | 'profiles' | 'pending' | 'error'
		>;
	};
	browserController: BrowserController | null;
}

// Follows the browser itself, so the app does not re-render for its changes.
function BrowserSettingsDialog({
	browser,
	controller,
	...props
}: Omit<SettingsDialogProps, 'browser'> & {
	browser: WorkspaceDialogsProps['settings']['browser'];
	controller: BrowserController | null;
}): React.ReactElement {
	const {snapshot, profiles, pending, error} = useBrowserView(
		controller,
		browser.projectId,
	);
	return (
		<SettingsDialog
			{...props}
			browser={{...browser, snapshot, profiles, pending, error}}
		/>
	);
}

// Follows the transcript while the dialog is open, so the counts stay current.
function LiveUsage({
	title,
	transcripts,
}: {
	title: string;
	transcripts: TranscriptStore;
}) {
	const transcript = useTranscriptView(transcripts, whole);
	return <UsageBody thread={{title, transcript}} />;
}

const whole = (transcript: Transcript) => transcript;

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
	browserController,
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
					{usage ? <LiveUsage {...usage} /> : <UsageBody thread={null} />}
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
				<BrowserSettingsDialog
					{...settings}
					controller={browserController}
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
