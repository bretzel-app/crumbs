import { describe, it, expect, vi, beforeAll } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

// The hook uses the app-wide database, so point it at a throwaway one before it is opened
vi.hoisted(() => {
	process.env.DATABASE_URL = ':memory:';
});

import { handle } from './hooks.server.js';
import { generateApiKey, listApiKeys } from '#lib/server/api-keys.js';
import { setupUser } from '#lib/server/auth.js';

let userId: number;

beforeAll(async () => {
	userId = (await setupUser('owner@example.com', 'a-long-password'))!.id;
});

/** Send a request through the hook; `reached` holds the locals if it got to the route */
async function send(path: string, token: string, method = 'GET') {
	const url = new URL(path, 'http://localhost');
	const event = {
		url,
		request: new Request(url, { method, headers: { authorization: `Bearer ${token}` } }),
		cookies: { get: () => undefined, set: () => {}, delete: () => {} },
		locals: {}
	} as unknown as RequestEvent;
	let reached: App.Locals | null = null;
	const response = await handle({
		event,
		resolve: async (e) => {
			reached = e.locals;
			return new Response('ok');
		}
	});
	return { status: response.status, reached: reached as App.Locals | null };
}

describe('API key access', () => {
	it('lets a full-access key reach the REST API and the MCP endpoint', async () => {
		const { key } = generateApiKey('Full', userId);
		expect((await send('/api/notes', key)).status).toBe(200);
		expect((await send('/api/mcp', key, 'POST')).status).toBe(200);
	});

	it('lets an MCP-only key reach the MCP endpoint as its owner', async () => {
		const { key, id } = generateApiKey('Gateway', userId, undefined, 'mcp');
		for (const method of ['POST', 'GET', 'DELETE']) {
			const { status, reached } = await send('/api/mcp', key, method);
			expect(status).toBe(200);
			expect(reached?.user?.id).toBe(userId);
			expect(reached?.apiKey).toEqual({ id, scope: 'mcp' });
		}
	});

	it.each([
		'/api/notes',
		'/api/notes/some-id',
		'/api/sync',
		'/api/admin/users',
		'/api/settings/api-keys',
		'/api/auth/password',
		'/api/mcp/',
		'/api/mcp/other',
		'/api/mcp-other',
		'/api/%6dcp',
		'/api/mcp/../notes'
	])('refuses an MCP-only key on %s', async (path) => {
		const { key } = generateApiKey('Gateway', userId, undefined, 'mcp');
		const { status, reached } = await send(path, key);
		expect(status).toBe(403);
		expect(reached).toBeNull();
	});

	it('still answers 401 to an unknown key', async () => {
		expect((await send('/api/mcp', `crumbs_${'0'.repeat(64)}`)).status).toBe(401);
	});

	it('shows what each key can access', () => {
		const { id: full } = generateApiKey('A', userId);
		const { id: mcp } = generateApiKey('B', userId, undefined, 'mcp');
		const scopes = Object.fromEntries(listApiKeys(userId).map((k) => [k.id, k.scope]));
		expect(scopes[full]).toBe('full');
		expect(scopes[mcp]).toBe('mcp');
	});
});

describe('cross-site requests', () => {
	async function sendAnonymously(method: string, headers: Record<string, string>) {
		const url = new URL('/api/auth/login', 'http://localhost');
		const response = await handle({
			event: {
				url,
				request: new Request(url, { method, headers }),
				cookies: { get: () => undefined, set: () => {}, delete: () => {} },
				locals: {}
			} as unknown as RequestEvent,
			resolve: async () => new Response('ok')
		});
		return response;
	}

	it('are refused before reaching any route, public ones included', async () => {
		const response = await sendAnonymously('POST', { origin: 'https://evil.example' });
		expect(response.status).toBe(403);
		expect(await response.text()).toBe('Cross-site POST form submissions are forbidden');
	});

	it('are refused as JSON to clients that ask for it', async () => {
		const response = await sendAnonymously('POST', { accept: 'application/json' });
		expect(response.status).toBe(403);
		expect((await response.json()).message).toContain('Cross-site');
	});

	it('do not include an API key ending its MCP session', async () => {
		const { key } = generateApiKey('Client', userId, undefined, 'mcp');
		expect((await send('/api/mcp', key, 'DELETE')).status).toBe(200);
	});
});
