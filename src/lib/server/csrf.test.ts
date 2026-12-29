import { describe, it, expect } from 'vitest';
import { isCrossSiteRequest } from './csrf.js';

const SELF = 'https://notes.example.com';

function check(method: string, headers: Record<string, string>) {
	return isCrossSiteRequest(new Request(`${SELF}/api/notes`, { method, headers }), SELF);
}

describe('cross-site request check', () => {
	it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses a %s another site can send without a preflight', (method) => {
		const origin = 'https://evil.example';
		expect(check(method, { origin })).toBe(true);
		for (const type of [
			'multipart/form-data; boundary=x',
			'application/x-www-form-urlencoded',
			'text/plain;charset=UTF-8',
			'TEXT/PLAIN',
			'text/ping'
		]) {
			expect(check(method, { origin, 'content-type': type }), type).toBe(true);
		}
	});

	it('refuses a request that does not say where it comes from', () => {
		expect(check('DELETE', {})).toBe(true);
		expect(check('POST', { origin: 'null' })).toBe(true);
	});

	it('accepts the app itself', () => {
		expect(check('DELETE', { origin: SELF })).toBe(false);
		expect(check('POST', { origin: SELF, 'content-type': 'multipart/form-data; boundary=x' })).toBe(false);
	});

	it('leaves requests that need a preflight to CORS', () => {
		expect(check('POST', { 'content-type': 'application/json' })).toBe(false);
		expect(check('POST', { origin: 'https://evil.example', 'content-type': 'application/json' })).toBe(false);
	});

	it('ignores requests that change nothing', () => {
		expect(check('GET', { origin: 'https://evil.example' })).toBe(false);
		expect(check('HEAD', {})).toBe(false);
	});

	it('accepts API clients, which send neither an origin nor a content type', () => {
		expect(check('DELETE', { authorization: 'Bearer crumbs_abc' })).toBe(false);
		expect(check('POST', { authorization: 'Bearer crumbs_abc' })).toBe(false);
	});

	it('does not take other credentials for an API key', () => {
		// Browsers resend Basic credentials (a reverse proxy login) on their own, cross-site included
		expect(check('DELETE', { authorization: 'Basic dXNlcjpwYXNz' })).toBe(true);
	});
});
