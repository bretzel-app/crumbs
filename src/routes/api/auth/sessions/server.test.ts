import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.hoisted(() => {
	process.env.DATABASE_URL = ':memory:';
});

import { DELETE, GET } from './+server.js';
import {
	createSession,
	createUser,
	validateSession,
	type SessionInfo
} from '#lib/server/auth.js';
import { sqlite } from '#lib/server/db/index.js';
import type { User } from '#lib/types/index.js';

let user: User;
let other: User;
beforeEach(async () => {
	sqlite.exec('DELETE FROM sessions; DELETE FROM users;');
	user = await createUser('user@example.com', 'User', 'user-password');
	other = await createUser('other@example.com', 'Other', 'other-password');
});

function event(as: User, cookie?: string, body?: unknown) {
	return {
		request: new Request('http://localhost/api/auth/sessions', {
			method: body ? 'DELETE' : 'GET',
			body: body ? JSON.stringify(body) : undefined
		}),
		locals: { user: as, apiKey: null },
		cookies: { get: () => cookie }
	} as unknown as Parameters<typeof GET>[0] & Parameters<typeof DELETE>[0];
}

async function list(as: User, cookie?: string): Promise<SessionInfo[]> {
	return (await GET(event(as, cookie))).json();
}

const isSignedIn = async (token: string) => (await validateSession(token)).valid;

describe('listing your sessions', () => {
	it('returns nothing that can be used to sign in', async () => {
		const token = await createSession(user.id, { userAgent: 'Firefox' });
		const response = await GET(event(user, token));
		const body = await response.text();
		expect(body).not.toContain(token);
		for (const { id } of JSON.parse(body)) expect(await isSignedIn(id)).toBe(false);
	});

	it('marks the session making the request as the current one', async () => {
		await createSession(user.id, { userAgent: 'Phone' });
		const current = await createSession(user.id, { userAgent: 'Laptop' });
		const sessions = await list(user, current);
		expect(sessions.filter((s) => s.isCurrent).map((s) => s.userAgent)).toEqual(['Laptop']);
		expect(new Set(sessions.map((s) => s.id)).size).toBe(2);
	});
});

describe('revoking a session', () => {
	it('ends the listed session and no other', async () => {
		const phone = await createSession(user.id, { userAgent: 'Phone' });
		const laptop = await createSession(user.id, { userAgent: 'Laptop' });
		const { id } = (await list(user, laptop)).find((s) => s.userAgent === 'Phone')!;

		expect((await DELETE(event(user, laptop, { sessionId: id }))).status).toBe(200);
		expect(await isSignedIn(phone)).toBe(false);
		expect(await isSignedIn(laptop)).toBe(true);
	});

	it("refuses another user's session", async () => {
		const theirs = await createSession(other.id);
		const [{ id }] = await list(other);
		await expect(DELETE(event(user, undefined, { sessionId: id }))).rejects.toMatchObject({
			status: 404
		});
		expect(await isSignedIn(theirs)).toBe(true);
	});

	it('can end every session except the current one', async () => {
		const phone = await createSession(user.id);
		const laptop = await createSession(user.id);
		await DELETE(event(user, laptop, { all: true }));
		expect(await isSignedIn(phone)).toBe(false);
		expect(await isSignedIn(laptop)).toBe(true);
	});
});
