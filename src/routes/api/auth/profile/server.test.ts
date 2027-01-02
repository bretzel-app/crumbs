import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.hoisted(() => {
	process.env.DATABASE_URL = ':memory:';
});

import { PUT } from './+server.js';
import { createUser, getUser, setupUser, verifyPassword } from '#lib/server/auth.js';
import type { User } from '#lib/types/index.js';

let older: User;
let newer: User;
beforeAll(async () => {
	older = (await setupUser('older@example.com', 'older-password'))!;
	newer = await createUser('newer@example.com', 'Newer', 'newer-password');
});

async function saveProfile(user: User, body: unknown) {
	const request = new Request('http://localhost/api/auth/profile', {
		method: 'PUT',
		body: JSON.stringify(body)
	});
	return PUT({ request, locals: { user, apiKey: null } } as unknown as Parameters<typeof PUT>[0]);
}

describe('changing your own email', () => {
	it.each(['newer@example.com', 'NEWER@Example.com'])(
		"refuses %s, another account's address",
		async (email) => {
			await expect(saveProfile(older, { email })).rejects.toMatchObject({
				status: 409,
				body: { message: 'This email is already used by another account' }
			});
			expect(getUser(older.id)!.email).toBe('older@example.com');
			expect((await verifyPassword('newer@example.com', 'newer-password'))?.id).toBe(newer.id);
		}
	);

	it('changes nothing else when the address is refused', async () => {
		await expect(
			saveProfile(older, { email: 'newer@example.com', displayName: 'Renamed' })
		).rejects.toMatchObject({ status: 409 });
		expect(getUser(older.id)!.displayName).toBe('older');
	});

	it('accepts a free address, and the current one in another case', async () => {
		expect((await saveProfile(newer, { email: 'moved@example.com' })).status).toBe(200);
		expect((await saveProfile(newer, { email: 'Moved@example.com' })).status).toBe(200);
		expect(getUser(newer.id)!.email).toBe('Moved@example.com');
	});

	it('saves the display name alone', async () => {
		expect((await saveProfile(newer, { displayName: 'Just a name' })).status).toBe(200);
		expect(getUser(newer.id)!.displayName).toBe('Just a name');
	});
});
