import { db } from './db/index.js';
import { apiKeys, users } from './db/schema.js';
import { closeMcpSessions } from './mcp/sessions.js';
import { eq } from 'drizzle-orm';
import { randomBytes, createHash } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schema from './db/schema.js';

type Db = BetterSQLite3Database<typeof schema>;

const PREFIX = 'crumbs_';

export const API_KEY_SCOPES = ['full', 'mcp'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** An MCP-only key opens exactly the MCP endpoint: anything else, however spelled, is refused */
export function apiKeyAllows(scope: ApiKeyScope, pathname: string): boolean {
	return scope === 'full' || pathname === '/api/mcp';
}

function hashKey(key: string): string {
	return createHash('sha256').update(key).digest('hex');
}

export function generateApiKey(
	name: string,
	userId: number,
	database: Db = db,
	scope: ApiKeyScope = 'full'
): { id: string; key: string; name: string; keyPrefix: string; scope: ApiKeyScope } {
	const id = uuidv4();
	const raw = randomBytes(32).toString('hex');
	const key = `${PREFIX}${raw}`;
	const keyHash = hashKey(key);
	const keyPrefix = key.slice(0, 12);

	database
		.insert(apiKeys)
		.values({
			id,
			userId,
			name,
			keyHash,
			keyPrefix,
			scope,
			createdAt: new Date()
		})
		.run();

	return { id, key, name, keyPrefix, scope };
}

const INVALID_KEY = { valid: false, userId: null, keyId: null, scope: null } as const;

export function validateApiKey(
	key: string,
	database: Db = db
): { valid: true; userId: number; keyId: string; scope: ApiKeyScope } | typeof INVALID_KEY {
	if (!key || !key.startsWith(PREFIX)) return INVALID_KEY;

	const keyHash = hashKey(key);
	const row = database.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash)).get();
	if (!row) return INVALID_KEY;

	database
		.update(apiKeys)
		.set({ lastUsedAt: new Date() })
		.where(eq(apiKeys.id, row.id))
		.run();

	return { valid: true, userId: row.userId, keyId: row.id, scope: row.scope };
}

export function getUserForApiKey(
	userId: number,
	database: Db = db
): App.Locals['user'] | null {
	const user = database
		.select({
			id: users.id,
			email: users.email,
			displayName: users.displayName,
			role: users.role
		})
		.from(users)
		.where(eq(users.id, userId))
		.get();

	return user ? (user as App.Locals['user']) : null;
}

export function listApiKeys(userId: number, database: Db = db) {
	return database
		.select({
			id: apiKeys.id,
			name: apiKeys.name,
			keyPrefix: apiKeys.keyPrefix,
			scope: apiKeys.scope,
			createdAt: apiKeys.createdAt,
			lastUsedAt: apiKeys.lastUsedAt
		})
		.from(apiKeys)
		.where(eq(apiKeys.userId, userId))
		.all();
}

export function deleteApiKey(id: string, userId: number, database: Db = db): boolean {
	const existing = database
		.select()
		.from(apiKeys)
		.where(eq(apiKeys.id, id))
		.get();

	if (!existing || existing.userId !== userId) return false;

	const result = database.delete(apiKeys).where(eq(apiKeys.id, id)).run();
	closeMcpSessions({ apiKeyId: id });
	return result.changes > 0;
}
