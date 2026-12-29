import { describe, it, expect, vi } from 'vitest';
import { isRedirect } from '@sveltejs/kit';

// The OAuth clients are built from the environment, so configure them before they are imported
vi.hoisted(() => {
	process.env.ORIGIN = 'https://notes.example.com';
	for (const name of ['GOOGLE', 'GITHUB', 'OIDC']) {
		process.env[`AUTH_${name}_CLIENT_ID`] = 'client-id';
		process.env[`AUTH_${name}_CLIENT_SECRET`] = 'client-secret';
	}
	process.env.AUTH_OIDC_ISSUER = 'https://idp.example.com';
});

import { GET } from './+server.js';

vi.stubGlobal('fetch', async () =>
	Response.json({
		authorization_endpoint: 'https://idp.example.com/authorize',
		token_endpoint: 'https://idp.example.com/token',
		userinfo_endpoint: 'https://idp.example.com/userinfo'
	})
);

async function startLogin(provider: string) {
	const event = { params: { provider }, cookies: { set: () => {} } };
	try {
		await GET(event as unknown as Parameters<typeof GET>[0]);
	} catch (thrown) {
		if (isRedirect(thrown)) return thrown;
		throw thrown;
	}
	throw new Error('expected a redirect');
}

describe('starting an OAuth login', () => {
	it.each([
		['google', 'https://accounts.google.com'],
		['github', 'https://github.com'],
		['oidc', 'https://idp.example.com']
	])('sends the user to the %s sign-in page', async (provider, origin) => {
		const { status, location } = await startLogin(provider);
		expect(status).toBe(302);
		expect(new URL(location).origin).toBe(origin);
	});
});
