import {type BrowserWindow, clipboard, dialog} from 'electron';
import {createSystemOpener} from '@/main/browser/electron-view';
import type {FilesRuntime} from '@/main/files/runtime';
import {createGitActions, type GitLease} from '@/main/git/actions';
import {IpcFailure} from '@/main/ipc/handle-request';
import {registerHandler} from '@/main/ipc/register';
import {actionSchema, GIT_ACTION_CHANNEL} from '@/shared/git-actions';
import type {ProjectInfo} from '@/shared/ipc';

export function registerGitActions(
	allowedOrigins: readonly string[],
	runtime: FilesRuntime | undefined,
	project: (id: string) => ProjectInfo | undefined,
	host: () => BrowserWindow | undefined,
	changed: (projectId: string) => void,
	addWorktree: (root: string) => void,
	withLease: GitLease,
) {
	const actions =
		runtime &&
		createGitActions({
			withLease,
			project,
			addWorktree,
			copy: async text => clipboard.writeText(text),
			git: runtime.git,
			files: runtime.files,
			external: createSystemOpener(host),
			confirm: async (title, detail) => {
				const window = host();
				if (!window) return false;
				const result = await dialog.showMessageBox(window, {
					type: 'question',
					buttons: ['Cancel', title],
					defaultId: 0,
					cancelId: 0,
					title: 'Git actions',
					message: title + '?',
					detail,
				});
				return result.response === 1;
			},
			chooseParent: async () => {
				const window = host();
				if (!window) return null;
				const result = await dialog.showOpenDialog(window, {
					title: 'Choose a parent folder for the new worktree',
					properties: ['openDirectory'],
				});
				return result.canceled ? null : (result.filePaths[0] ?? null);
			},
		});
	registerHandler(
		GIT_ACTION_CHANNEL,
		actionSchema,
		async request => {
			if (!actions)
				throw new IpcFailure('UNAVAILABLE', 'Git actions are unavailable.');
			const result = await actions(request);
			if (
				!['list', 'pulls', 'compare', 'copyPush', 'checks'].includes(
					request.action,
				)
			)
				changed(request.projectId);
			return result;
		},
		allowedOrigins,
	);
}
