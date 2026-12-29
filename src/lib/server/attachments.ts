import { existsSync, mkdirSync } from 'fs';
import { readFile, writeFile, unlink } from 'fs/promises';
import { join } from 'path';
import { v4 as uuidv4 } from 'uuid';
import type { Db } from './db/index.js';
import { attachments } from './db/schema.js';
import { eq, and, inArray } from 'drizzle-orm';
import type { Attachment } from '$lib/types/index.js';

const DATA_DIR = process.env.DATA_DIR || './data';
const ATTACHMENTS_DIR = join(DATA_DIR, 'attachments');

// Ensure attachments directory exists
if (!existsSync(ATTACHMENTS_DIR)) {
	mkdirSync(ATTACHMENTS_DIR, { recursive: true });
}

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10MB

const SVG_TYPE = 'image/svg+xml';

export class UnsupportedImageError extends Error {
	constructor() {
		super('Only PNG, JPEG, GIF, WebP, AVIF, HEIC, BMP and SVG images are supported');
	}
}

/** Recognises, by their leading bytes, formats a browser can only ever show as a picture. */
function detectRasterType(bytes: Buffer): string | null {
	const ascii = (start: number, end: number) => bytes.toString('latin1', start, end);

	if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
	if (ascii(0, 3) === '\xff\xd8\xff') return 'image/jpeg';
	if (['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
	if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
	if (ascii(0, 2) === 'BM') return 'image/bmp';
	if (ascii(4, 8) === 'ftyp') {
		const brand = ascii(8, 12);
		if (['avif', 'avis'].includes(brand)) return 'image/avif';
		if (['heic', 'heix'].includes(brand)) return 'image/heic';
	}
	return null;
}

/**
 * The declared type comes from the client, so it only counts for SVG, which has no signature to
 * look for. Claiming SVG gains nothing: it is the type served with the most restrictions.
 */
function detectImageType(bytes: Buffer, declaredType: string): string | null {
	const raster = detectRasterType(bytes);
	if (raster) return raster;
	const declared = declaredType.split(';')[0].trim().toLowerCase();
	return bytes.length > 0 && declared === SVG_TYPE ? SVG_TYPE : null;
}

function contentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
	const fallback = filename.replace(/[^\x20-\x7e]|["\\%]/g, '_');
	const encoded = encodeURIComponent(filename).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
	);
	return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Attachments share the app's origin, so one that can run script (SVG, or anything unrecognised)
 * would act as whoever opens its URL. Those are downloaded instead of opened; `<img>` ignores the
 * disposition, so SVGs still show in notes. The type is worked out again here, not read from the
 * database, because older versions stored whatever the client declared.
 */
export async function attachmentResponse(
	attachment: typeof attachments.$inferSelect,
	{ thumbnail, cacheControl }: { thumbnail: boolean; cacheControl: string }
): Promise<Response> {
	const path = (thumbnail && attachment.thumbnailPath) || attachment.path;
	const buffer = await readFile(path);
	const type = detectImageType(buffer, attachment.mimeType);
	const disposition = type && type !== SVG_TYPE ? 'inline' : 'attachment';

	return new Response(buffer, {
		headers: {
			'Content-Type': type ?? 'application/octet-stream',
			'X-Content-Type-Options': 'nosniff',
			'Content-Disposition': contentDisposition(disposition, attachment.filename),
			'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
			'Cache-Control': cacheControl
		}
	});
}

/** Throws UnsupportedImageError when the file is not an image, whatever type it declares. */
export async function saveAttachment(
	db: Db,
	noteId: string,
	file: File,
	userId: number,
	thumbnail?: File | Blob | null
): Promise<typeof attachments.$inferSelect> {
	const buffer = Buffer.from(await file.arrayBuffer());
	const mimeType = detectImageType(buffer, file.type);
	if (!mimeType) throw new UnsupportedImageError();

	const id = uuidv4();
	const ext = file.name.split('.').pop() || 'bin';
	const filename = `${id}.${ext}`;
	const filePath = join(ATTACHMENTS_DIR, filename);

	await writeFile(filePath, buffer);

	// The client sends an SVG as its own thumbnail. Without a stored one, the full image is served.
	let thumbnailPath: string | null = null;
	if (thumbnail && thumbnail.size <= MAX_ATTACHMENT_BYTES) {
		const thumbBuffer = Buffer.from(await thumbnail.arrayBuffer());
		if (detectRasterType(thumbBuffer)) {
			thumbnailPath = join(ATTACHMENTS_DIR, `${id}_thumb.webp`);
			await writeFile(thumbnailPath, thumbBuffer);
		}
	}

	const [attachment] = await db
		.insert(attachments)
		.values({
			id,
			userId,
			noteId,
			filename: file.name,
			mimeType,
			size: file.size,
			path: filePath,
			thumbnailPath,
			createdAt: new Date()
		})
		.returning();

	return attachment;
}

/**
 * Batch fetch attachments for multiple notes in a single query.
 * Returns a Map of noteId → Attachment[].
 */
export function fetchAttachmentsForNotes(db: Db, noteIds: string[]): Map<string, Attachment[]> {
	if (noteIds.length === 0) return new Map();

	const rows = db
		.select()
		.from(attachments)
		.where(inArray(attachments.noteId, noteIds))
		.all();

	const map = new Map<string, Attachment[]>();
	for (const row of rows) {
		const existing = map.get(row.noteId);
		if (existing) {
			existing.push(row as Attachment);
		} else {
			map.set(row.noteId, [row as Attachment]);
		}
	}
	return map;
}

export async function getAttachment(db: Db, id: string, noteId: string) {
	return db
		.select()
		.from(attachments)
		.where(and(eq(attachments.id, id), eq(attachments.noteId, noteId)))
		.get();
}

export async function getAttachmentsByNote(db: Db, noteId: string) {
	return db.select().from(attachments).where(eq(attachments.noteId, noteId));
}

export async function updateAttachment(db: Db, id: string, noteId: string, data: { featured: boolean }) {
	const [updated] = await db
		.update(attachments)
		.set({ featured: data.featured })
		.where(and(eq(attachments.id, id), eq(attachments.noteId, noteId)))
		.returning();
	return updated ?? null;
}

export async function deleteAttachment(db: Db, id: string, noteId: string) {
	const attachment = await getAttachment(db, id, noteId);
	if (attachment) {
		try {
			await unlink(attachment.path);
		} catch {
			// File may already be deleted
		}
		if (attachment.thumbnailPath) {
			try {
				await unlink(attachment.thumbnailPath);
			} catch {
				// Thumbnail may already be deleted
			}
		}
		await db.delete(attachments).where(and(eq(attachments.id, id), eq(attachments.noteId, noteId)));
	}
}
