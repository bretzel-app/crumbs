import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { getSharedNote } from '#lib/server/shares-service.js';
import { getAttachment, attachmentResponse } from '#lib/server/attachments.js';
import { checkIpRateLimit } from '#lib/server/ip-rate-limit.js';
import { db } from '#lib/server/db/index.js';

export const GET: RequestHandler = async ({ params, url, getClientAddress }) => {
	const ip = getClientAddress();
	if (!checkIpRateLimit(ip)) {
		throw error(429, 'Too many requests');
	}

	const data = getSharedNote(db, params.token);
	if (!data) {
		throw error(404, 'Not found');
	}

	const attachment = await getAttachment(db, params.attachmentId, data.noteId);
	if (!attachment) {
		throw error(404, 'Attachment not found');
	}

	try {
		return await attachmentResponse(attachment, {
			thumbnail: url.searchParams.get('thumb') === '1',
			cacheControl: 'public, max-age=3600'
		});
	} catch {
		throw error(404, 'Attachment not found');
	}
};
