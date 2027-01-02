import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'crumbs-unique-email-'));
	process.env.DATABASE_URL = join(dir, 'app.db');
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

/** Start the app's database module afresh, as a restart does */
async function open() {
	vi.resetModules();
	return (await import('./index.js')).sqlite;
}

const insert = "INSERT INTO users (email, created_at) VALUES (?, 0)";

/** A database last opened by a version that had no unique index */
async function oldDatabase(emails: string[]) {
	const sqlite = await open();
	sqlite.exec('DROP INDEX IF EXISTS users_email_unique');
	for (const email of emails) sqlite.prepare(insert).run(email);
	sqlite.close();
}

describe('one account per email address', () => {
	it('is enforced by the database once an existing install is upgraded', async () => {
		await oldDatabase(['anna@example.com', 'bob@example.com']);
		const sqlite = await open();
		expect(() => sqlite.prepare(insert).run('Anna@Example.com')).toThrow(/UNIQUE/);
		sqlite.close();
	});

	it('still starts when accounts already share an address, and names them in the log', async () => {
		await oldDatabase(['anna@example.com', 'bob@example.com', 'Anna@example.com']);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const sqlite = await open();
		expect(sqlite.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 3 });
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain('user IDs 1, 3');
		sqlite.close();
	});

	it('is enforced from the next start after the duplicates are resolved', async () => {
		await oldDatabase(['anna@example.com', 'anna@example.com']);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const before = await open();
		before.prepare('DELETE FROM users WHERE id = 1').run();
		before.close();
		const after = await open();
		expect(() => after.prepare(insert).run('anna@example.com')).toThrow(/UNIQUE/);
		after.close();
	});

	it('leaves accounts without an address alone', async () => {
		await oldDatabase(['', '']);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const sqlite = await open();
		expect(warn).not.toHaveBeenCalled();
		expect(() => sqlite.prepare(insert).run('')).not.toThrow();
		sqlite.close();
	});
});
