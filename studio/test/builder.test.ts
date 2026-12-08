import { describe, expect, it } from 'vitest';
import { validateValue, defaultsFrom, exampleFrom, parseSchema, isVisible, builderFieldCount, type BuilderField } from '../api/src/lib/schema';
import { lineDiff, structuralDiff, formatText } from '../api/src/lib/diff';
import { locateJsonProblem } from '../api/src/lib/json-locate';

const FIELDS: BuilderField[] = [
  { id: '1', key: 'name', label: 'Name', type: 'string', required: true, maxLength: 20 },
  { id: '2', key: 'port', label: 'Port', type: 'number', min: 1, max: 65535, default: 8080 },
  { id: '3', key: 'mode', label: 'Mode', type: 'enum', options: ['fast', 'safe'], default: 'safe' },
  { id: '4', key: 'host', label: 'Host', type: 'string', pattern: '^[a-z0-9.-]+$' },
  { id: '5', id2: undefined } as unknown as BuilderField,
  { id: '6', key: 'tls', label: 'TLS', type: 'boolean' },
  {
    id: '7',
    key: 'tlsOptions',
    label: 'TLS options',
    type: 'object',
    visibleWhen: { key: 'tls', truthy: true },
    fields: [{ id: '7a', key: 'minVersion', label: 'Min version', type: 'enum', options: ['1.2', '1.3'], default: '1.2' }],
  },
  { id: '8', key: 'tags', label: 'Tags', type: 'array', itemType: 'string', required: true },
].filter((field) => 'key' in field) as BuilderField[];

describe('builder schema', () => {
  it('fills defaults, including nested objects', () => {
    const defaults = defaultsFrom(FIELDS);
    expect(defaults).toMatchObject({ name: '', port: 8080, mode: 'safe', tls: false, tags: [], tlsOptions: { minVersion: '1.2' } });
  });

  it('validates required, length, range, enum and pattern', () => {
    const issues = validateValue(FIELDS, { name: '', port: 70000, mode: 'unsafe', host: 'BAD HOST', tags: [] });
    const paths = issues.map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining(['name', 'port', 'mode', 'host', 'tags']));
    expect(issues.every((issue) => issue.level === 'error')).toBe(true);
  });

  it('accepts a valid value and ignores hidden fields', () => {
    const issues = validateValue(FIELDS, { name: 'api', port: 443, mode: 'fast', host: 'api.example.com', tls: false, tags: ['edge'] });
    expect(issues).toEqual([]);
    // the nested minVersion is not validated while tls is false
    const nested = validateValue(FIELDS, { name: 'api', port: 443, mode: 'fast', tls: true, tags: ['x'], tlsOptions: { minVersion: '2.0' } });
    expect(nested.map((issue) => issue.path)).toContain('tlsOptions.minVersion');
  });

  it('evaluates visibility rules', () => {
    const tlsOptions = FIELDS.find((field) => field.key === 'tlsOptions')!;
    expect(isVisible(tlsOptions, { tls: true })).toBe(true);
    expect(isVisible(tlsOptions, { tls: false })).toBe(false);
  });

  it('builds an example document and counts fields', () => {
    expect(exampleFrom(FIELDS)).toMatchObject({ port: 8080, mode: 'safe' });
    expect(builderFieldCount(FIELDS)).toBe(8); // 7 top-level fields plus one nested
  });

  it('accepts a well-formed schema and rejects broken ones', () => {
    const good = parseSchema({ name: 'my schema', fields: [{ key: 'a', label: 'A', type: 'string' }] });
    expect(good.ok).toBe(true);
    const duplicate = parseSchema({ name: 'x', fields: [{ key: 'a', label: 'A', type: 'string' }, { key: 'a', label: 'B', type: 'string' }] });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error).toMatch(/duplicate/);
    const badType = parseSchema({ name: 'x', fields: [{ key: 'a', label: 'A', type: 'nope' }] });
    expect(badType.ok).toBe(false);
    const badPattern = parseSchema({ name: 'x', fields: [{ key: 'a', label: 'A', type: 'string', pattern: '[' }] });
    expect(badPattern.ok).toBe(false);
    expect(parseSchema({ fields: [] }).ok).toBe(false);
  });
});

describe('diff', () => {
  it('reports added and removed lines with line numbers', () => {
    const result = lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n');
    expect(result.added).toBe(2);
    expect(result.removed).toBe(1);
    const types = result.lines.map((line) => line.type);
    expect(types[0]).toBe('same');
    expect(types).toContain('del');
    expect(types).toContain('add');
  });

  it('is empty for identical input', () => {
    const result = lineDiff('same\ntext', 'same\ntext');
    expect(result.added).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.lines.every((line) => line.type === 'same')).toBe(true);
  });

  it('compares parsed values structurally', () => {
    const changes = structuralDiff({ a: 1, b: { c: 2 } }, { a: 2, b: { c: 2 }, d: true });
    expect(changes).toEqual(
      expect.arrayContaining([
        { path: 'a', kind: 'changed', before: 1, after: 2 },
        { path: 'd', kind: 'added', after: true },
      ]),
    );
    expect(structuralDiff([1, 2], [1, 2, 3])).toEqual([{ path: '[2]', kind: 'added', after: 3 }]);
  });
});

describe('formatting', () => {
  it('pretty-prints and minifies json', () => {
    expect(formatText('json', '{"a":1}', 'pretty').text).toBe('{\n  "a": 1\n}\n');
    expect(formatText('json', '{\n  "a": 1\n}', 'minify').text).toBe('{"a":1}');
  });

  it('refuses to format a document that does not parse', () => {
    const result = formatText('json', '{"a":}', 'pretty');
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });
});

describe('json problem locator', () => {
  it('points at the exact line and column', () => {
    expect(locateJsonProblem('{\n  "a": 1,\n  "b": ,\n}')).toMatchObject({ line: 3, column: 8 });
    expect(locateJsonProblem('{"a": 1,}')).toMatchObject({ line: 1 });
    expect(locateJsonProblem('{"a" 1}')?.message).toMatch(/colon/);
    expect(locateJsonProblem('{"a": 1')?.message).toMatch(/unclosed/);
  });

  it('accepts valid documents, including nested empty containers', () => {
    expect(locateJsonProblem('{}')).toBeNull();
    expect(locateJsonProblem('{"a":{"b":[{},[],true]}}')).toBeNull();
    expect(locateJsonProblem('[1, "two", null]')).toBeNull();
  });
});
