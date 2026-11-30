import {execFileSync} from 'node:child_process';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {expect, test} from '@playwright/test';
import {launchCapture} from './qa/ui-capture/harness';

test('thread details refreshes the working tree and keeps workspace shortcuts inside the dialog', async () => {
	const capture = await launchCapture();
	const {page} = capture;
	try {
		const folder = capture.project('thread-context');
		execFileSync('git', ['init', '-b', 'audit', folder]);
		writeFileSync(path.join(folder, '.gitignore'), '.fake-nanocoder\n');
		await capture.openProject(folder);
		const trigger = page.getByRole('button', {
			name: 'Thread details',
			exact: true,
		});
		const dialog = page.getByRole('dialog', {
			name: 'Thread details',
			exact: true,
		});
		const changes = dialog.getByRole('button', {
			name: 'Open review of changes',
		});
		await trigger.click();
		await expect(changes).toHaveAccessibleDescription('1 file');
		const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
		for (const key of [modifier + '+n', modifier + '+k', '?']) {
			await page.keyboard.press(key);
			await expect(dialog).toBeVisible();
			await expect(page.locator('dialog:modal')).toHaveCount(1);
		}
		await expect(
			dialog.locator('[data-stream-announcement-host="modal"] [aria-live]'),
		).toHaveCount(1);
		await page.keyboard.press('Escape');
		await expect(trigger).toBeFocused();
		writeFileSync(path.join(folder, 'notes.txt'), 'review the changes\n');
		await trigger.press('Enter');
		await expect(changes).toHaveAccessibleDescription('2 files');
		writeFileSync(
			path.join(folder, 'more-notes.txt'),
			'review after reopening\n',
		);
		// Exercise a reopen before Chromium has dispatched the queued close event.
		await trigger.evaluate(button => {
			if (!(button instanceof HTMLButtonElement))
				throw new Error('Expected Thread details button');
			const dialog = document.getElementById(
				button.getAttribute('aria-controls') ?? '',
			);
			if (!(dialog instanceof HTMLDialogElement) || !dialog.open)
				throw new Error('Expected open Thread details');
			dialog.close();
			button.click();
		});
		await expect(changes).toHaveAccessibleDescription('3 files');
		await changes.click();
		await expect(
			page.getByRole('tab', {name: 'review', exact: true}),
		).toBeFocused();
	} finally {
		await capture.app.close();
		rmSync(capture.work, {recursive: true, force: true});
	}
});
