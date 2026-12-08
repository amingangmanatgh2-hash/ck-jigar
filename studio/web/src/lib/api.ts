/** One fetch wrapper: cookies, CSRF, JSON, typed errors, and a single place to see every endpoint the UI uses. */

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let csrfToken = '';

export const setCsrf = (value: string | null): void => {
  csrfToken = value ?? '';
};

export const getCsrf = (): string => csrfToken;

const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (csrfToken && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = csrfToken;
  let response: Response;
  try {
    response = await fetch(path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError('network unreachable', 0, 'network');
  }
  const text = await response.text();
  let payload: any = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text.slice(0, 300) };
    }
  }
  if (!response.ok) {
    const message = payload?.error ?? payload?.message ?? `HTTP ${response.status}`;
    throw new ApiError(typeof message === 'string' ? message : JSON.stringify(message), response.status, payload?.code ?? 'error');
  }
  return payload as T;
};

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
};

/* ------------------------------------------------------------------ shapes the UI needs */

export type FieldSpec = {
  key: string;
  label: string;
  type: 'string' | 'text' | 'number' | 'port' | 'boolean' | 'enum' | 'list' | 'rows' | 'group';
  required?: boolean;
  default?: unknown;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  min?: number;
  max?: number;
  pattern?: string;
  fields?: FieldSpec[];
  itemLabel?: string;
  visibleWhen?: { key: string; equals?: unknown; truthy?: boolean };
};

export type FormatEntry = {
  id: string;
  label: string;
  kind: 'data' | 'generator';
  language: string;
  group: 'data' | 'infra' | 'cloudflare' | 'docs';
  description: string;
  fields?: FieldSpec[];
};

export type Finding = { id: string; level: 'error' | 'warning' | 'info' | 'security'; message: string; detail?: string; fix?: string; line?: number };

export type Report = {
  ok: boolean;
  format: string;
  syntax: { ok: boolean; error?: string; line?: number; warnings?: string[] };
  findings: Finding[];
  counts: { error: number; warning: number; info: number; security: number };
  score: number;
  summary: string;
};

export type User = { id: number; email: string; name: string; role: 'owner' | 'admin' | 'member'; created_at: number; last_login_at: number | null };
export type Settings = { theme: { preset?: string; accent?: string }; lang: 'fa' | 'en'; density: string; sidebar: string; widgets: string[] };

export type Configuration = { id: number; name: string; format: string; body: string; source: string; created_at: number; updated_at: number; schema?: unknown; versions?: { version: number; message: string; created_at: number }[] };
export type Template = { id: number; slug: string; name: string; description: string; category: string; tags: string[]; format: string; downloads: number };
export type Profile = { id: number; name: string; kind: string; category: string; body: string; updated_at: number; secrets?: number; redactions?: number };
export type Automation = {
  id: number;
  name: string;
  trigger: string;
  cron: string;
  enabled: number;
  actions: { type: string; [key: string]: unknown }[];
  description: string;
  validCron: boolean | null;
  nextRuns: string[];
  webhookSecret: string | null;
  runs: { id: number; status: string; started_at: number; finished_at: number | null }[];
  last_run_at: number | null;
};
export type Stats = {
  stats: Record<string, number>;
  formats: { total: number; data: number; generators: number };
  recent: { configurations: { id: number; name: string; format: string; updated_at: number }[]; runs: { id: number; status: string; started_at: number; name: string }[] };
  runtime: { ai: boolean; kv: boolean; r2: boolean; version: string; environment: string; time: number };
};
