import {execFileSync} from 'node:child_process';
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'ava';
import {FileService} from '@/main/files/file-service';
import {createGitActions, pullRequestUrl} from '@/main/git/actions';
import {GitService} from '@/main/git/git-service';
import {actionSchema} from '@/shared/git-actions';
import type {ProjectInfo} from '@/shared/ipc';

const projectId = crypto.randomUUID();
test('GIT-15 writes accept only a local action with the matching fields', t => {
	for (const branch of [
		'-d',
		'../evil',
		'a..b',
		'HEAD',
		'A.lock',
		'test/..',
		'a@{0}',
		'/root',
		'a b',
	])
		t.false(
			actionSchema.safeParse({projectId, action: 'worktree', branch}).success,
		);
	for (const action of [
		{action: 'push'},
		{action: 'worktree', branch: 'abc', location: '/tmp'},
		{action: 'commit', message: 'test\nsecond'},
		{action: 'stage', path: '../x'},
		{action: 'stage', path: '.git/config'},
	])
		t.false(actionSchema.safeParse({projectId, ...action}).success);
	t.true(
		actionSchema.safeParse({
			projectId,
			action: 'worktree',
			branch: 'feature/dark',
		}).success,
	);
});

test('GIT-15 pull requests use a canonical GitHub host and safe branch', t => {
	t.is(
		pullRequestUrl('git@github.com:owner/repo.git', 'feature/test'),
		'https://github.com/owner/repo/compare/feature%2Ftest?expand=1',
	);
	t.is(
		pullRequestUrl('https://github.com/owner/repo.git', null),
		'https://github.com/owner/repo/pulls',
	);
	for (const remote of [
		'https://github.com.evil.com/user/repo',
		'https://token@github.com/user/repo',
		'git@github.com:../outside.git',
	])
		t.throws(() => pullRequestUrl(remote, null));
});

test('GIT-15 explicit consent gates isolated worktrees and local writes without hooks', async t => {
	const base = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), 'nd-git-actions-')),
	);
	t.teardown(() => rmSync(base, {recursive: true, force: true}));
	const root = path.join(base, 'repo');
	const git = (...args: string[]) =>
		execFileSync('git', ['-C', root, ...args], {encoding: 'utf8'}).trim();
	execFileSync('git', ['init', '-q', root]);
	git('config', 'user.name', 'Local fixture');
	git('config', 'user.email', 'local@example.org');
	writeFileSync(path.join(root, 'file.txt'), 'original');
	git('add', 'file.txt');
	git('commit', '-qm', 'initial');
	const hook = path.join(root, '.git/hooks/pre-commit');
	writeFileSync(hook, '#!/bin/sh\ntouch hook-ran\nexit 1\n', {mode: 0o755});
	const project = () =>
		({
			id: projectId,
			canonicalRoot: root,
			sessionCwd: root,
			trusted: true,
			availability: 'available',
		}) as ProjectInfo;
	const service = new GitService({project, roots: () => [root]});
	let consent = false;
	let active = true;
	let mutate = false;
	let registered = '';
	let link = '';
	let copied = '';
	let occupied = false;
	const act = createGitActions({
		withLease: async (id, work) => {
			t.is(id, projectId);
			if (occupied) throw new Error('Project busy');
			return work(() => {});
		},
		project: id => (active && id === projectId ? project() : undefined),
		git: service,
		files: new FileService({project}),
		confirm: async () => {
			if (mutate)
				writeFileSync(path.join(root, 'file.txt'), 'edited during consent');
			return consent;
		},
		addWorktree: directory => {
			registered = directory;
		},
		copy: async text => {
			copied = text;
		},
		chooseParent: async () => base,
		external: async url => {
			link = url;
			return true;
		},
	});
	const stage = () => act({projectId, action: 'stage', path: 'file.txt'});
	writeFileSync(path.join(root, 'file.txt'), 'edit');
	await stage();
	t.is(git('diff', '--cached', '--name-only'), '');
	consent = true;
	active = false;
	await t.throwsAsync(stage);
	active = true;
	mutate = true;
	await t.throwsAsync(stage);
	t.is(git('diff', '--cached', '--name-only'), '');
	mutate = false;
	occupied = true;
	await t.throwsAsync(stage, {message: 'Project busy'});
	t.is(git('diff', '--cached', '--name-only'), '');
	occupied = false;
	writeFileSync(path.join(root, 'file.txt'), 'edit');
	await stage();
	t.is(git('diff', '--cached', '--name-only'), 'file.txt');
	await act({projectId, action: 'unstage', path: 'file.txt'});
	t.is(git('diff', '--cached', '--name-only'), '');
	t.is(readFileSync(path.join(root, 'file.txt'), 'utf8'), 'edit');
	await stage();
	await act({projectId, action: 'commit', message: 'saved'});
	t.is(git('log', '-1', '--format=%s'), 'saved');
	t.false(existsSync(path.join(root, 'hook-ran')));
	await act({projectId, action: 'branch', branch: 'feature/test'});
	t.is(git('branch', '--show-current'), 'feature/test');
	await act({projectId, action: 'worktree', branch: 'parallel'});
	const result = await act({projectId, action: 'list'});
	const other = result.worktrees?.find(w => w.branch === 'parallel');
	if (!other) return t.fail();
	t.is(registered, other.path);
	git('remote', 'add', 'origin', 'git@github.com:user/name.git');
	await act({projectId, action: 'checks', number: 7});
	t.is(link, 'https://github.com/user/name/pull/7/checks');
	consent = false;
	await act({projectId, action: 'copyPush'});
	t.is(copied, '');
	consent = true;
	await act({projectId, action: 'copyPush'});
	t.is(copied, 'git push origin HEAD:refs/heads/feature/test');
	t.is(readFileSync(path.join(other.path, 'file.txt'), 'utf8'), 'edit');
});
