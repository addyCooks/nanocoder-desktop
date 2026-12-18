import type {NanocoderSupervisor} from '@/main/nanocoder/supervisor-contracts';
import type {DesktopStore} from '@/main/store/contracts';
import type {
	SupervisorState,
	WorkspaceRequests,
	WorkspaceValues,
} from '@/shared/ipc';

type ServiceMethods<K extends keyof WorkspaceRequests> = {
	[M in K]: (
		request: WorkspaceRequests[M],
	) => WorkspaceValues[M] | Promise<WorkspaceValues[M]>;
};

// Picker, trust and deletion confirmations stay in main, never in request payloads.
export type ProjectService = ServiceMethods<
	| 'addProject'
	| 'openProject'
	| 'locateProject'
	| 'removeProject'
	| 'setProjectDefaultMode'
>;

export type ThreadService = ServiceMethods<
	| 'listThreads'
	| 'getRetentionWarnings'
	| 'createThread'
	| 'openThread'
	| 'getThreadSnapshot'
	| 'renameThread'
	| 'archiveThread'
	| 'removeThread'
	| 'undoThreadChange'
	| 'deleteThreadHistory'
	| 'promptThread'
	| 'cancelThread'
	| 'setThreadMode'
	| 'answerThreadPermission'
	| 'discoverSessions'
	| 'importSession'
>;

// Main reviews the exact captured snapshot and asks for a destination.
export type DiagnosticsService = ServiceMethods<'exportDiagnostics'>;

export type ProjectControlService = ServiceMethods<
	| 'getProjectControls'
	| 'setProjectConfigOption'
	| 'listStartModels'
	| 'providerSetup'
	| 'addProvider'
>;

export interface WorkspaceServices {
	store?: DesktopStore;
	projects?: ProjectService;
	supervisor?: NanocoderSupervisor;
	threads?: ThreadService;
	diagnostics?: DiagnosticsService;
	controls?: ProjectControlService;
	stopProject?: (projectId: string) => Promise<SupervisorState>;
	restartProject?: (projectId: string) => Promise<SupervisorState>;
	// Hidden test runs: no operating system notifications.
	quiet?: boolean;
}
