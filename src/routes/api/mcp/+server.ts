import type { RequestHandler } from './$types.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createMcpServer } from '#lib/server/mcp/server.js';
import {
	addMcpSession,
	findMcpSession,
	removeMcpSession,
	type McpSessionOwner
} from '#lib/server/mcp/sessions.js';
import { getUserId } from '#lib/server/api-utils.js';

function getCaller(event: { locals: App.Locals }): McpSessionOwner {
	return { userId: getUserId(event), apiKeyId: event.locals.apiKey?.id ?? null };
}

function errorResponse(status: number, code: number, message: string): Response {
	return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

/** Hand the request to its session, if the caller owns it */
function continueSession(
	request: Request,
	caller: McpSessionOwner,
	options?: { parsedBody: unknown }
): Response | Promise<Response> {
	const sessionId = request.headers.get('mcp-session-id');
	if (!sessionId) return errorResponse(400, -32000, 'Invalid session');

	// 404 tells the client to start a new session, for instance after a restart. Someone else's
	// session gets the same answer, so it doesn't reveal that the ID exists.
	const transport = findMcpSession(sessionId, caller);
	if (!transport) return errorResponse(404, -32001, 'Session not found');

	return transport.handleRequest(request, options);
}

export const POST: RequestHandler = async ({ request, ...event }) => {
	const caller = getCaller(event);
	const body = await request.json();

	if (request.headers.has('mcp-session-id') || !isInitializeRequest(body)) {
		return continueSession(request, caller, { parsedBody: body });
	}

	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: () => crypto.randomUUID(),
		enableJsonResponse: true,
		onsessioninitialized: (id) => {
			addMcpSession(id, transport, caller);
		}
	});

	transport.onclose = () => {
		if (transport.sessionId) removeMcpSession(transport.sessionId);
	};

	const server = createMcpServer(caller.userId, {
		allowPermanentDelete: !event.locals.apiKey || event.locals.apiKey.scope === 'full'
	});
	await server.connect(transport);

	return transport.handleRequest(request, { parsedBody: body });
};

export const GET: RequestHandler = async ({ request, ...event }) =>
	continueSession(request, getCaller(event));

export const DELETE: RequestHandler = async ({ request, ...event }) =>
	continueSession(request, getCaller(event));
