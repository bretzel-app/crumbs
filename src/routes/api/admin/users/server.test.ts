import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.hoisted(() => {
	process.env.DATABASE_URL = ':memory:';
});

import { POST } from './+server.js';
import { listUsers, setupUser } from '#lib/server/auth.js';
import type { User } from '#lib/types/index.js';

let admin: User;
beforeAll(async () => {
	admin = (await setupUser('admin@example.com', 'admin-password'))!;
});

async function create(body: unknown) {
	const request = new Request('http://localhost/api/admin/users', {
		method: 'POST',
		body: JSON.stringify(body)
	});
	return POST({ request, locals: { user: admin, apiKey: null } } as unknown as Parameters<
		typeof POST
	>[0]);
}

const emails = () => listUsers().map((u) => u.email);

describe('creating a user', () => {
	it.each(['admin@example.com', 'Admin@Example.com'])(
		'refuses %s, which already has an account',
		async (email) => {
			await expect(create({ email, password: 'some-password' })).rejects.toMatchObject({
				status: 409,
				body: { message: 'This email is already used by another account' }
			});
			expect(emails()).toEqual(['admin@example.com']);
		}
	);

	it('creates only one account when the same address is submitted twice at once', async () => {
		const body = { email: 'twice@example.com', password: 'some-password' };
		const results = await Promise.allSettled([create(body), create(body)]);
		expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(emails().filter((e) => e === 'twice@example.com')).toHaveLength(1);
	});
});
