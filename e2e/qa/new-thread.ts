import {expect, type Locator, type Page} from '@playwright/test';

export async function createDraftThread(page: Page, trigger: Locator) {
	await trigger.click();
	await expect(
		page.getByRole('textbox', {name: 'message', exact: true}),
	).toBeFocused();
}
