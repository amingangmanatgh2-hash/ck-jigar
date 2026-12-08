/**
 * A small X.509 reader.
 *
 * Workers have no certificate API, so the certificate inspector parses PEM itself: DER → fields we care about
 * (subject, issuer, validity, SANs, key algorithm, self-signed, expiry). No network, no dependency, no guessing.
 */

type TLV = { tag: number; start: number; length: number; headerLength: number; valueStart: number; valueEnd: number; end: number };

const readTLV = (bytes: Uint8Array, offset: number): TLV | null => {
  if (offset >= bytes.length) return null;
  const tag = bytes[offset];
  let cursor = offset + 1;
  if (cursor >= bytes.length) return null;
  let length = bytes[cursor++];
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4) return null;
    length = 0;
    for (let index = 0; index < count; index++) length = (length << 8) | bytes[cursor++];
  }
  const valueStart = cursor;
  const valueEnd = valueStart + length;
  if (valueEnd > bytes.length) return null;
  return { tag, start: offset, length, headerLength: cursor - offset, valueStart, valueEnd, end: valueEnd };
};

const children = (bytes: Uint8Array, parent: TLV): TLV[] => {
  const out: TLV[] = [];
  let cursor = parent.valueStart;
  while (cursor < parent.valueEnd) {
    const child = readTLV(bytes, cursor);
    if (!child || child.end <= cursor) break;
    out.push(child);
    cursor = child.end;
  }
  return out;
};

const decodeString = (bytes: Uint8Array, tlv: TLV): string => {
  const slice = bytes.slice(tlv.valueStart, tlv.valueEnd);
  if (tlv.tag === 0x1e) return new TextDecoder('utf-16be').decode(slice);
  if (tlv.tag === 0x0c) return new TextDecoder('utf-8').decode(slice);
  // PrintableString, IA5String, UTF8String, TeletexString
  return String.fromCharCode(...slice);
};

const oidOf = (bytes: Uint8Array, tlv: TLV): string => {
  const parts: number[] = [];
  const first = bytes[tlv.valueStart];
  parts.push(Math.floor(first / 40), first % 40);
  let value = 0;
  for (let index = tlv.valueStart + 1; index < tlv.valueEnd; index++) {
    value = (value << 7) | (bytes[index] & 0x7f);
    if ((bytes[index] & 0x80) === 0) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join('.');
};

const parseTime = (bytes: Uint8Array, tlv: TLV): string | null => {
  const raw = String.fromCharCode(...bytes.slice(tlv.valueStart, tlv.valueEnd)).replace(/Z$/, 'Z');
  const match = raw.match(/^(\d{2}|\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z?$/);
  if (!match) return null;
  const yearPart = match[1];
  const year = yearPart.length === 2 ? (Number(yearPart) >= 50 ? 1900 + Number(yearPart) : 2000 + Number(yearPart)) : Number(yearPart);
  const iso = `${year}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}Z`;
  const stamp = Date.parse(iso);
  return Number.isNaN(stamp) ? null : new Date(stamp).toISOString();
};

const parseName = (bytes: Uint8Array, nameTlv: TLV): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const set of children(bytes, nameTlv)) {
    for (const sequence of children(bytes, set)) {
      const parts = children(bytes, sequence);
      if (parts.length < 2) continue;
      const oid = oidOf(bytes, parts[0]);
      const value = decodeString(bytes, parts[1]);
      const key = oid === '2.5.4.3' ? 'CN' : oid === '2.5.4.10' ? 'O' : oid === '2.5.4.6' ? 'C' : oid === '2.5.4.8' ? 'ST' : oid === '2.5.4.7' ? 'L' : oid;
      out[key] = value;
    }
  }
  return out;
};

const KEY_TYPES: Record<string, string> = {
  '1.2.840.113549.1.1.1': 'RSA',
  '1.2.840.10045.2.1': 'ECDSA',
  '1.3.101.112': 'Ed25519',
  '1.3.101.113': 'Ed448',
};

const SIGNATURE_ALGORITHMS: Record<string, string> = {
  '1.2.840.113549.1.1.11': 'sha256WithRSAEncryption',
  '1.2.840.113549.1.1.12': 'sha384WithRSAEncryption',
  '1.2.840.113549.1.1.13': 'sha512WithRSAEncryption',
  '1.2.840.10045.4.3.2': 'ecdsa-with-SHA256',
  '1.2.840.10045.4.3.3': 'ecdsa-with-SHA384',
  '1.3.101.112': 'Ed25519',
};

export type CertificateInfo = {
  subject: string;
  issuer: string;
  commonName: string;
  serial: string;
  notBefore: string | null;
  notAfter: string | null;
  daysRemaining: number | null;
  sans: string[];
  keyType: string;
  keyBits: number | null;
  signatureAlgorithm: string;
  selfSigned: boolean;
  expired: boolean;
  warnings: string[];
};

const CLASSIFIERS: Array<[RegExp, string]> = [
  [/BEGIN RSA PRIVATE KEY|BEGIN PRIVATE KEY/, 'This is a private key, not a certificate — never paste one into a browser form.'],
  [/BEGIN CERTIFICATE REQUEST/, 'This is a CSR, not a certificate.'],
];

/** Parse the first certificate in a PEM bundle (or bare base64). */
export function parseCertificate(input: string): { ok: true; certificate: CertificateInfo } | { ok: false; error: string } {
  const text = String(input ?? '');
  for (const [pattern, text2] of CLASSIFIERS) {
    if (pattern.test(text)) return { ok: false, error: text2 };
  }
  const match = text.match(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/);
  const base64 = (match ? match[1] : text).replace(/\s+/g, '');
  if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) return { ok: false, error: 'no certificate found — paste a PEM block starting with -----BEGIN CERTIFICATE-----' };
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return { ok: false, error: 'the certificate body is not valid base64' };
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);

  const root = readTLV(bytes, 0);
  if (!root || root.tag !== 0x30) return { ok: false, error: 'not a DER SEQUENCE — this is not a certificate' };
  const parts = children(bytes, root);
  if (parts.length < 3) return { ok: false, error: 'the certificate is truncated' };
  const [tbs, signatureAlgorithmTlv] = parts;
  const tbsParts = children(bytes, tbs);

  let cursor = 0;
  if (tbsParts[cursor]?.tag === 0xa0) cursor++; // version
  const serialTlv = tbsParts[cursor++];
  cursor++; // signature algorithm inside tbs
  const issuerTlv = tbsParts[cursor++];
  const validityTlv = tbsParts[cursor++];
  const subjectTlv = tbsParts[cursor++];
  const spkiTlv = tbsParts[cursor++];
  if (!serialTlv || !issuerTlv || !validityTlv || !subjectTlv || !spkiTlv) return { ok: false, error: 'the certificate is missing required fields' };

  const serial = [...bytes.slice(serialTlv.valueStart, serialTlv.valueEnd)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const issuer = parseName(bytes, issuerTlv);
  const subject = parseName(bytes, subjectTlv);
  const [notBeforeTlv, notAfterTlv] = children(bytes, validityTlv);
  const notBefore = notBeforeTlv ? parseTime(bytes, notBeforeTlv) : null;
  const notAfter = notAfterTlv ? parseTime(bytes, notAfterTlv) : null;

  const spkiParts = children(bytes, spkiTlv);
  const keyAlgorithm = spkiParts[0] ? oidOf(bytes, children(bytes, spkiParts[0])[0]) : '';
  let keyBits: number | null = spkiParts[1] ? (spkiParts[1].valueEnd - spkiParts[1].valueStart) * 8 : null;
  if (keyAlgorithm === '1.2.840.113549.1.1.1' && spkiParts[1]) {
    // RSA: the bit string wraps SEQUENCE { modulus INTEGER, exponent INTEGER }
    const keySequence = readTLV(bytes, spkiParts[1].valueStart + 1);
    const modulus = keySequence ? children(bytes, keySequence)[0] : null;
    if (modulus) {
      let start = modulus.valueStart;
      while (start < modulus.valueEnd && bytes[start] === 0) start++;
      let bits = (modulus.valueEnd - start - 1) * 8;
      let leading = bytes[start] ?? 0;
      while (leading) {
        bits++;
        leading >>= 1;
      }
      keyBits = bits;
    }
  }

  const signatureOid = children(bytes, signatureAlgorithmTlv)[0];
  const signatureAlgorithm = signatureOid ? (SIGNATURE_ALGORITHMS[oidOf(bytes, signatureOid)] ?? oidOf(bytes, signatureOid)) : 'unknown';

  const sans: string[] = [];
  const extensionsTlv = tbsParts.find((part) => part.tag === 0xa3);
  if (extensionsTlv) {
    for (const extension of children(bytes, children(bytes, extensionsTlv)[0])) {
      const fields = children(bytes, extension);
      if (!fields.length) continue;
      const oid = oidOf(bytes, fields[0]);
      if (oid !== '2.5.29.17') continue;
      const octet = fields[fields.length - 1];
      const sanSequence = readTLV(bytes, octet.valueStart);
      if (!sanSequence) continue;
      for (const name of children(bytes, sanSequence)) {
        if (name.tag === 0x82) sans.push(String.fromCharCode(...bytes.slice(name.valueStart, name.valueEnd)));
      }
    }
  }

  const formatName = (name: Record<string, string>): string =>
    Object.entries(name).filter(([key]) => key !== 'CN').map(([key, value]) => `${key}=${value}`).join(', ') || name.CN || '(empty)';

  const selfSigned = JSON.stringify(issuer) === JSON.stringify(subject);
  const now = Date.now();
  const daysRemaining = notAfter ? Math.floor((Date.parse(notAfter) - now) / 86_400_000) : null;
  const expired = daysRemaining !== null && daysRemaining < 0;

  const warnings: string[] = [];
  if (expired) warnings.push(`The certificate expired ${Math.abs(daysRemaining ?? 0)} days ago.`);
  else if (daysRemaining !== null && daysRemaining <= 21) warnings.push(`The certificate expires in ${daysRemaining} days — renew it now.`);
  if (selfSigned) warnings.push('The certificate is self-signed: browsers will not trust it without an explicit exception.');
  if (keyAlgorithm === '1.2.840.113549.1.1.1' && (keyBits ?? 0) < 2048) warnings.push('The RSA key is smaller than 2048 bits.');
  if (/sha1|md5/i.test(signatureAlgorithm)) warnings.push(`The signature uses ${signatureAlgorithm}, which is deprecated.`);
  if (!sans.length) warnings.push('No subjectAltName entries: modern browsers ignore the CN and will reject this certificate.');

  return {
    ok: true,
    certificate: {
      subject: formatName(subject),
      issuer: formatName(issuer),
      commonName: subject.CN ?? '',
      serial,
      notBefore,
      notAfter,
      daysRemaining,
      sans,
      keyType: KEY_TYPES[keyAlgorithm] ?? keyAlgorithm,
      keyBits,
      signatureAlgorithm,
      selfSigned,
      expired,
      warnings,
    },
  };
}
