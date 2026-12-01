import * as React from 'react';
import type {AcpBadge} from '@/renderer/supervisor-state';
import {Button} from '@/renderer/ui';
import type {
	AppInfo,
	CapabilityGates,
	IpcResult,
	NanocoderRuntime,
	SupervisorState,
} from '@/shared/ipc';

export interface RuntimeDialogProps {
	desktopBuild?: Pick<AppInfo, 'isPackaged' | 'version'>;
	acp?: AcpBadge | null;
	runtime: IpcResult<NanocoderRuntime> | null;
	processState: SupervisorState | null;
	projectRoot: string | null;
	gates: CapabilityGates | null;
	diagnosticsBusy: boolean;
	diagnosticsMessage: string;
	onCheckAgain(): void;
	onCapabilities(): void;
	onDiagnostics(): void;
}

function processLabel(
	state: SupervisorState | null,
	acp: AcpBadge | null | undefined,
): string {
	if (acp?.status === 'acp-exited')
		return `× ACP exited${acp.exitCode === undefined ? '' : ` (${acp.exitCode})`}`;
	if (acp?.status === 'acp-ready') return '✓ ACP connected';
	return `○ ${state?.status ?? 'not started'}`;
}

const SOURCE_LABELS: Record<NanocoderRuntime['source'], string> = {
	override: 'set by NANOCODER_DESKTOP_CLI',
	bundled: 'shipped with this app',
	path: 'found on this machine',
};

function sourceLabel(runtime: NanocoderRuntime): string {
	return SOURCE_LABELS[runtime.source];
}

function desktopBuildLabel(
	build: Pick<AppInfo, 'isPackaged' | 'version'>,
): string {
	if (!build.isPackaged) return 'development build';
	return build.version === '0.0.0' ? 'packaged build' : build.version;
}

export function RuntimeDialogBody({
	desktopBuild,
	acp,
	runtime,
	processState,
	projectRoot,
	gates,
	diagnosticsMessage,
	onCheckAgain,
}: RuntimeDialogProps): React.ReactElement {
	const reason = gates?.versionPolicy.reason;
	return (
		<>
			{reason && <p role="status">{reason}</p>}
			<dl className="runtime-rows">
				{desktopBuild && (
					<div>
						<dt>desktop</dt>
						<dd>{desktopBuildLabel(desktopBuild)}</dd>
					</div>
				)}
				<div>
					<dt>process</dt>
					<dd>{processLabel(processState, acp)}</dd>
				</div>
				{runtime?.ok && (
					<>
						<div>
							<dt>Nanocoder</dt>
							<dd>
								{runtime.value.version} · {sourceLabel(runtime.value)}
							</dd>
						</div>
						<div>
							<dt>Node.js</dt>
							<dd>{runtime.value.nodeVersion}</dd>
						</div>
						<div>
							<dt>project root</dt>
							<dd>{projectRoot ?? 'no project selected'}</dd>
						</div>
						<div>
							<dt>CLI path</dt>
							<dd>{runtime.value.cliPath}</dd>
						</div>
						<div>
							<dt>runtime path</dt>
							<dd>{runtime.value.nodePath}</dd>
						</div>
					</>
				)}
			</dl>
			{runtime && !runtime.ok && (
				<>
					<p role="alert">{runtime.error.message}</p>
					<div>
						<Button onClick={onCheckAgain}>check again</Button>
					</div>
				</>
			)}
			{diagnosticsMessage && <p role="status">{diagnosticsMessage}</p>}
		</>
	);
}

export function RuntimeDialogFooter({
	diagnosticsBusy,
	onCapabilities,
	onDiagnostics,
	onClose,
}: Pick<
	RuntimeDialogProps,
	'diagnosticsBusy' | 'onCapabilities' | 'onDiagnostics'
> & {onClose(): void}): React.ReactElement {
	return (
		<>
			<Button
				className="dialog-foot-start"
				onClick={onDiagnostics}
				disabled={diagnosticsBusy}
			>
				review diagnostics
			</Button>
			<Button onClick={onCapabilities}>capabilities</Button>
			<Button onClick={onClose}>close</Button>
		</>
	);
}
