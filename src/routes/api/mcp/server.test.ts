import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.hoisted(() => {
	process.env.DATABASE_URL = ':memory:';
});

import { POST, GET, DELETE } from './+server.js';
import { createUser, deleteUser, setupUser } from '#lib/server/auth.js';
import { generateApiKey, deleteApiKey, type ApiKeyScope } from '#lib/server/api-keys.js';
import { createNote, getNote } from '#lib/server/notes-service.js';
import { db } from '#lib/server/db/index.js';

type Handler = typeof POST;
type Caller = App.Locals;

let owner: NonNullable<App.Locals['user']>;
let other: NonNullable<App.Locals['user']>;

beforeAll(async () => {
	owner = (await setupUser('owner@example.com', 'a-long-password'))!;
	other = await createUser('other@example.com', 'Other', 'a-long-password');
});

const withKey = (user = owner, scope: ApiKeyScope = 'full'): Caller => ({
	user,
	apiKey: { id: generateApiKey('Key', user.id, undefined, scope).id, scope }
});
const withBrowser = (user = owner): Caller => ({ user, apiKey: null });

function call(handler: Handler, caller: Caller, session: string | null, body?: unknown) {
	const method = handler === POST ? 'POST' : handler === GET ? 'GET' : 'DELETE';
	const headers = new Headers({
		'content-type': 'application/json',
		// GET opens an event stream that never ends, so only its status is ever looked at
		accept: method === 'GET' ? 'text/event-stream' : 'application/json, text/event-stream'
	});
	if (session) headers.set('mcp-session-id', session);
	const request = new Request('http://localhost/api/mcp', {
		method,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	return handler({ request, locals: caller } as unknown as Parameters<Handler>[0]);
}

async function open(caller: Caller): Promise<string> {
	const res = await call(POST, caller, null, {
		jsonrpc: '2.0',
		id: 1,
		method: 'initialize',
		params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }
	});
	expect(res.status).toBe(200);
	const session = res.headers.get('mcp-session-id')!;
	await call(POST, caller, session, { jsonrpc: '2.0', method: 'notifications/initialized' });
	return session;
}

const LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
const callTool = (name: string, args: Record<string, unknown>) => ({
	jsonrpc: '2.0',
	id: 3,
	method: 'tools/call',
	params: { name, arguments: args }
});
async function toolNames(caller: Caller): Promise<string[]> {
	const body = await (await call(POST, caller, await open(caller), LIST)).json();
	return body.result.tools.map((t: { name: string }) => t.name);
}

describe('permanent deletion over MCP', () => {
	it('is available to a full-access key', async () => {
		const caller = withKey();
		expect(await toolNames(caller)).toContain('delete_note');
		const note = createNote(db, owner.id, { title: 'Doomed' });
		await call(POST, caller, await open(caller), callTool('delete_note', { id: note.id }));
		expect(getNote(db, owner.id, note.id)).toBeNull();
	});

	it('is neither listed for nor callable by an MCP-only key', async () => {
		const caller = withKey(owner, 'mcp');
		const names = await toolNames(caller);
		expect(names).toContain('trash_note');
		expect(names).not.toContain('delete_note');

		const note = createNote(db, owner.id, { title: 'Safe' });
		const res = await call(POST, caller, await open(caller), callTool('delete_note', { id: note.id }));
		const body = await res.json();
		expect(body.error ?? body.result.isError).toBeTruthy();
		expect(getNote(db, owner.id, note.id)?.title).toBe('Safe');
	});
});

describe('tool labels', () => {
	const READ = { readOnlyHint: true, openWorldHint: false };
	const CHANGE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
	const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

	it('tells clients what each tool does, with none left out', async () => {
		const caller = withKey();
		const body = await (await call(POST, caller, await open(caller), LIST)).json();
		const labels = Object.fromEntries(
			body.result.tools.map((t: { name: string; annotations?: object }) => [t.name, t.annotations])
		);
		expect(labels).toEqual({
			list_notes: READ,
			get_note: READ,
			search_notes: READ,
			list_tags: READ,
			create_note: CHANGE,
			restore_note: CHANGE,
			archive_note: CHANGE,
			unarchive_note: CHANGE,
			pin_note: CHANGE,
			reorder_notes: CHANGE,
			// Fetches the image from an address on the internet
			upload_image: { ...CHANGE, openWorldHint: true },
			// Overwrites the text of a note
			update_note: DESTRUCTIVE,
			trash_note: DESTRUCTIVE,
			delete_note: DESTRUCTIVE
		});
	});
});

describe('MCP session ownership', () => {
	it('answers the key that opened the session', async () => {
		const caller = withKey();
		const session = await open(caller);
		expect((await call(POST, caller, session, LIST)).status).toBe(200);
		const stream = await call(GET, caller, session);
		expect(stream.status).toBe(200);
		await stream.body?.cancel();
		expect((await call(DELETE, caller, session)).status).toBe(200);
	});

	it('answers the browser user who opened the session', async () => {
		const session = await open(withBrowser());
		expect((await call(POST, withBrowser(), session, LIST)).status).toBe(200);
	});

	const intruders: [string, () => Caller][] = [
		['another user with a key', () => withKey(other)],
		['another user in a browser', () => withBrowser(other)],
		['another key of the same user', () => withKey(owner)],
		['the same user in a browser', () => withBrowser(owner)]
	];
	describe.each(intruders)('used by %s', (_name, intruder) => {
		it.each([
			['POST', POST, LIST],
			['GET', GET, undefined],
			['DELETE', DELETE, undefined]
		] as const)('refuses %s and leaves the session open', async (_method, handler, body) => {
			const caller = withKey();
			const session = await open(caller);
			const res = await call(handler as Handler, intruder(), session, body);
			expect(res.status).toBe(404);
			expect((await call(POST, caller, session, LIST)).status).toBe(200);
		});
	});

	it('answers a foreign session exactly like one that never existed', async () => {
		const session = await open(withKey());
		const foreign = await call(POST, withKey(other), session, LIST);
		const unknown = await call(POST, withKey(other), crypto.randomUUID(), LIST);
		expect([unknown.status, await unknown.text()]).toEqual([foreign.status, await foreign.text()]);
	});

	it('answers 400, not 404, when no session ID is sent', async () => {
		for (const [handler, body] of [[POST, LIST], [GET, undefined], [DELETE, undefined]] as const) {
			expect((await call(handler as Handler, withKey(), null, body)).status).toBe(400);
		}
	});
});

describe('ending MCP sessions', () => {
	it('closes the sessions of a deleted key, and only those', async () => {
		const [gone, kept] = [withKey(), withKey()];
		const [goneSession, keptSession] = [await open(gone), await open(kept)];
		const stream = await call(GET, gone, goneSession);

		deleteApiKey(gone.apiKey!.id, owner.id);

		expect((await stream.body!.getReader().read()).done).toBe(true);
		expect((await call(POST, gone, goneSession, LIST)).status).toBe(404);
		expect((await call(POST, kept, keptSession, LIST)).status).toBe(200);
	});

	it("keeps a key's sessions when someone else tries to delete it", async () => {
		const caller = withKey();
		const session = await open(caller);
		expect(deleteApiKey(caller.apiKey!.id, other.id)).toBe(false);
		expect((await call(POST, caller, session, LIST)).status).toBe(200);
	});

	it('closes every session of a deleted user, and only those', async () => {
		const user = await createUser('leaving@example.com', 'Leaving', 'a-long-password');
		const callers = [withKey(user), withBrowser(user)];
		const sessions = await Promise.all(callers.map(open));
		const ownerCaller = withKey();
		const ownerSession = await open(ownerCaller);

		await deleteUser(user.id);

		for (const [i, session] of sessions.entries()) {
			expect((await call(POST, callers[i], session, LIST)).status).toBe(404);
		}
		expect((await call(POST, ownerCaller, ownerSession, LIST)).status).toBe(200);
	});
});
