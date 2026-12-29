import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import {
	saveAttachment,
	getAttachmentsByNote,
	getAttachment,
	deleteAttachment,
	updateAttachment,
	attachmentResponse,
	MAX_ATTACHMENT_BYTES,
	UnsupportedImageError
} from '#lib/server/attachments.js';
import { db } from '#lib/server/db/index.js';
import { getUserId, requireNoteAccess } from '#lib/server/api-utils.js';

export const GET: RequestHandler = async ({ params, url, ...event }) => {
	const userId = getUserId(event);
	requireNoteAccess(db, params.id, userId);

	const attachmentId = url.searchParams.get('attachmentId');

	if (attachmentId) {
		const attachment = await getAttachment(db, attachmentId, params.id);
		if (!attachment) throw error(404, 'Attachment not found');

		return attachmentResponse(attachment, {
			thumbnail: url.searchParams.get('thumb') === '1',
			cacheControl: 'public, max-age=31536000, immutable'
		});
	}

	const list = await getAttachmentsByNote(db, params.id);
	return Response.json(list);
};

export const POST: RequestHandler = async ({ params, request, ...event }) => {
	const userId = getUserId(event);
	requireNoteAccess(db, params.id, userId);

	const formData = await request.formData();
	const file = formData.get('file');

	if (!(file instanceof File)) {
		throw error(400, 'No file provided');
	}

	if (file.size > MAX_ATTACHMENT_BYTES) {
		throw error(400, 'File too large (max 10MB)');
	}

	const thumbnail = formData.get('thumbnail');
	try {
		const attachment = await saveAttachment(
			db,
			params.id,
			file,
			userId,
			thumbnail instanceof File ? thumbnail : null
		);
		return Response.json(attachment, { status: 201 });
	} catch (err) {
		if (err instanceof UnsupportedImageError) throw error(400, err.message);
		throw err;
	}
};

export const PATCH: RequestHandler = async ({ params, url, request, ...event }) => {
	const userId = getUserId(event);
	requireNoteAccess(db, params.id, userId);

	const attachmentId = url.searchParams.get('attachmentId');
	if (!attachmentId) throw error(400, 'attachmentId required');

	const body = await request.json();
	if (typeof body.featured !== 'boolean') throw error(400, 'featured (boolean) required');

	const updated = await updateAttachment(db, attachmentId, params.id, { featured: body.featured });
	if (!updated) throw error(404, 'Attachment not found');

	return Response.json(updated);
};

export const DELETE: RequestHandler = async ({ params, url, ...event }) => {
	const userId = getUserId(event);
	requireNoteAccess(db, params.id, userId);

	const attachmentId = url.searchParams.get('attachmentId');
	if (!attachmentId) throw error(400, 'attachmentId required');

	await deleteAttachment(db, attachmentId, params.id);
	return Response.json({ success: true });
};
