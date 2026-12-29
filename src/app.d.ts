/// <reference types="@unplugin-pwa/core/info" />
/// <reference types="@unplugin-pwa/core/vanillajs" />

// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		interface Locals {
			user: {
				id: number;
				email: string;
				displayName: string;
				role: 'admin' | 'user';
			} | null;
			/** The API key that authenticated this request; null for browser sessions */
			apiKey: { id: string; scope: 'full' | 'mcp' } | null;
		}
		// interface PageData {}
		interface PageState {
			noteEditorOpen?: boolean;
		}
		interface Platform {
			// Set by adapter-node in production; absent under `vite dev` / `vite preview`
			req?: import('node:http').IncomingMessage;
		}
	}
}

export {};
