import type {BrowserApi} from '@/shared/browser';
import type {ComposerApi} from '@/shared/composer';
import type {FilesApi} from '@/shared/files';
import type {GitActionApi} from '@/shared/git-actions';
import type {
	AppInfo,
	ConnectResult,
	IpcResult,
	NanocoderRuntime,
	ProjectEvent,
	WorkspaceMethod,
	WorkspaceRequests,
	WorkspaceValues,
} from '@/shared/ipc';
import type {ReviewApi} from '@/shared/review';
import type {TerminalApi} from '@/shared/terminal';

export type WorkspaceApi = {
	[K in WorkspaceMethod]: (
		request: WorkspaceRequests[K],
	) => Promise<IpcResult<WorkspaceValues[K]>>;
};

import type {CheckpointApi} from '@/shared/checkpoints';
export interface DesktopApi extends WorkspaceApi {
	gitAction: GitActionApi;
	checkpoint: CheckpointApi;
	composer: ComposerApi;
	files: FilesApi;
	review: ReviewApi;
	terminal: TerminalApi;
	browser: BrowserApi;
	onDictationPartial?(
		listener: (value: {id: string; text: string}) => void,
	): () => void;
	dictation?(request: {
		id: string;
		action: 'start' | 'finish' | 'cancel';
	}): Promise<IpcResult<string | null>>;
	getAppInfo(): Promise<IpcResult<AppInfo>>;
	writeClipboard(request: {text: string}): Promise<IpcResult<null>>;
	getNanocoderRuntime(): Promise<IpcResult<NanocoderRuntime>>;
	getZoom(): Promise<IpcResult<number>>;
	resetZoom(): Promise<IpcResult<number>>;
	connectNanocoder(): Promise<IpcResult<ConnectResult>>;
	// Returns a function that stops listening.
	onProjectEvent(listener: (event: ProjectEvent) => void): () => void;
}
