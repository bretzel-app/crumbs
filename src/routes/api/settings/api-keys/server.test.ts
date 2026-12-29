import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.hoisted(() => {
	process.env.DATABASE_URL = ':memory:';
});

import { POST } from './+server.js';
import { setupUser } from '#lib/server/auth.js';
import { validateApiKey } from '#lib/server/api-keys.js';

let user: NonNullable<App.Locals['user']>;
beforeAll(async () => {
	user = (await setupUser('owner@example.com', 'a-long-password'))!;
});

async function create(body: unknown) {
	const request = new Request('http://localhost/api/settings/api-keys', {
		method: 'POST',
		body: JSON.stringify(body)
	});
	return POST({ request, locals: { user, apiKey: null } } as unknown as Parameters<typeof POST>[0]);
}

describe('creating an API key', () => {
	it('gives full access when no scope is sent, as before', async () => {
		const res = await create({ name: 'Script' });
		expect(res.status).toBe(201);
		const { key, scope } = await res.json();
		expect(scope).toBe('full');
		expect(validateApiKey(key).scope).toBe('full');
	});

	it('creates an MCP-only key on request', async () => {
		const { key, scope } = await (await create({ name: 'Gateway', scope: 'mcp' })).json();
		expect(scope).toBe('mcp');
		expect(validateApiKey(key).scope).toBe('mcp');
	});

	it.each(['admin', '', null, 1, ['mcp']])('refuses the unknown scope %j', async (scope) => {
		expect((await create({ name: 'Bad', scope })).status).toBe(400);
	});
});
