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
import test, {type ExecutionContext} from 'ava';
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

function fixture(t: ExecutionContext, initial = 'original') {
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
	git('config', 'core.autocrlf', 'false');
	writeFileSync(path.join(root, 'file.txt'), initial);
	git('add', 'file.txt');
	git('commit', '-qm', 'initial');
	const project = () =>
		({
			id: projectId,
			canonicalRoot: root,
			sessionCwd: root,
			trusted: true,
			availability: 'available',
		}) as ProjectInfo;
	const service = new GitService({project, roots: () => [root]});
	return {base, root, git, project, service};
}

function selectionFixture(t: ExecutionContext, initial = 'original\n') {
	const {root, git, project, service} = fixture(t, initial);
	const file = path.join(root, 'file.txt');
	const confirmations: string[] = [];
	let consent = () => true;
	const act = createGitActions({
		project,
		git: service,
		files: new FileService({project}),
		withLease: async (_, work) => work(() => {}),
		confirm: async (_, detail) => {
			confirmations.push(detail);
			return consent();
		},
		addWorktree: () => {},
		copy: async () => {},
		chooseParent: async () => null,
		external: async () => false,
	});
	const select = async (from: string, to = from, staged = false) => {
		const diff = await service.diff(projectId, 'file.txt', staged);
		if (diff.kind !== 'text' || !diff.selectionId)
			throw new Error('Expected an actionable Git diff');
		const lines = diff.diff.split('\n');
		return {
			projectId,
			action: staged
				? ('unstageSelection' as const)
				: ('stageSelection' as const),
			path: 'file.txt',
			selectionId: diff.selectionId,
			first: lines.indexOf(from),
			last: lines.indexOf(to),
		};
	};
	return {
		act,
		file,
		git,
		service,
		confirmations,
		select,
		onConfirm: (fn: () => boolean) => {
			consent = fn;
		},
	};
}

test('GIT-16 stage and unstage one adjacent addition without touching the working file', async t => {
	const {act, file, git, select, confirmations} = selectionFixture(t);
	const edits = 'original\nuser edit\nagent edit\n';
	writeFileSync(file, edits);
	for (const staged of [false, true]) {
		const request = await select('+agent edit', undefined, staged);
		t.true(actionSchema.safeParse(request).success);
		await act(request);
		t.is(
			git('show', ':file.txt'),
			staged ? 'original' : 'original\nagent edit',
		);
		t.is(readFileSync(file, 'utf8'), edits);
	}
	t.is(git('diff', '--cached'), '');
	t.is(confirmations.length, 2);
	t.regex(confirmations[0], /\+agent edit/);
	t.notRegex(confirmations[0], /user edit/);
});

test('GIT-16 refuse partial replacements, context, cross-hunk or forged selections before consent', async t => {
	const middle = 'unchanged\n'.repeat(10);
	const {act, file, git, select, confirmations} = selectionFixture(
		t,
		'old\n' + middle,
	);
	writeFileSync(file, 'new\n' + middle + 'extra\n');
	const request = await select('-old', '+new');
	for (const invalid of [
		await select('-old'),
		await select('+new'),
		await select(' unchanged'),
		await select('-old', '+extra'),
		{...request, selectionId: '0'.repeat(64)},
		{...request, first: 0},
		{...request, last: 4999},
	])
		await t.throwsAsync(() => act(invalid));
	for (const invalid of [
		{...request, patch: 'test'},
		{...request, source: 'agent'},
		{...request, first: -1},
		{...request, last: 0},
		{...request, last: 5000},
	])
		t.false(actionSchema.safeParse(invalid).success);
	t.is(confirmations.length, 0);
	t.is(git('diff', '--cached'), '');
	await act(request);
	t.is(git('show', ':file.txt'), ('new\n' + middle).trim());
});

test('GIT-16 cancellation and stale edits before or during consent leave the index untouched', async t => {
	const {act, file, git, select, confirmations, onConfirm} =
		selectionFixture(t);
	writeFileSync(file, 'original\nfirst\n');
	const request = await select('+first');
	onConfirm(() => false);
	t.is((await act(request)).message, 'Cancelled.');
	writeFileSync(file, 'original\nother\n');
	await t.throwsAsync(() => act(request));
	t.is(confirmations.length, 1);
	const latest = await select('+other');
	onConfirm(() => {
		writeFileSync(file, 'original\nthird\n');
		return true;
	});
	await t.throwsAsync(() => act(latest));
	t.is(git('diff', '--cached'), '');
	t.is(readFileSync(file, 'utf8'), 'original\nthird\n');
});

test('GIT-16 partial deletion in a later hunk preserves prior staging and exact line endings', async t => {
	const middle = Array.from({length: 12}, (_, index) => index + '\r\n').join(
		'',
	);
	const original = middle + 'keep\r\nremove\r\nlast';
	const {act, file, git, select} = selectionFixture(t, original);
	const before = 'already staged\r\n' + original;
	writeFileSync(file, before);
	git('add', 'file.txt');
	const edits = 'new\r\nalready staged\r\n' + middle + 'last';
	writeFileSync(file, edits);
	await act(await select('-remove\r'));
	t.is(git('show', ':file.txt'), before.replace('remove\r\n', ''));
	await act(await select('-remove\r', undefined, true));
	t.is(git('show', ':file.txt'), before);
	t.is(readFileSync(file, 'utf8'), edits);
});

test('GIT-16 a change to the index during confirmation is preserved', async t => {
	const {act, file, git, select, onConfirm} = selectionFixture(t);
	writeFileSync(file, 'original\nfirst\nsecond\n');
	const request = await select('+first');
	onConfirm(() => {
		git('add', 'file.txt');
		return true;
	});
	await t.throwsAsync(() => act(request));
	t.is(git('show', ':file.txt'), 'original\nfirst\nsecond');
});

test('GIT-16 snapshot, untracked and lossy text diffs cannot supply a selection', async t => {
	const {file, service} = selectionFixture(t);
	writeFileSync(file, 'original\nagent edit\n');
	const snapshot = await service.compare(projectId, 'file.txt', 'original\n');
	t.is(snapshot.kind, 'text');
	t.false('selectionId' in snapshot);
	writeFileSync(file, Buffer.from([255, 10]));
	const lossy = await service.diff(projectId, 'file.txt', false);
	t.false('selectionId' in lossy);
	writeFileSync(path.join(path.dirname(file), 'new.txt'), 'text\n');
	service.invalidate(projectId);
	const untracked = await service.diff(projectId, 'new.txt', false);
	t.false('selectionId' in untracked);
});

test('GIT-15 explicit consent gates isolated worktrees and local writes without hooks', async t => {
	const {base, root, git, project, service} = fixture(t);
	const hook = path.join(root, '.git/hooks/pre-commit');
	writeFileSync(hook, '#!/bin/sh\ntouch hook-ran\nexit 1\n', {mode: 0o755});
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
