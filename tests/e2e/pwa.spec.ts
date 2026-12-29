import { test, expect } from '@playwright/test';
import { test as authenticatedTest, createNote, noteCard } from './helpers/fixtures.js';
import { STORAGE_STATE_FILE } from './global-setup';

// These scenarios describe what an anonymous visitor receives, so drop the
// shared admin session the `app` project injects.
test.use({ storageState: { cookies: [], origins: [] } });

test.describe('PWA', () => {
	test('Scenario: Web manifest provides correct app metadata', async ({ page }) => {
		// When the browser requests the web manifest
		const response = await page.goto('/manifest.webmanifest');

		// Then it returns successfully with the correct app name, display mode, and icons
		expect(response?.status()).toBe(200);
		const manifest = await response?.json();
		expect(manifest?.name).toBe('Crumbs by Bretzel');
		expect(manifest?.display).toBe('standalone');
		expect(manifest?.icons?.length).toBeGreaterThan(0);
	});

	test('Scenario: Application declares a theme color for mobile browsers', async ({ page }) => {
		// Given the application is loaded
		await page.goto('/login');

		// Then a theme-color meta tag is present
		const themeColor = await page.getAttribute('meta[name="theme-color"]', 'content');
		expect(themeColor).toBeTruthy();
	});
});

authenticatedTest.describe('Installed app', () => {
	// The suite blocks service workers by default, so that requests stay easy to intercept
	authenticatedTest.use({ serviceWorkers: 'allow', storageState: STORAGE_STATE_FILE });

	authenticatedTest('Scenario: The app opens without a network connection', async ({ authenticatedPage: page }) => {
		// Given the app was used online before, with a note titled "Offline Reading"
		await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
		await createNote(page, 'Offline Reading');
		await page.reload();
		await page.waitForLoadState('networkidle');

		// When the user opens it again without a connection
		await page.context().setOffline(true);
		await page.reload();

		// Then their notes are there and can be edited
		await noteCard(page, 'Offline Reading').click();
		await expect(page.getByTestId('note-title-input')).toHaveValue('Offline Reading');
	});
});
