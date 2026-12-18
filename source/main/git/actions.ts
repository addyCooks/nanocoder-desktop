import {randomUUID} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import path from 'node:path';
import type {FileService} from '@/main/files/file-service';
import {authorisedRoot} from '@/main/files/project-access';
import type {GitService} from '@/main/git/git-service';
import {runGit, runOperation} from '@/main/git/run';
import {selectedPatch} from '@/main/git/selected-lines';
import {IpcFailure} from '@/main/ipc/handle-request';
import {canonicalPath, isInside} from '@/main/paths';
import {
	branchSchema,
	type GitAction,
	type GitActionResult,
	type Worktree,
} from '@/shared/git-actions';
import type {ProjectInfo} from '@/shared/ipc';

export function pullRequestUrl(remote: string, branch: string | null) {
	const match =
		/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+)\/([\w-][\w.-]*?)(?:\.git)?\/?$/u.exec(
			remote,
		);
	if (!match)
		throw new IpcFailure(
			'VALIDATION',
			'This project needs a GitHub origin without credentials in its URL.',
		);
	const base = 'https://github.com/' + match[1] + '/' + match[2];
	return branch
		? base + '/compare/' + encodeURIComponent(branch) + '?expand=1'
		: base + '/pulls';
}

function listWorktrees(text: string): Worktree[] {
	const result: Worktree[] = [];
	for (const record of text.split('\0\0')) {
		const [first, ...fields] = record.split('\0');
		if (!first.startsWith('worktree ') || fields.includes('bare')) continue;
		const prefix = 'branch refs/heads/';
		result.push({
			path: path.normalize(first.slice(9)),
			branch:
				fields.find(f => f.startsWith(prefix))?.slice(prefix.length) ?? null,
		});
	}
	return result;
}

export type GitLease = (
	projectId: string,
	work: (assertCurrent: () => void) => Promise<GitActionResult>,
) => Promise<GitActionResult>;
interface Services {
	withLease: GitLease;
	project(id: string): ProjectInfo | undefined;
	git: GitService;
	files: FileService;
	confirm(title: string, detail: string): Promise<boolean>;
	chooseParent(): Promise<string | null>;
	addWorktree(directory: string): void;
	copy(text: string): Promise<void>;
	external(url: string): Promise<boolean>;
}

export function createGitActions(deps: Services) {
	let busy = false;
	return async function act(request: GitAction): Promise<GitActionResult> {
		if (busy)
			throw new IpcFailure('BUSY', 'Finish the current Git action first.');
		busy = true;
		try {
			const {projectId, action} = request;
			const cwd = await authorisedRoot(deps.project(projectId));
			const status = await deps.git.freshStatus(projectId);
			if (!status.available) throw new IpcFailure('UNAVAILABLE', status.reason);
			const run = {
				cwd,
				git: status.git.path,
				timeoutMs: 30000,
				maxBytes: 1048576,
			};
			const root = await runGit(run, ['rev-parse', '--show-toplevel']);
			if (
				root.code !== 0 ||
				(await canonicalPath(root.stdout.toString().trimEnd())) !== cwd
			)
				throw new IpcFailure(
					'DENIED',
					'Open the repository root to use Git actions.',
				);
			if (action === 'list') {
				const worktrees = listWorktrees(
					await runOperation(run, {action: 'list'}),
				);
				return {message: '', worktrees};
			}
			if (action === 'copyPush') {
				if (!status.branch || !branchSchema.safeParse(status.branch).success)
					throw new IpcFailure(
						'VALIDATION',
						'Choose a simple local branch first.',
					);
				const command = 'git push origin HEAD:refs/heads/' + status.branch;
				if (
					!(await deps.confirm(
						'Copy push command',
						cwd +
							'\n' +
							command +
							'\nCheck the origin and branch in your terminal before running the command.',
					))
				)
					return {message: 'Cancelled.'};
				await deps.copy(command);
				return {
					message:
						'Copied. Check the origin and branch before running this in the project terminal.',
				};
			}
			if (action === 'pulls' || action === 'compare' || action === 'checks') {
				if (action === 'compare' && !status.branch)
					throw new IpcFailure(
						'VALIDATION',
						'Check out a branch to compare it.',
					);
				const remote = await runOperation(run, {action: 'origin'});
				const url = pullRequestUrl(
					remote.trimEnd(),
					action === 'compare' ? status.branch : null,
				);
				return {
					message: (await deps.external(
						request.action === 'checks'
							? url.slice(0, -6) + '/pull/' + request.number + '/checks'
							: url,
					))
						? 'Opened GitHub.'
						: 'Cancelled.',
				};
			}
			if (status.notShown || status.entries.some(e => e.conflicted))
				throw new IpcFailure(
					'DENIED',
					'Resolve conflicts and make sure the change list is complete first.',
				);
			const cancel = {message: 'Cancelled.'};
			let title: string;
			let detail: string;
			let destination: string | undefined;
			let snapshot: string | undefined;
			const checkFile = async (file: string) => {
				await deps.files.checkPath(projectId, file);
				try {
					const info = await lstat(path.join(cwd, file));
					if (!info.isFile())
						throw new IpcFailure('DENIED', 'Select an individual file.');
					return [
						info.dev,
						info.ino,
						info.size,
						info.mtimeMs,
						info.ctimeMs,
					].join('/');
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
				}
			};
			const index = async () => {
				const diff = await runGit(run, [
					'diff',
					'--cached',
					'--raw',
					'--no-abbrev',
					'-z',
					'--no-ext-diff',
					'--no-textconv',
				]);
				if (diff.code !== 0)
					throw new IpcFailure(
						'UNAVAILABLE',
						'Could not verify the staged changes.',
					);
				return diff.stdout;
			};
			const staged = await index();
			if ('path' in request) {
				const stage = action === 'stage' || action === 'stageSelection';
				const entry = status.entries.find(e => e.path === request.path);
				if (
					!entry ||
					entry.oldPath ||
					(stage
						? !entry.untracked && entry.unstaged === 'none'
						: entry.staged === 'none' || !status.head)
				)
					throw new IpcFailure(
						'VALIDATION',
						'Choose a changed file without a rename.',
					);
				snapshot = await checkFile(request.path);
				const verb = stage ? 'Stage' : 'Unstage';
				if ('selectionId' in request) {
					title = verb + ' selected lines';
					detail = (await selectedPatch(deps.git, status, request)).detail;
				} else {
					title = verb + ' entire file';
					detail = request.path;
				}
			} else if ('message' in request) {
				if (!staged.length)
					throw new IpcFailure('VALIDATION', 'Stage a file first.');
				const names = status.entries
					.filter(e => e.staged !== 'none')
					.map(e => e.path);
				title = 'Commit staged changes';
				detail =
					request.message +
					'\n\n' +
					names.length +
					' staged files\n' +
					names.slice(0, 12).join('\n') +
					'\n\nThis local commit is unsigned. Project hooks are disabled.';
			} else if ('branch' in request) {
				if (!status.head)
					throw new IpcFailure('VALIDATION', 'Create a commit first.');
				if (action !== 'worktree' && status.entries.length)
					throw new IpcFailure(
						'DENIED',
						'Commit or stash your changes before switching branches.',
					);
				title =
					action === 'worktree'
						? 'Create worktree'
						: action === 'switch'
							? 'Switch branch'
							: 'Create and switch branch';
				detail = request.branch;
				if (action === 'worktree') {
					const parent = await deps.chooseParent();
					if (!parent) return cancel;
					const target = await canonicalPath(parent);
					if (isInside(target, [cwd]))
						throw new IpcFailure(
							'DENIED',
							'Choose a folder outside the current project.',
						);
					destination = path.join(
						target,
						'nanocoder-' + randomUUID().slice(0, 12),
					);
					detail +=
						'\n' +
						destination +
						'\nOnly committed files will be included. The folder will be added to the sidebar as an untrusted project.';
				}
			} else throw new IpcFailure('VALIDATION', 'Unknown operation');
			if (
				!(await deps.confirm(
					title,
					[cwd, status.branch ?? 'Detached HEAD', detail].join('\n'),
				))
			)
				return cancel;
			return await deps.withLease(projectId, async assertCurrent => {
				const latest = await deps.git.freshStatus(projectId);
				if (
					(await authorisedRoot(deps.project(projectId))) !== cwd ||
					!latest.available ||
					latest.head !== status.head ||
					latest.branch !== status.branch ||
					JSON.stringify(latest.entries) !== JSON.stringify(status.entries) ||
					!staged.equals(await index())
				)
					throw new IpcFailure(
						'DENIED',
						'The repository changed. Refresh and try again.',
					);
				if ('path' in request) {
					if (snapshot !== (await checkFile(request.path)))
						throw new IpcFailure(
							'DENIED',
							'The file changed. Refresh and try again.',
						);
					if (action === 'stage' || 'selectionId' in request) {
						const filter = (
							await runOperation(run, {action: 'filter', path: request.path})
						).split('\0')[2];
						if (filter !== 'unspecified' && filter !== 'unset')
							throw new IpcFailure(
								'DENIED',
								'Use the terminal for files with Git filters.',
							);
					}
					if ('selectionId' in request) {
						const {patch} = await selectedPatch(deps.git, latest, request);
						assertCurrent();
						await runOperation(
							{...run, input: patch},
							{action: request.action},
						);
					} else {
						assertCurrent();
						await runOperation(run, {
							action: request.action,
							path: request.path,
						});
					}
				} else if ('message' in request) {
					assertCurrent();
					await runOperation(run, {action: 'commit', message: request.message});
				} else if ('branch' in request) {
					if (request.action === 'worktree' && destination) {
						if (
							(await canonicalPath(path.dirname(destination))) !==
							path.dirname(destination)
						)
							throw new IpcFailure('DENIED', 'The destination changed.');
						assertCurrent();
						await runOperation(run, {
							action: 'worktree',
							branch: request.branch,
							destination,
						});
					} else if (request.action !== 'worktree') {
						assertCurrent();
						await runOperation(run, {
							action: request.action,
							branch: request.branch,
						});
					}
				}
				if (destination) {
					if ((await canonicalPath(destination)) !== destination)
						throw new IpcFailure('DENIED', 'The worktree path changed.');
					deps.addWorktree(destination);
				}
				deps.git.invalidate(projectId);
				return {
					message: destination
						? 'Worktree added. Select the new project in the sidebar. ' +
							destination
						: 'Done.',
				};
			});
		} finally {
			busy = false;
		}
	};
}
