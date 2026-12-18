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

test('search loaded messages and branch an editable prompt without sending it', async () => {
	const capture = await launchCapture();
	const {page} = capture;
	try {
		await capture.openProject(capture.project('history', 'files'));
		const message = page.getByRole('textbox', {name: 'message', exact: true});
		await message.fill('history fixture');
		await page.getByRole('button', {name: 'send', exact: true}).click();
		await expect(page.locator('.thread-open')).toHaveCount(1);
		await expect(message).toHaveValue('');
		await expect(
			page.getByRole('button', {name: 'send', exact: true}),
		).toBeVisible();
		await page
			.getByRole('button', {name: 'Thread details', exact: true})
			.click();
		const dialog = page.getByRole('dialog', {name: 'Thread details'});
		await dialog.getByText('Search loaded conversations').click();
		await dialog.getByRole('searchbox').fill('fixture');
		await dialog.getByRole('button', {name: 'Search', exact: true}).click();
		await expect(dialog.getByText(/1 matched/)).toBeVisible();
		await dialog.getByText('Branch from a prompt').click();
		await dialog.getByRole('button', {name: '1. history fixture'}).click();
		await expect(message).toHaveValue('history fixture');
		await expect(page.locator('.thread-open')).toHaveCount(1);
	} finally {
		await capture.app.close();
		rmSync(capture.work, {recursive: true, force: true});
	}
});

test('timeline previews turns, allows bookmarking and jumps to the selected prompt', async () => {
	const capture = await launchCapture();
	const {page} = capture;
	try {
		await capture.openProject(capture.project('timeline', 'files'));
		const message = page.getByRole('textbox', {name: 'message', exact: true});
		for (const prompt of ['First example', 'Second example']) {
			await message.fill(prompt);
			const send = page.getByRole('button', {name: 'send', exact: true});
			await send.click();
			await expect(message).toHaveValue('');
			await expect(send).toBeVisible();
		}
		const first = page.getByRole('button', {name: /Go to turn 1/});
		await first.hover();
		const bookmark = page.getByRole('button', {name: 'Bookmark turn'});
		await bookmark.click();
		await expect(bookmark).toHaveAttribute('aria-pressed', 'true');
		await first.click();
		await expect(
			page
				.locator('.conversation-stream')
				.getByText('First example', {exact: true}),
		).toBeInViewport();
		await first.press('ArrowDown');
		await expect(
			page.getByRole('button', {name: /Go to turn 2/}),
		).toBeFocused();
	} finally {
		await capture.app.close();
		rmSync(capture.work, {recursive: true, force: true});
	}
});
