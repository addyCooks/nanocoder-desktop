import {expect, type Page} from '@playwright/test';

export const runtimePanel = (page: Page) =>
	page.getByRole('tabpanel', {name: 'runtime', exact: true});

export async function openRuntimeSettings(page: Page) {
	await page.getByRole('button', {name: 'settings', exact: true}).click();
	await page.getByRole('tab', {name: 'runtime', exact: true}).click();
	const panel = runtimePanel(page);
	await expect(panel).toBeVisible();
	return panel;
}

export async function expectRuntimeProcess(page: Page, label: string) {
	const panel = await openRuntimeSettings(page);
	await expect(panel.getByText(label, {exact: true})).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(panel).toBeHidden();
}
