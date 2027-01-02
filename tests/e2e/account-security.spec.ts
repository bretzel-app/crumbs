import { test, expect, gotoHydrated, sameOrigin } from './helpers/fixtures.js';
import { readFileSync } from 'fs';
import type { Browser, Page } from '@playwright/test';
import { TEST_CREDENTIALS_FILE } from './global-setup';

const { userPassword } = JSON.parse(readFileSync(TEST_CREDENTIALS_FILE, 'utf-8'));

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

async function createAccount(admin: Page, email: string): Promise<number> {
	const res = await admin.request.post('/api/admin/users', {
		data: { email, displayName: email.split('@')[0], password: userPassword, role: 'user' }
	});
	expect(res.status()).toBe(201);
	return (await res.json()).id;
}

/** Sign in on a device of its own, without the admin session every context starts with */
async function signIn(browser: Browser, email: string, userAgent?: string) {
	const device = await browser.newContext({
		storageState: { cookies: [], origins: [] },
		...(userAgent && { userAgent })
	});
	const res = await device.request.post('/api/auth/login', {
		data: { email, password: userPassword }
	});
	expect(res.status()).toBe(200);
	return device;
}

test.describe('Account security', () => {
	test('Scenario: Revoking a session signs that device out and no other', async ({
		authenticatedPage: admin,
		browser
	}) => {
		// Given a user signed in on two devices
		const email = 'two-devices@test.com';
		const userId = await createAccount(admin, email);
		const lost = await signIn(browser, email, FIREFOX);
		const laptop = await signIn(browser, email);

		// When they revoke the lost device's session from the other one
		const page = await laptop.newPage();
		await gotoHydrated(page, '/settings/profile');
		await expect(page.getByText('Firefox')).toBeVisible();
		await page.getByRole('button', { name: 'Revoke', exact: true }).click();
		await expect(page.getByText('Firefox')).toBeHidden();

		// Then only the lost device is signed out
		await expect.poll(async () => (await lost.request.get('/api/notes')).status()).toBe(401);
		expect((await laptop.request.get('/api/notes')).status()).toBe(200);

		// Clean up
		await lost.close();
		await laptop.close();
		await admin.request.delete(`/api/admin/users/${userId}`, sameOrigin(admin));
	});

	test("Scenario: A user cannot take another account's email address", async ({
		authenticatedPage: admin,
		browser
	}) => {
		// Given two users
		const firstId = await createAccount(admin, 'first-user@test.com');
		const secondId = await createAccount(admin, 'second-user@test.com');

		// When the first one changes their email to the second one's
		const first = await signIn(browser, 'first-user@test.com');
		const page = await first.newPage();
		await gotoHydrated(page, '/settings/profile');
		await page.getByLabel('Email').fill('Second-User@test.com');
		await page.getByRole('button', { name: 'Save profile' }).click();

		// Then they are told it is taken
		await expect(page.getByText('This email is already used by another account')).toBeVisible();

		// And the second user can still sign in to their own account
		const second = await signIn(browser, 'second-user@test.com');
		const sessions = await second.request.get('/api/auth/sessions');
		expect(await sessions.json()).toHaveLength(1);

		// Clean up
		await first.close();
		await second.close();
		for (const id of [firstId, secondId]) {
			await admin.request.delete(`/api/admin/users/${id}`, sameOrigin(admin));
		}
	});
});
