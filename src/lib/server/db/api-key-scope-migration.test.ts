import { describe, it, expect, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const dir = mkdtempSync(join(tmpdir(), 'crumbs-migration-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('upgrading a database from before API keys had a scope', () => {
	it('keeps existing keys working with full access', async () => {
		const file = join(dir, 'old.db');
		const key = `crumbs_${'a'.repeat(64)}`;
		const old = new Database(file);
		old.exec(`CREATE TABLE api_keys (
			id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, key_hash TEXT NOT NULL,
			key_prefix TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER
		)`);
		old.prepare('INSERT INTO api_keys VALUES (?, 1, ?, ?, ?, 0, NULL)').run(
			'old-key',
			'Claude Code',
			createHash('sha256').update(key).digest('hex'),
			key.slice(0, 12)
		);
		old.close();

		process.env.DATABASE_URL = file;
		const { sqlite } = await import('./index.js');
		// The key belongs to user 1, who only exists once the app has created the users table
		sqlite.exec("INSERT INTO users (id, email, created_at) VALUES (1, 'owner@example.com', 0)");
		const { validateApiKey } = await import('../api-keys.js');

		expect(validateApiKey(key)).toEqual({ valid: true, userId: 1, keyId: 'old-key', scope: 'full' });
		sqlite.close();
	});
});
