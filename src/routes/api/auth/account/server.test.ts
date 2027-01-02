import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.hoisted(() => {
	process.env.DATABASE_URL = ':memory:';
});

import { DELETE } from './+server.js';
import { createUser, getUser } from '#lib/server/auth.js';
import { sqlite } from '#lib/server/db/index.js';
import type { User } from '#lib/types/index.js';

let admin: User;
let user: User;
beforeEach(async () => {
	// Accounts sharing an address can still exist in a database from before addresses were unique
	sqlite.exec('DROP INDEX IF EXISTS users_email_unique; DELETE FROM users;');
	admin = await createUser('admin@example.com', 'Admin', 'admin-password', 'admin');
	user = await createUser('user@example.com', 'User', 'user-password');
	sqlite.prepare('UPDATE users SET email = ? WHERE id = ?').run(admin.email, user.id);
});

async function deleteAccount(as: User, password: string) {
	const request = new Request('http://localhost/api/auth/account', {
		method: 'DELETE',
		body: JSON.stringify({ password })
	});
	return DELETE({
		request,
		locals: { user: as, apiKey: null },
		cookies: { get: () => undefined, delete: () => {} }
	} as unknown as Parameters<typeof DELETE>[0]);
}

describe('deleting your own account when another account has the same email', () => {
	it("never confirms the other account's password", async () => {
		await expect(deleteAccount(user, 'admin-password')).rejects.toMatchObject({ status: 401 });
		expect(getUser(user.id)).not.toBeNull();
	});

	it('works with your own password, and deletes only your account', async () => {
		expect((await deleteAccount(user, 'user-password')).status).toBe(200);
		expect(getUser(user.id)).toBeNull();
		expect(getUser(admin.id)).not.toBeNull();
	});
});
