import {realpathSync} from 'node:fs';
import path from 'node:path';
import {expect, type Page} from '@playwright/test';
import type {DesktopApi} from '@/shared/desktop-api';

async function findFolderCommand(page: Page) {
	const palette = page.getByRole('dialog', {
		name: 'command palette',
		exact: true,
	});
	const trigger = page.getByRole('button', {
		name: 'command palette',
		exact: true,
	});
	const command = page.getByRole('option', {name: /open a project folder/});
	const search = page.getByRole('combobox', {
		name: 'find a thread or action',
		exact: true,
	});
	await trigger.click();
	await search.fill('open a project folder');
	await expect(command).not.toHaveAttribute('aria-disabled', 'true');
	return {palette, search};
}

// Starts the open-folder command from the header palette and waits for the palette to close.
// The welcome button exists only before a thread is open, so the palette is the entry in a thread.
export async function startFolderFromPalette(page: Page): Promise<void> {
	const {palette, search} = await findFolderCommand(page);
	await expect(search).toHaveAttribute(
		'aria-activedescendant',
		'palette-option-action-open-folder',
	);
	await page.keyboard.press('Enter');
	await expect(palette).toBeHidden();
}

// Wait for the selected folder's ready process or a visible retry for that folder.
// A refused folder shows the refusal that names it. A policy refusal passes the alert text it must show.
// Other alerts and badges on the page never count.
export async function openFolderFromPalette(
	page: Page,
	folder: string,
	result: 'opened' | 'refused' | {alert: string} = 'opened',
): Promise<void> {
	await startFolderFromPalette(page);
	if (typeof result !== 'string') {
		await expect(
			page.getByRole('alert').filter({hasText: result.alert}).first(),
		).toBeVisible();
	} else if (result === 'refused') {
		await expect(
			page
				.getByRole('alert')
				.filter({hasText: 'not opened'})
				.filter({hasText: path.basename(folder)})
				.first(),
		).toBeVisible();
	} else {
		await expect(
			page.getByRole('button', {name: 'switch project'}),
		).toHaveAccessibleDescription(realpathSync.native(folder));
		await expect
			.poll(async () => {
				const ready = await page.evaluate(async root => {
					const {desktop} = window as unknown as {desktop: DesktopApi};
					const ui = await desktop.getUiState({});
					if (!ui.ok || !ui.value.activeProjectId) return false;
					const result = await desktop.getSupervisorState({
						projectId: ui.value.activeProjectId,
					});
					return (
						result.ok &&
						result.value.status === 'ready' &&
						result.value.agent?.root === root
					);
				}, realpathSync.native(folder));
				return (
					ready ||
					(await page
						.getByRole('button', {name: 'retry Nanocoder', exact: true})
						.isVisible())
				);
			})
			.toBe(true);
	}
	const {palette} = await findFolderCommand(page);
	await page.keyboard.press('Escape');
	await expect(palette).toBeHidden();
}
