import {defineConfig} from '@playwright/test';

export default defineConfig({
	testDir: 'e2e',
	testMatch: '**/*.e2e.ts',
	reporter: 'list',
	workers: 1,
	// Hosted runners stall now and then; a retry still reports the test as flaky.
	retries: process.env.CI ? 1 : 0,
	timeout: 30_000,
});
