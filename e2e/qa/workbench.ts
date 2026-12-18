import type {Page} from '@playwright/test';

export const workbenchToggle = (page: Page) =>
	page.getByRole('button', {name: 'Toggle workbench', exact: true});

export async function openWorkbenchTab(
	page: Page,
	name: 'files' | 'review' | 'browser' | 'terminal',
) {
	if (!(await page.getByRole('tablist', {name: 'project panels'}).isVisible()))
		await workbenchToggle(page).click();
	const tab =
		name === 'browser'
			? page.locator('.workbench-tab[id^="workbench-tab-browser"]').first()
			: page.getByRole('tab', {name, exact: true});
	if (await tab.isVisible()) await tab.click();
	else {
		const add = page.getByRole('button', {name: 'New tab', exact: true});
		if (await add.isVisible()) await add.click();
		const label = {
			browser: 'Page',
			review: 'Changes',
			files: 'Files',
			terminal: 'Terminal',
		}[name];
		await page
			.locator('.launch-actions')
			.getByRole('button', {name: label, exact: true})
			.click();
	}
}
