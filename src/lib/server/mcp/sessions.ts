import type { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

/**
 * Open MCP sessions. A session acts as the user it was opened for, so knowing its ID is not enough
 * to use it: it only answers to the same user and the same credential.
 */
export type McpSessionOwner = {
	userId: number;
	/** null when the session was opened with a browser login */
	apiKeyId: string | null;
};

type McpSession = { transport: WebStandardStreamableHTTPServerTransport; owner: McpSessionOwner };

const sessions = new Map<string, McpSession>();

export function addMcpSession(
	id: string,
	transport: WebStandardStreamableHTTPServerTransport,
	owner: McpSessionOwner
): void {
	sessions.set(id, { transport, owner });
}

export function removeMcpSession(id: string): void {
	sessions.delete(id);
}

/** The session's transport, or undefined if it doesn't exist or belongs to someone else */
export function findMcpSession(
	id: string,
	caller: McpSessionOwner
): WebStandardStreamableHTTPServerTransport | undefined {
	const session = sessions.get(id);
	if (!session) return undefined;
	const { userId, apiKeyId } = session.owner;
	return userId === caller.userId && apiKeyId === caller.apiKeyId ? session.transport : undefined;
}

/** End every session of a user, or of one API key, including its open event streams */
export function closeMcpSessions(owner: { userId: number } | { apiKeyId: string }): void {
	for (const [id, session] of sessions) {
		const matches =
			'userId' in owner
				? session.owner.userId === owner.userId
				: session.owner.apiKeyId === owner.apiKeyId;
		if (!matches) continue;
		sessions.delete(id);
		session.transport.close().catch(() => {});
	}
}
