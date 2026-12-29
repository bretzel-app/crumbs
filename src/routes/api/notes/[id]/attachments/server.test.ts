import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const dataDir = vi.hoisted(() => {
	process.env.DATABASE_URL = ':memory:';
	// attachments.ts creates its folder when first imported, so this has to be set before that
	process.env.DATA_DIR = `${process.env.TMPDIR ?? '/tmp'}/crumbs-attachments-${process.pid}`;
	return process.env.DATA_DIR;
});

import { GET, POST } from './+server.js';
import { GET as GET_SHARED } from '../../../shared/[token]/attachment/[attachmentId]/+server.js';
import { setupUser } from '#lib/server/auth.js';
import { createNote } from '#lib/server/notes-service.js';
import { createShare } from '#lib/server/shares-service.js';
import { db } from '#lib/server/db/index.js';
import { attachments } from '#lib/server/db/schema.js';

const SCRIPTED_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(16)]);
const WEBP = Buffer.concat([Buffer.from('RIFF\x10\0\0\0WEBPVP8 ', 'latin1'), Buffer.alloc(16)]);

let user: NonNullable<App.Locals['user']>;
let noteId: string;
let token: string;
let legacyDir: string;

beforeAll(async () => {
	user = (await setupUser('owner@example.com', 'a-long-password'))!;
	noteId = createNote(db, user.id, { title: 'Note' }).id;
	token = createShare(db, noteId, user.id).token;
	legacyDir = mkdtempSync(join(tmpdir(), 'crumbs-legacy-'));
});

afterAll(() => {
	rmSync(dataDir, { recursive: true, force: true });
	rmSync(legacyDir, { recursive: true, force: true });
});

async function upload(file: File | string, thumbnail?: File) {
	const body = new FormData();
	body.append('file', file);
	if (thumbnail) body.append('thumbnail', thumbnail);
	const request = new Request('http://localhost/', { method: 'POST', body });
	const event = { params: { id: noteId }, request, locals: { user, apiKey: null } };
	return POST(event as unknown as Parameters<typeof POST>[0]);
}

const uploaded = async (file: File, thumbnail?: File): Promise<string> =>
	(await (await upload(file, thumbnail)).json()).id;

/** Fetches an attachment the way a collaborator does, and the way a share link visitor does. */
async function open(id: string, thumb = false): Promise<Response[]> {
	const url = new URL(`http://localhost/?attachmentId=${id}${thumb ? '&thumb=1' : ''}`);
	const own = { params: { id: noteId }, url, locals: { user, apiKey: null } };
	const shared = { params: { token, attachmentId: id }, url, getClientAddress: () => '127.0.0.1' };
	return [
		await GET(own as unknown as Parameters<typeof GET>[0]),
		await GET_SHARED(shared as unknown as Parameters<typeof GET_SHARED>[0])
	];
}

/** An attachment stored by a version that kept whatever type the client declared. */
function storedBefore(mimeType: string, content: string | Buffer, thumbnail?: string): string {
	const id = crypto.randomUUID();
	const path = join(legacyDir, id);
	writeFileSync(path, content);
	if (thumbnail) writeFileSync(`${path}_thumb`, thumbnail);
	db.insert(attachments)
		.values({
			id,
			userId: user.id,
			noteId,
			filename: 'old',
			mimeType,
			size: content.length,
			path,
			thumbnailPath: thumbnail ? `${path}_thumb` : null,
			createdAt: new Date()
		})
		.run();
	return id;
}

function expectInert(res: Response) {
	expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
	expect(res.headers.get('content-security-policy')).toMatch(/default-src 'none'.*sandbox/);
	expect(res.headers.get('x-content-type-options')).toBe('nosniff');
}

describe('uploading an attachment', () => {
	it('stores the type found in the file, not the one the client declared', async () => {
		const res = await upload(new File([PNG], 'a.webp', { type: 'image/webp' }));
		expect(res.status).toBe(201);
		expect((await res.json()).mimeType).toBe('image/png');
	});

	it.each([
		['HTML declared as a PNG', '<script>alert(1)</script>', 'image/png'],
		['HTML behind a combined type', '<script>alert(1)</script>', 'image/png,text/html'],
		['an SVG behind another XML type', SCRIPTED_SVG, 'image/x+xml'],
		['an empty file', '', 'image/png']
	])('refuses %s', async (_name, content, type) => {
		await expect(upload(new File([content], 'a', { type }))).rejects.toMatchObject({ status: 400 });
	});

	it('refuses a text field sent in place of the file', async () => {
		await expect(upload('not a file')).rejects.toMatchObject({ status: 400 });
	});

	it('keeps an image thumbnail and ignores anything else', async () => {
		const image = new File([PNG], 'a.png', { type: 'image/png' });
		const good = await upload(image, new File([WEBP], 't.webp', { type: 'image/webp' }));
		expect((await good.json()).thumbnailPath).not.toBeNull();

		const bad = await upload(image, new File([SCRIPTED_SVG], 't.webp', { type: 'image/webp' }));
		expect(bad.status).toBe(201);
		expect((await bad.json()).thumbnailPath).toBeNull();
	});
});

describe('opening an attachment', () => {
	it('shows a raster image in place', async () => {
		for (const res of await open(await uploaded(new File([PNG], 'a.png', { type: 'image/png' })))) {
			expect(res.headers.get('content-type')).toBe('image/png');
			expect(res.headers.get('content-disposition')).toMatch(/^inline;/);
			expect(res.headers.get('content-security-policy')).toMatch(/default-src 'none'.*sandbox/);
		}
	});

	it('downloads an SVG instead of running it, and keeps its type so <img> can show it', async () => {
		const id = await uploaded(new File([SCRIPTED_SVG], 'a.svg', { type: 'image/svg+xml' }));
		for (const res of [...(await open(id)), ...(await open(id, true))]) {
			expectInert(res);
			expect(res.headers.get('content-type')).toBe('image/svg+xml');
		}
	});

	it.each(['image/svg+xml', 'image/svg+xml; charset=utf-8'])(
		'also covers an SVG stored earlier as %s, thumbnail included',
		async (type) => {
			const id = storedBefore(type, SCRIPTED_SVG, SCRIPTED_SVG);
			for (const res of [...(await open(id)), ...(await open(id, true))]) {
				expectInert(res);
				expect(res.headers.get('content-type')).toBe('image/svg+xml');
			}
		}
	);

	it('never repeats an untrusted type stored earlier', async () => {
		const id = storedBefore('image/png,text/html', '<script>alert(1)</script>');
		for (const res of await open(id)) {
			expectInert(res);
			expect(res.headers.get('content-type')).toBe('application/octet-stream');
		}
	});

	it.each(['Capture d’écran 🍞.png', 'a"; x="b.png', 'a\\b.png'])(
		'survives the file name %s',
		async (name) => {
			const id = storedBefore('image/png', PNG);
			db.update(attachments).set({ filename: name }).run();
			for (const res of await open(id)) {
				const header = res.headers.get('content-disposition')!;
				expect(header).toMatch(/^inline; filename="[^"\\]*"; filename\*=UTF-8''[^\s"';]+$/);
				expect(decodeURIComponent(header.split("UTF-8''")[1])).toBe(name);
			}
		}
	);
});
