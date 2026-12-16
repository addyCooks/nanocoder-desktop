import {rmSync} from 'node:fs';
import {expect, test} from '@playwright/test';
import {launchCapture} from './qa/ui-capture/harness';
import {openWorkbenchTab} from './qa/workbench';

test('workspace commands reveal their destination during workbench takeover', async () => {
	const capture = await launchCapture();
	const {page} = capture;
	const tool = (name: string) => page.getByRole('button', {name, exact: true});
	const terminal = page.getByRole('region', {name: 'your project terminal'});
	const message = page.getByRole('textbox', {name: 'message', exact: true});
	try {
		await capture.openProject(capture.project('takeover-destinations', 'ok'));
		await expect(message).toBeEnabled();
		for (const width of [840, 900]) {
			await page.setViewportSize({width, height: 768});
			await openWorkbenchTab(page, 'browser');
			await expect(message).toBeHidden();
			await openWorkbenchTab(page, 'terminal');
			await expect(terminal).toBeVisible();
			await expect(message).toBeHidden();
			await tool('Toggle workbench').click();
			await expect(terminal).toBeHidden();
			await expect(tool('Toggle workbench')).toHaveAttribute(
				'aria-expanded',
				'false',
			);
			await tool('command palette').click();
			const search = page.getByRole('combobox', {
				name: 'find a thread or action',
			});
			await search.fill('open terminal');
			await search.press('Enter');
			await expect(terminal).toBeVisible();
			await tool('Toggle workbench').click();
			await openWorkbenchTab(page, 'files');
			await tool('new thread').click();
			await expect(message).toBeFocused();
			await tool('Toggle workbench').click();
			await page
				.getByRole('button', {name: 'Project actions', exact: true})
				.click();
			await page.getByRole('menuitem', {name: 'Archived threads'}).click();
			const archive = page.getByRole('region', {name: 'archived threads'});
			await expect(archive).toBeVisible();
			await archive.getByRole('button', {name: /back/i}).click();
			await expect(message).toBeVisible();
		}
	} finally {
		await capture.app.close();
		rmSync(capture.work, {recursive: true, force: true});
	}
});
