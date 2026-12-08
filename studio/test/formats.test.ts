import { describe, expect, it } from 'vitest';
import { parseData, serializeData } from '../api/src/lib/formats-data';
import { FORMATS, transform, generateFile, defaultsFor } from '../api/src/lib/formats';

const SAMPLE = {
  service: { name: 'api', port: 8080, tls: true },
  tags: ['edge', 'public'],
  limits: { rps: 50 },
};

describe('data formats', () => {
  it('registers 28 formats: 10 syntaxes and 18 generators', () => {
    expect(FORMATS).toHaveLength(28);
    expect(FORMATS.filter((format) => format.kind === 'data')).toHaveLength(10);
    expect(FORMATS.filter((format) => format.kind === 'generator')).toHaveLength(18);
    expect(new Set(FORMATS.map((format) => format.id)).size).toBe(28);
  });

  it.each(['json', 'json5', 'jsonc', 'yaml', 'toml'] as const)('round-trips a document through %s', (format) => {
    const text = serializeData(format, SAMPLE);
    const parsed = parseData(format, text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value).toEqual(SAMPLE);
  });

  it('round-trips env, ini, properties and csv', () => {
    // env values are typed when the text is unambiguous, so a generated compose file gets numbers, not strings
    const env = parseData('env', 'PORT=8080\nNAME=api\nTLS=true\n');
    expect(env.ok && env.value).toEqual({ PORT: 8080, NAME: 'api', TLS: true });
    expect(serializeData('env', { PORT: 8080, NAME: 'api' })).toBe('PORT=8080\nNAME=api\n');
    expect(parseData('ini', '[server]\nport=8080\nhost=0.0.0.0\n')).toEqual({
      ok: true,
      value: { server: { port: 8080, host: '0.0.0.0' } },
      warnings: [],
    });
    // dotted keys stay literal, exactly like java.util.Properties
    const properties = parseData('properties', 'app.name=api\napp.port=8080\n# note\n');
    expect(properties.ok && properties.value).toEqual({ 'app.name': 'api', 'app.port': 8080 });
    expect(serializeData('properties', { 'app.name': 'api' })).toBe('app.name=api\n');
    const csv = serializeData('csv', [{ a: 1, b: 'x,y' }, { a: 2, b: 'z' }]);
    expect(csv).toBe('a,b\n1,"x,y"\n2,z');
    expect(parseData('csv', csv).ok).toBe(true);
  });

  it('parses xml with attributes and children', () => {
    const parsed = parseData('xml', '<config env="prod"><service name="api"><port>8080</port></service></config>');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // a single root element is unwrapped, and the parse warns which root it dropped
    expect(parsed.value).toMatchObject({ '@env': 'prod', service: { '@name': 'api', port: 8080 } });
    expect(parsed.warnings).toContain('root element: config');
  });

  it('reports the line of a broken document', () => {
    const parsed = parseData('json', '{\n  "a": 1,\n  "b": ,\n}');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.length).toBeGreaterThan(5);
      expect(parsed.line).toBe(3);
      expect(parsed.error).toMatch(/comma|value/i);
    }
  });

  it('strips comments for jsonc but keeps them out of the value', () => {
    const parsed = parseData('jsonc', '{\n  // a comment\n  "a": 1 /* inline */\n}');
    expect(parsed.ok && parsed.value).toEqual({ a: 1 });
  });
});

describe('transforms', () => {
  it('converts json to yaml and back', () => {
    const json = JSON.stringify(SAMPLE, null, 2);
    const yaml = transform('json', 'yaml', json);
    expect(yaml.ok).toBe(true);
    if (!yaml.ok) return;
    expect(yaml.text).toContain('service:');
    const back = transform('yaml', 'json', yaml.text);
    expect(back.ok).toBe(true);
    if (back.ok) expect(JSON.parse(back.text)).toEqual(SAMPLE);
  });

  it('turns a json object into an nginx file through the generator', () => {
    const result = transform('json', 'nginx', JSON.stringify({
      serverName: 'app.example.com',
      upstream: '127.0.0.1:8080',
      tls: true,
      http2: true,
      gzip: true,
      securityHeaders: true,
      rateLimit: true,
      locations: [{ path: '/api', upstream: '127.0.0.1:9000' }],
    }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toContain('server_name app.example.com');
      expect(result.text).toContain('map $http_upgrade');
    }
  });

  it('refuses a conversion it cannot honestly perform', () => {
    const result = transform('json', 'dockerfile', '[]');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('object');
  });

  it('rejects unknown ids instead of guessing', () => {
    expect(transform('nope', 'json', '{}').ok).toBe(false);
    expect(transform('json', 'nope', '{}').ok).toBe(false);
  });
});

describe('generators', () => {
  it('fills defaults for every generator without throwing', () => {
    for (const format of FORMATS.filter((entry) => entry.kind === 'generator')) {
      const defaults = defaultsFor(format.id);
      const generated = generateFile(format.id, defaults);
      expect(generated.ok, `${format.id} should generate from its own defaults`).toBe(true);
      if (generated.ok) expect(generated.text.length).toBeGreaterThan(20);
    }
  });

  it('validates required fields and ranges', async () => {
    const missing = generateFile('nginx', {});
    expect(missing.ok).toBe(true); // nginx has a default for every field
    const { normalize } = await import('../api/src/lib/generators');
    const spec = [
      { key: 'name', label: 'Name', type: 'string' as const, required: true },
      { key: 'mode', label: 'Mode', type: 'enum' as const, options: [{ value: 'a', label: 'A' }] },
    ];
    const empty = normalize(spec, {});
    expect(empty.issues.map((issue) => issue.path)).toContain('name');
    const wrongEnum = normalize(spec, { name: 'x', mode: 'z' });
    expect(wrongEnum.issues.some((issue) => issue.level === 'error')).toBe(true);
    const port = generateFile('compose', { webPort: 70_000 });
    expect(port.ok).toBe(false);
    if (!port.ok) expect(port.error).toMatch(/65535|port/i);
  });
});
