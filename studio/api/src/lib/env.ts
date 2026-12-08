/** Bindings and context types shared by every route. */
import type { Variables } from './auth';

export type AiBinding = { run: (model: string, input: unknown) => Promise<unknown> };

export type Bindings = {
  DB: D1Database;
  CACHE?: KVNamespace;
  FILES?: R2Bucket;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  AI?: AiBinding;
  /** preferred: the AES key for stored Cloudflare tokens (a Worker secret) */
  STUDIO_KEY?: string;
  /** comma-separated extra origins allowed to call the API (the dev server, a custom domain) */
  ALLOWED_ORIGINS?: string;
  ENVIRONMENT?: string;
  VERSION?: string;
};

export type AppEnv = { Bindings: Bindings; Variables: Variables };
