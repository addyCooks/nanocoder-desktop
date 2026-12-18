import {execFileSync} from 'node:child_process';
import {readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {expect, test} from '@playwright/test';
import type {DesktopApi} from '@/shared/desktop-api';
import {launchCapture} from './qa/ui-capture/harness';

test('Compare worktrees runs the same request once in each trusted checkout', async () => {
	const capture = await launchCapture();
	const {page} = capture;
	try {
		const first = capture.project('first', 'files');
		const second = capture.project('second');
		const git = (...args: string[]) =>
			execFileSync(
				'git',
				[
					'-c',
					'core.hooksPath=',
					'-c',
					'core.autocrlf=false',
					'-c',
					'commit.gpgSign=false',
					...args,
				],
				{cwd: first, stdio: 'pipe'},
			);
		git('init');
		writeFileSync(path.join(first, 'sample.txt'), 'original\n');
		git('add', 'sample.txt', '.fake-nanocoder');
		git(
			'-c',
			'user.name=Test',
			'-c',
			'user.email=test@example.org',
			'commit',
			'-m',
			'test: seed fixture',
		);
		git('worktree', 'add', '--detach', second);
		await capture.nativeAnswer(1);
		for (const folder of [first, second]) {
			await capture.openProject(folder);
			await expect(
				page.locator('button.project-switch'),
			).toHaveAccessibleDescription(folder);
			await expect(
				page.getByRole('textbox', {name: 'message', exact: true}),
			).toBeEnabled();
		}
		await page.getByRole('button', {name: 'Tasks and activity'}).click();
		await page.getByText('Compare worktrees', {exact: true}).click();
		await page.getByRole('button', {name: 'Find worktrees'}).click();
		await expect(
			page.getByRole('combobox', {name: 'Second worktree'}),
		).toHaveText(first);
		await page.getByLabel('Comparison prompt').fill('edit sample.txt');
		await page.getByRole('button', {name: 'Run in both worktrees'}).click();
		for (const folder of [first, second]) {
			const report = page.getByRole('article').filter({hasText: folder});
			await expect(report).toContainText('files fixture done');
			expect(readFileSync(path.join(folder, 'sample.txt'), 'utf8')).toBe(
				'original\nagent edit\n',
			);
		}
		const staged = await page.evaluate(async root => {
			const api = (window as unknown as {desktop: DesktopApi}).desktop;
			const list = await api.listProjects({});
			if (!list.ok) throw new Error(list.error.message);
			const item = list.value.find(p => p.canonicalRoot === root);
			if (!item) throw new Error('Missing test worktree');
			return api.gitAction({
				projectId: item.id,
				action: 'stage',
				path: 'sample.txt',
			});
		}, second);
		expect(staged).toMatchObject({ok: true});
		expect(
			git('-C', second, 'diff', '--cached', '--name-only').toString().trim(),
		).toBe('sample.txt');
		expect(git('diff', '--cached', '--name-only').toString()).toBe('');
	} finally {
		await capture.app.close();
		rmSync(capture.work, {recursive: true, force: true});
	}
});
