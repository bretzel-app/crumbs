const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Content types a page on another site can send without a CORS preflight */
const NO_PREFLIGHT_TYPES = new Set([
	'application/x-www-form-urlencoded',
	'multipart/form-data',
	'text/plain',
	'text/ping'
]);

/**
 * Whether a request could have been forged by a page on another site.
 *
 * This is SvelteKit 3's built-in check with one exception, for API keys. The built-in one refuses
 * any POST/PUT/PATCH/DELETE that has neither a content type nor our own origin, which is exactly
 * what API clients send: a scripted `DELETE /api/notes/…`, or an MCP client ending its session.
 * It runs before the `handle` hook and can't be narrowed, so vite.config.ts turns it off and
 * hooks.server.ts calls this instead.
 *
 * A key is safe to exempt: browsers never attach a bearer token on their own, and a page that
 * tries to needs a preflight, which Crumbs doesn't answer.
 */
export function isCrossSiteRequest(request: Request, ownOrigin: string): boolean {
	if (!MUTATING_METHODS.has(request.method)) return false;
	if (request.headers.get('authorization')?.startsWith('Bearer ')) return false;

	const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
	if (contentType && !NO_PREFLIGHT_TYPES.has(contentType)) return false;

	return request.headers.get('origin') !== ownOrigin;
}
