/**
 * Data formats: everything that can be read into a JavaScript value and written back out.
 *
 * The panel treats one plain object as the canonical model; a "configuration" is that object in some syntax.
 * Parsing is strict (a broken file says where), serialising is deterministic (same object → same text).
 */
import JSON5 from 'json5';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { locateJsonProblem } from './json-locate';

export type DataFormatId =
  | 'json'
  | 'json5'
  | 'jsonc'
  | 'yaml'
  | 'toml'
  | 'ini'
  | 'env'
  | 'properties'
  | 'csv'
  | 'xml';

export type Parsed = { ok: true; value: unknown; warnings: string[] } | { ok: false; error: string; line?: number };

const XML_OPTIONS = {
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: true,
  trimValues: true,
};

/** `//` and `/* *\/` comments and trailing commas — what a `.jsonc` file allows. */
export function stripJsonComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (inString) {
      out += char;
      if (char === '\\') out += text[++i] ?? '';
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (char === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += char;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

/** Key/value lines: INI, .env, Java properties. */
function parseKeyValues(text: string, opts: { sections: boolean; comment: string[] }): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let target = root;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || opts.comment.some((marker) => line.startsWith(marker))) continue;
    if (opts.sections && /^\[.+\]$/.test(line)) {
      const name = line.slice(1, -1).trim();
      target = (root[name] as Record<string, unknown>) ?? {};
      root[name] = target;
      continue;
    }
    const separator = line.search(/[=:]/);
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    target[key] = coerce(value);
  }
  return root;
}

/** Numbers and booleans are read as such, everything else stays a string. */
function coerce(value: string): unknown {
  if (value === '') return '';
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value) && value.length < 16) return Number(value);
  return value;
}

function serializeKeyValues(value: unknown, opts: { sections: boolean }): string {
  const object = (value ?? {}) as Record<string, unknown>;
  const lines: string[] = [];
  for (const [key, entry] of Object.entries(object)) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && opts.sections) {
      lines.push(`[${key}]`);
      for (const [innerKey, innerValue] of Object.entries(entry as Record<string, unknown>)) {
        lines.push(`${innerKey}=${formatScalar(innerValue)}`);
      }
      lines.push('');
    } else {
      lines.push(`${key}=${formatScalar(entry)}`);
    }
  }
  return `${lines.join('\n').trim()}\n`;
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** CSV with a header row → `{ columns, rows }`, the shape every table view understands. */
export function parseCsv(text: string): { columns: string[]; rows: Record<string, string>[] } {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length === 0) return { columns: [], rows: [] };
  const split = (line: string): string[] => {
    const out: string[] = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (quoted) {
        if (char === '"' && line[i + 1] === '"') {
          current += '"';
          i++;
        } else if (char === '"') quoted = false;
        else current += char;
      } else if (char === '"') quoted = true;
      else if (char === ',') {
        out.push(current);
        current = '';
      } else current += char;
    }
    out.push(current);
    return out.map((cell) => cell.trim());
  };
  const columns = split(lines[0]);
  const rows = lines.slice(1).map((line) => {
    const cells = split(line);
    const row: Record<string, string> = {};
    columns.forEach((column, index) => (row[column] = cells[index] ?? ''));
    return row;
  });
  return { columns, rows };
}

export function serializeCsv(value: unknown): string {
  const table = value as { columns?: string[]; rows?: Record<string, any>[] } | Record<string, any>[];
  const rows: Record<string, any>[] = Array.isArray(table) ? table : (table?.rows ?? []);
  const columns = Array.isArray(table) ? Object.keys(rows[0] ?? {}) : (table?.columns ?? Object.keys(rows[0] ?? {}));
  if (columns.length === 0) return '';
  const escape = (cell: unknown) => {
    const text = cell === null || cell === undefined ? '' : String(cell);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [columns.join(','), ...rows.map((row) => columns.map((column) => escape(row[column])).join(','))].join('\n');
}

export function parseData(format: DataFormatId, text: string): Parsed {
  const source = text ?? '';
  if (!source.trim()) return { ok: true, value: {}, warnings: ['the document is empty'] };
  try {
    switch (format) {
      case 'json': {
        try {
          return { ok: true, value: JSON.parse(source), warnings: [] };
        } catch (error) {
          // V8 reports an offset, not a line: turn it into one the editor can jump to
          const message = error instanceof Error ? error.message : String(error);
          const position = /position (\d+)/i.exec(message);
          const located = locateJsonProblem(source);
          const offset = position ? Number(position[1]) : located?.offset ?? null;
          const line = offset !== null ? source.slice(0, offset).split('\n').length : located?.line;
          const detail = located ? `${located.message} (line ${located.line}, column ${located.column})` : message;
          return { ok: false, error: detail, line };
        }
      }
      case 'json5':
        return { ok: true, value: JSON5.parse(source), warnings: [] };
      case 'jsonc': {
        const cleaned = stripJsonComments(source);
        try {
          return { ok: true, value: JSON.parse(cleaned), warnings: [] };
        } catch {
          const located = locateJsonProblem(cleaned);
          return { ok: false, error: located ? `${located.message} (line ${located.line}, column ${located.column})` : 'invalid JSON with comments', line: located?.line };
        }
      }
      case 'yaml': {
        const value = parseYaml(source, { prettyErrors: false });
        return { ok: true, value: value ?? {}, warnings: [] };
      }
      case 'toml':
        return { ok: true, value: parseToml(source), warnings: [] };
      case 'ini':
        return { ok: true, value: parseKeyValues(source, { sections: true, comment: ['#', ';'] }), warnings: [] };
      case 'env':
        return { ok: true, value: parseKeyValues(source, { sections: false, comment: ['#'] }), warnings: [] };
      case 'properties':
        return { ok: true, value: parseKeyValues(source, { sections: false, comment: ['#', '!'] }), warnings: [] };
      case 'csv':
        return { ok: true, value: parseCsv(source), warnings: [] };
      case 'xml': {
        const parsed = new XMLParser(XML_OPTIONS).parse(source) as Record<string, unknown>;
        const keys = Object.keys(parsed);
        const root = keys.length === 1 ? parsed[keys[0]] : parsed;
        return { ok: true, value: (root ?? {}) as unknown, warnings: keys.length === 1 ? [`root element: ${keys[0]}`] : [] };
      }
      default:
        return { ok: false, error: `unknown data format: ${format}` };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lineMatch = /line (\d+)/i.exec(message);
    return { ok: false, error: message, line: lineMatch ? Number(lineMatch[1]) : undefined };
  }
}

export function serializeData(format: DataFormatId, value: unknown, options: { rootName?: string } = {}): string {
  switch (format) {
    case 'json':
      return `${JSON.stringify(value, null, 2)}\n`;
    case 'json5':
      return `${JSON5.stringify(value, null, 2)}\n`;
    case 'jsonc':
      return `${JSON.stringify(value, null, 2).replace(/^(\s*)"([^"]+)":/gm, '$1"$2":')}\n`;
    case 'yaml':
      return stringifyYaml(value, { lineWidth: 0 });
    case 'toml':
      return stringifyToml((value ?? {}) as Record<string, unknown>);
    case 'ini':
      return serializeKeyValues(value, { sections: true });
    case 'env':
      return serializeKeyValues(value, { sections: false });
    case 'properties':
      return serializeKeyValues(value, { sections: false });
    case 'csv':
      return serializeCsv(value);
    case 'xml': {
      const rootName = options.rootName ?? 'configuration';
      const builder = new XMLBuilder({ ...XML_OPTIONS, format: true, suppressEmptyNode: true });
      return `${builder.build({ [rootName]: value })}\n`;
    }
    default:
      throw new Error(`unknown data format: ${format}`);
  }
}

export const DATA_FORMATS: { id: DataFormatId; label: string; language: string; note: string }[] = [
  { id: 'json', label: 'JSON', language: 'json', note: 'the strictest; what the API speaks' },
  { id: 'json5', label: 'JSON5', language: 'json', note: 'comments, trailing commas, single quotes' },
  { id: 'jsonc', label: 'JSONC', language: 'json', note: 'JSON with comments — wrangler, VS Code' },
  { id: 'yaml', label: 'YAML', language: 'yaml', note: 'Kubernetes, GitHub Actions, CI' },
  { id: 'toml', label: 'TOML', language: 'ini', note: "Terraform-adjacent, Cargo, Cloudflare's older configs" },
  { id: 'ini', label: 'INI', language: 'ini', note: 'sections and keys' },
  { id: 'env', label: '.env', language: 'ini', note: 'KEY=value, one per line' },
  { id: 'properties', label: 'Properties', language: 'ini', note: 'Java-style key/value' },
  { id: 'csv', label: 'CSV', language: 'plaintext', note: 'tables, with a header row' },
  { id: 'xml', label: 'XML', language: 'xml', note: 'attributes become @name' },
];
