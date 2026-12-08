/**
 * One registry for every format the studio understands: 10 data syntaxes and 18 infrastructure generators.
 *
 * The registry is the contract the API and the UI share. A format is either "data" (text ↔ value) or a "generator"
 * (a typed input object → text), and both kinds are addressable by the same id from `/api/formats`.
 */
import { DATA_FORMATS, parseData, serializeData, type DataFormatId } from './formats-data';
import { GENERATORS, generatorById, normalize, type FieldSpec, type Generator, type Issue } from './generators';

export type FormatEntry = {
  id: string;
  label: string;
  kind: 'data' | 'generator';
  language: string;
  group: 'data' | 'infra' | 'cloudflare' | 'docs';
  description: string;
  fields?: FieldSpec[];
};

const DATA_NOTES: Record<string, string> = Object.fromEntries(DATA_FORMATS.map((format) => [format.id, format.note]));

export const FORMATS: FormatEntry[] = [
  ...DATA_FORMATS.map<FormatEntry>((format) => ({
    id: format.id,
    label: format.label,
    kind: 'data',
    language: format.language,
    group: 'data',
    description: DATA_NOTES[format.id] ?? '',
  })),
  ...GENERATORS.map<FormatEntry>((generator) => ({
    id: generator.id,
    label: generator.label,
    kind: 'generator',
    language: generator.language,
    group: generator.group,
    description: generator.description,
    fields: generator.fields,
  })),
];

export const formatById = (id: string): FormatEntry | undefined => FORMATS.find((format) => format.id === id);
export const dataFormat = (id: string): DataFormatId | null =>
  DATA_FORMATS.some((format) => format.id === id) ? (id as DataFormatId) : null;
export const generatorFormat = (id: string): Generator | undefined => generatorById(id);

export type TransformResult =
  | { ok: true; text: string; from: string; to: string; warnings: string[]; issues: Issue[] }
  | { ok: false; error: string; from: string; to: string };

const parseSource = (id: string, text: string): { ok: true; value: unknown; warnings: string[] } | { ok: false; error: string } => {
  const data = dataFormat(id);
  if (!data) return { ok: false, error: `"${id}" is not a data format; it is generated from a form` };
  const parsed = parseData(data, text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return { ok: true, value: parsed.value, warnings: parsed.warnings };
};

/**
 * Convert a document between formats.
 *
 * data → data        parse then re-serialise (the ordinary "convert" case)
 * data → generator   the parsed object becomes the generator input (JSON → nginx, JSON → wrangler, …)
 * generator → data   the generated text is parsed when its language is a data syntax, otherwise refused honestly
 */
export function transform(from: string, to: string, text: string): TransformResult {
  if (!formatById(from)) return { ok: false, error: `unknown source format "${from}"`, from, to };
  if (!formatById(to)) return { ok: false, error: `unknown target format "${to}"`, from, to };

  const target = formatById(to)!;

  if (dataFormat(from)) {
    const source = parseSource(from, text);
    if (!source.ok) return { ok: false, error: source.error, from, to };
    if (dataFormat(to)) {
      try {
        return { ok: true, text: serializeData(dataFormat(to)!, source.value), from, to, warnings: source.warnings, issues: [] };
      } catch (error) {
        return { ok: false, error: (error as Error).message, from, to };
      }
    }
    if (!source.value || typeof source.value !== 'object' || Array.isArray(source.value)) {
      return { ok: false, error: `generating ${target.label} needs an object with the generator's fields`, from, to };
    }
    const generator = generatorFormat(to)!;
    const { value, issues } = normalize(generator.fields, source.value as Record<string, unknown>);
    const errors = issues.filter((issue) => issue.level === 'error');
    if (errors.length) return { ok: false, error: errors.map((issue) => `${issue.path}: ${issue.message}`).join('; '), from, to };
    return { ok: true, text: generator.generate(value), from, to, warnings: source.warnings, issues };
  }

  // generator → data: only when the generated language is something we can parse back
  const generator = generatorFormat(from)!;
  const parseableTarget = dataFormat(to);
  if (!parseableTarget) return { ok: false, error: `${generator.label} produces ${generator.language}, which cannot be converted to ${target.label}`, from, to };
  const roundTrip = parseData(parseableTarget, text);
  if (!roundTrip.ok) {
    return {
      ok: false,
      error: `${generator.label} output is ${generator.language} — it only parses back as JSON/YAML/TOML/INI when the generator writes one of those`,
      from,
      to,
    };
  }
  try {
    return { ok: true, text: serializeData(parseableTarget, roundTrip.value), from, to, warnings: roundTrip.warnings, issues: [] };
  } catch (error) {
    return { ok: false, error: (error as Error).message, from, to };
  }
}

/** Generate a file from a form value, returning the text plus any issues `normalize` found. */
export function generateFile(id: string, input: Record<string, unknown>): { ok: true; text: string; value: Record<string, unknown>; issues: Issue[] } | { ok: false; error: string; issues: Issue[] } {
  const generator = generatorFormat(id);
  if (!generator) return { ok: false, error: `"${id}" is not a generator`, issues: [] };
  const { value, issues } = normalize(generator.fields, input ?? {});
  const errors = issues.filter((issue) => issue.level === 'error');
  if (errors.length) return { ok: false, error: errors.map((issue) => `${issue.path}: ${issue.message}`).join('; '), issues };
  try {
    return { ok: true, text: generator.generate(value), value, issues };
  } catch (error) {
    return { ok: false, error: (error as Error).message, issues };
  }
}

/** Defaults for a generator form — what the builder shows on first open. */
export function defaultsFor(id: string): Record<string, unknown> {
  const generator = generatorFormat(id);
  if (!generator) return {};
  return normalize(generator.fields, {}).value;
}

export type { FieldSpec, Issue, Generator };
export { GENERATORS, DATA_FORMATS };
