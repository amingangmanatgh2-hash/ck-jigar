import { describe, expect, it } from 'vitest';
import { validateDocument } from '../api/src/lib/validate';
import { redactText, redactValue, findSecrets, MASK } from '../api/src/lib/redact';
import { hashPassword, verifyPassword, encryptText, decryptText, masterKey, sameSecret, fingerprint } from '../api/src/lib/crypto';
import { parseCertificate } from '../api/src/lib/x509';
import { TEST_CERTIFICATE_PEM } from './fixtures';

describe('validation engine', () => {
  it('passes a hardened nginx file with a high score', () => {
    const text = `server {
  listen 443 ssl;
  server_name app.example.com;
  ssl_protocols TLSv1.2 TLSv1.3;
  ssl_certificate /etc/ssl/fullchain.pem;
  ssl_certificate_key /etc/ssl/privkey.pem;
  server_tokens off;
  add_header Strict-Transport-Security "max-age=31536000" always;
  limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s;
  location / { proxy_pass http://127.0.0.1:8080; }
}`;
    const report = validateDocument('nginx', text);
    expect(report.ok).toBe(true);
    expect(report.counts.security).toBe(0);
    expect(report.counts.error).toBe(0);
    expect(report.score).toBeGreaterThanOrEqual(95);
    expect(report.summary).toMatch(/clean|warning/i);
  });

  it('flags the classic mistakes', () => {
    const bad = validateDocument(
      'nginx',
      `server {
  listen 80;
  ssl_protocols TLSv1 TLSv1.1;
  ssl_verify off;
  add_header Access-Control-Allow-Origin *;
  location / { proxy_pass http://backend.internal; }
  set $password "hunter2hunter2";
}`,
    );
    const ids = bad.findings.map((finding) => finding.id);
    expect(ids).toContain('weak-tls');
    expect(ids).toContain('tls-verify-off');
    expect(ids).toContain('cors-wildcard');
    expect(ids).toContain('insecure-http');
    expect(ids.some((id) => id.startsWith('secret:') || id.startsWith('plaintext-secret'))).toBe(true);
    expect(bad.counts.security).toBeGreaterThan(2);
    expect(bad.score).toBeLessThan(70);
    expect(bad.findings[0].level).toBe('security');
  });

  it('flags a root container and a privileged one', () => {
    const docker = validateDocument('dockerfile', 'FROM node:latest\nUSER root\nCMD ["node","app.js"]\n');
    const ids = docker.findings.map((finding) => finding.id);
    expect(ids).toContain('docker-root');
    expect(ids).toContain('latest-tag');
  });

  it('reports the line of a finding', () => {
    const report = validateDocument('json', '{\n  "a": 1,\n  "password": "supersecretvalue",\n  "url": "http://example.com"\n}');
    const secret = report.findings.find((finding) => finding.id === 'plaintext-secret');
    expect(secret?.line).toBe(3);
  });

  it('fails a document that does not parse, with the line', () => {
    const report = validateDocument('json', '{\n  "a": 1,\n}\n');
    expect(report.ok).toBe(false);
    expect(report.syntax.ok).toBe(false);
    expect(report.findings[0].line).toBe(3);
  });

  it('does not invent findings for objects that are simply empty', () => {
    const report = validateDocument('json', '{}');
    expect(report.ok).toBe(true);
    expect(report.findings.filter((finding) => finding.level === 'security')).toHaveLength(0);
  });
});

describe('redaction', () => {
  it('masks wireguard private keys and peer preshared keys', () => {
    const config = `[Interface]\nPrivateKey = aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ABCD=\nListenPort = 51820\n[Peer]\nPresharedKey = zyxwvutsrqponmlkjihgfedcba9876543210ZYXW=\nEndpoint = vpn.example.com:51820\n`;
    const result = redactText(config);
    expect(result.text).not.toContain('aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ABCD=');
    expect(result.text).not.toContain('zyxwvutsrqponmlkjihgfedcba9876543210ZYXW=');
    expect(result.text).toContain('Endpoint = vpn.example.com:51820');
    expect(result.redactions).toBeGreaterThanOrEqual(2);
  });

  it('masks PEM private keys entirely', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu\n-----END RSA PRIVATE KEY-----';
    const result = redactText(pem);
    expect(result.text).toContain(MASK);
    expect(result.text).not.toContain('MIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy');
  });

  it('masks secrets in a parsed object without touching the original', () => {
    const value = { name: 'db', password: 'p@ssw0rd', nested: { token: 'abc123', port: 5432 } };
    const redacted = redactValue(value) as typeof value;
    expect(redacted.name).toBe('db');
    expect(redacted.password).toBe(MASK);
    expect(redacted.nested.token).toBe(MASK);
    expect(redacted.nested.port).toBe(5432);
    expect(value.password).toBe('p@ssw0rd');
  });

  it('finds secret material and says where', () => {
    const findings = findSecrets('line one\ntoken = "abcdefghijklmn"\nAuthorization: Bearer abcdefghijklmnop');
    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0].index).toBeGreaterThan(0);
    expect(findings.some((finding) => finding.kind === 'bearer')).toBe(true);
  });
});

describe('crypto', () => {
  it('hashes and verifies a password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash.startsWith('pbkdf2$120000$')).toBe(true);
    expect(await verifyPassword(hash, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(hash, 'wrong password')).toBe(false);
    expect(await verifyPassword('garbage', 'anything')).toBe(false);
  });

  it('encrypts with AES-GCM and refuses a wrong key', async () => {
    const store = new Map<string, string>();
    const key = await masterKey(undefined, async () => store.get('k') ?? null, async (value) => void store.set('k', value));
    expect(store.get('k')).toBeTruthy();
    const cipher = await encryptText(key, 'super-secret-token');
    expect(cipher.startsWith('v1.')).toBe(true);
    expect(cipher).not.toContain('super-secret-token');
    expect(await decryptText(key, cipher)).toBe('super-secret-token');
    const other = await masterKey('a completely different worker secret', async () => null, async () => undefined);
    await expect(decryptText(other, cipher)).rejects.toBeTruthy();
  });

  it('compares secrets without leaking length differences', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'abcd')).toBe(false);
  });

  it('fingerprints a token without revealing it', async () => {
    const print = await fingerprint('a'.repeat(40));
    expect(print).toMatch(/^[0-9a-f]{6}…[0-9a-f]{4}$/);
    expect(print).not.toContain('aaaaaaaa');
  });
});

describe('X.509 reader', () => {
  it('reads subject, issuer, SANs and key size from a real certificate', () => {
    const parsed = parseCertificate(TEST_CERTIFICATE_PEM);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const cert = parsed.certificate;
    expect(cert.commonName).toBe('studio.example.com');
    expect(cert.subject).toContain('O=AMIN Studio');
    expect(cert.subject).toContain('C=FR');
    expect(cert.issuer).toContain('O=AMIN Studio');
    expect(cert.sans).toEqual(expect.arrayContaining(['studio.example.com', '*.studio.example.com']));
    expect(cert.keyType).toBe('RSA');
    expect(cert.keyBits).toBe(2048);
    expect(cert.signatureAlgorithm).toMatch(/sha256/i);
    expect(cert.selfSigned).toBe(true);
    expect(cert.notAfter).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(cert.warnings.join(' ')).toMatch(/self-signed/i);
  });

  it('refuses a private key instead of pretending it is a certificate', () => {
    const parsed = parseCertificate('-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/private key/i);
  });

  it('rejects text that is not a certificate', () => {
    const parsed = parseCertificate('hello world');
    expect(parsed.ok).toBe(false);
  });
});
