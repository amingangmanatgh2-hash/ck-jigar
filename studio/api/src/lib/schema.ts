/**
 * Custom schemas for the visual builder.
 *
 * A user can describe their own configuration (fields, nesting, arrays, rules) and the studio draws exactly the same
 * form, validation and preview it offers for the built-in generators. Stored as JSON in `projects.schema_json`.
 */
import type { Issue } from './generators';

export type ScalarType = 'string' | 'text' | 'number' | 'boolean' | 'enum';
export type BuilderField = {
  id: string;
  key: string;
  label: string;
  type: ScalarType | 'array' | 'object';
  required?: boolean;
  default?: unknown;
  placeholder?: string;
  help?: string;
  options?: string[];
  pattern?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  itemType?: 'string' | 'number';
  fields?: BuilderField[];
  visibleWhen?: { key: string; equals?: unknown; truthy?: boolean };
};

export type BuilderSchema = {
  id?: string;
  name: string;
  description?: string;
  fields: BuilderField[];
};

export const FIELD_TYPES: ScalarType[] = ['string', 'text', 'number', 'boolean', 'enum'];
const ALL_TYPES = [...FIELD_TYPES, 'array', 'object'] as const;

const asFields = (value: unknown): BuilderField[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is BuilderField => !!entry && typeof entry === 'object' && typeof (entry as BuilderField).key === 'string')
    : [];

/** Ensure a schema that came from the network is shaped like one, before we trust it. */
export function parseSchema(input: unknown): { ok: true; schema: BuilderSchema } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'schema must be an object' };
  const raw = input as Record<string, unknown>;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return { ok: false, error: 'schema.name is required' };
  const fields = asFields(raw.fields);
  if (!fields.length) return { ok: false, error: 'schema.fields must contain at least one field' };
  const seen = new Set<string>();
  const walk = (list: BuilderField[], path: string): string | null => {
    for (const field of list) {
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(field.key)) return `${path}${field.key}: invalid field key`;
      if (seen.has(field.key)) return `${path}${field.key}: duplicate field key`;
      seen.add(field.key);
      if (!ALL_TYPES.includes(field.type)) return `${path}${field.key}: unknown type ${String(field.type)}`;
      if ((field.type === 'object' || field.type === 'array') && field.fields?.length) {
        const nested = walk(field.fields, `${path}${field.key}.`);
        if (nested) return nested;
      }
      if (field.pattern) {
        try {
          new RegExp(field.pattern);
        } catch {
          return `${path}${field.key}: pattern is not a valid regular expression`;
        }
      }
    }
    return null;
  };
  const problem = walk(fields, '');
  if (problem) return { ok: false, error: problem };
  return {
    ok: true,
    schema: {
      id: typeof raw.id === 'string' ? raw.id : undefined,
      name: raw.name.trim(),
      description: typeof raw.description === 'string' ? raw.description : undefined,
      fields,
    },
  };
}

export function isVisible(field: BuilderField, value: Record<string, unknown>): boolean {
  const rule = field.visibleWhen;
  if (!rule) return true;
  const other = value[rule.key];
  if (rule.truthy) return Boolean(other);
  return JSON.stringify(other) === JSON.stringify(rule.equals);
}

/** Fill a form from a schema's defaults (recursively). */
export function defaultsFrom(fields: BuilderField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.default !== undefined) out[field.key] = field.default;
    else if (field.type === 'boolean') out[field.key] = false;
    else if (field.type === 'number') out[field.key] = undefined;
    else if (field.type === 'array') out[field.key] = [];
    else if (field.type === 'object') out[field.key] = field.fields?.length ? defaultsFrom(field.fields) : {};
    else out[field.key] = '';
  }
  return out;
}

/** Validate a value against a builder schema. */
export function validateValue(fields: BuilderField[], value: Record<string, unknown>, path = ''): Issue[] {
  const issues: Issue[] = [];
  for (const field of fields) {
    if (!isVisible(field, value)) continue;
    const at = `${path}${field.key}`;
    const raw = value?.[field.key];

    if (field.type === 'object') {
      const nested = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      if (field.required && (!raw || typeof raw !== 'object')) {
        issues.push({ path: at, message: `${field.label} is required`, level: 'error' });
        continue;
      }
      issues.push(...validateValue(field.fields ?? [], nested, `${at}.`));
      continue;
    }

    if (field.type === 'array') {
      if (!Array.isArray(raw) || raw.length === 0) {
        if (field.required) issues.push({ path: at, message: `${field.label} needs at least one entry`, level: 'error' });
        continue;
      }
      raw.forEach((entry, index) => {
        if (field.itemType === 'number' && !Number.isFinite(Number(entry))) {
          issues.push({ path: `${at}[${index}]`, message: `${field.label}: entry ${index + 1} must be a number`, level: 'error' });
        }
        if (field.fields?.length && entry && typeof entry === 'object') {
          issues.push(...validateValue(field.fields, entry as Record<string, unknown>, `${at}[${index}].`));
        }
      });
      continue;
    }

    const empty = raw === undefined || raw === null || raw === '';
    if (empty) {
      if (field.required) issues.push({ path: at, message: `${field.label} is required`, level: 'error' });
      continue;
    }

    if (field.type === 'number') {
      const numeric = Number(raw);
      if (!Number.isFinite(numeric)) {
        issues.push({ path: at, message: `${field.label} must be a number`, level: 'error' });
        continue;
      }
      if (field.min !== undefined && numeric < field.min) issues.push({ path: at, message: `${field.label} must be at least ${field.min}`, level: 'error' });
      if (field.max !== undefined && numeric > field.max) issues.push({ path: at, message: `${field.label} must be at most ${field.max}`, level: 'error' });
      continue;
    }

    if (field.type === 'boolean') continue;

    const text = String(raw);
    if (field.maxLength && text.length > field.maxLength) {
      issues.push({ path: at, message: `${field.label} is longer than ${field.maxLength} characters`, level: 'error' });
    }
    if (field.type === 'enum' && field.options?.length && !field.options.includes(text)) {
      issues.push({ path: at, message: `${field.label} must be one of: ${field.options.join(', ')}`, level: 'error' });
    }
    if (field.pattern && !new RegExp(field.pattern).test(text)) {
      issues.push({ path: at, message: `${field.label} does not match ${field.pattern}`, level: 'error' });
    }
  }
  return issues;
}

/** A schema-driven example document — used for the preview and the "what will this look like" panel. */
export function exampleFrom(fields: BuilderField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.default !== undefined) {
      out[field.key] = field.default;
      continue;
    }
    switch (field.type) {
      case 'number':
        out[field.key] = field.min ?? 1;
        break;
      case 'boolean':
        out[field.key] = false;
        break;
      case 'enum':
        out[field.key] = field.options?.[0] ?? '';
        break;
      case 'array':
        out[field.key] = field.itemType === 'number' ? [1] : [''];
        break;
      case 'object':
        out[field.key] = exampleFrom(field.fields ?? []);
        break;
      default:
        out[field.key] = field.placeholder ?? '';
    }
  }
  return out;
}

/** A field spec the generic builder UI can render, derived from a schema field. */
export const builderFieldCount = (fields: BuilderField[]): number =>
  fields.reduce((total, field) => total + 1 + (field.fields ? builderFieldCount(field.fields) : 0), 0);
