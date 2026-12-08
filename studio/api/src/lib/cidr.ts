/**
 * Address arithmetic — IPv4 and IPv6, no dependencies.
 *
 * Everything is computed with BigInt so a /0 or a /128 is as easy as a /24, and the answers carry the facts a
 * network engineer asks for: network, first and last host, broadcast, how many hosts, and whether it is public.
 */

export type IpVersion = 4 | 6;
export type Subnet = {
  input: string;
  version: IpVersion;
  address: string;
  prefix: number;
  network: string;
  netmask: string;
  wildcard: string;
  broadcast: string | null;
  firstHost: string;
  lastHost: string;
  hostCount: string;
  totalAddresses: string;
  scope: 'public' | 'private' | 'loopback' | 'link-local' | 'multicast' | 'reserved' | 'unique-local';
  cidr: string;
};

const V4_MASK = 0xffffffffn;

const parseV4 = (address: string): bigint | null => {
  const parts = address.trim().split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
};

const formatV4 = (value: bigint): string =>
  [24n, 16n, 8n, 0n].map((shift) => Number((value >> shift) & 0xffn)).join('.');

export const expandV6 = (address: string): string | null => {
  let text = address.trim().toLowerCase();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  if (!/^[0-9a-f:]+$/.test(text)) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => group.padStart(4, '0')).join(':');
};

const parseV6 = (address: string): bigint | null => {
  const expanded = expandV6(address);
  if (!expanded) return null;
  return expanded
    .split(':')
    .reduce((value, group) => (value << 16n) | BigInt(parseInt(group, 16)), 0n);
};

const formatV6 = (value: bigint): string => {
  const groups: string[] = [];
  for (let index = 7; index >= 0; index--) {
    groups.push(((value >> BigInt(index * 16)) & 0xffffn).toString(16));
  }
  // the longest run of zero groups becomes `::`
  let bestStart = -1;
  let bestLength = 0;
  let start = -1;
  groups.forEach((group, index) => {
    if (group === '0') {
      if (start < 0) start = index;
      const length = index - start + 1;
      if (length > bestLength) {
        bestLength = length;
        bestStart = start;
      }
    } else start = -1;
  });
  if (bestLength < 2) return groups.join(':');
  const head = groups.slice(0, bestStart).join(':');
  const tail = groups.slice(bestStart + bestLength).join(':');
  return `${head}::${tail}`;
};

const v4Scope = (value: bigint): Subnet['scope'] => {
  const first = Number((value >> 24n) & 0xffn);
  const second = Number((value >> 16n) & 0xffn);
  if (first === 10) return 'private';
  if (first === 172 && second >= 16 && second <= 31) return 'private';
  if (first === 192 && second === 168) return 'private';
  if (first === 127) return 'loopback';
  if (first === 169 && second === 254) return 'link-local';
  if (first === 100 && second >= 64 && second <= 127) return 'private';
  if (first === 0) return 'reserved';
  if (first >= 224 && first <= 239) return 'multicast';
  if (first >= 240) return 'reserved';
  return 'public';
};

const v6Scope = (value: bigint): Subnet['scope'] => {
  const top = value >> 120n;
  if (value === 1n) return 'loopback';
  if ((value >> 118n) === 0b1111111010n) return 'link-local';
  if (top === 0xffn) return 'multicast';
  if (value >> 121n === 0x7en) return 'unique-local'; // fc00::/7
  if ((value >> 120n) === 0xfn) return 'reserved';
  return 'public';
};

/** Parse `address` or `address/prefix` and describe the subnet. */
export function describe(input: string, forcedPrefix?: number): Subnet | null {
  const text = String(input ?? '').trim();
  if (!text) return null;
  const [addressPart, prefixPart] = text.split('/');
  const isV6 = addressPart.includes(':');
  const bits = isV6 ? 128 : 32;
  const value = isV6 ? parseV6(addressPart) : parseV4(addressPart);
  if (value === null) return null;
  const prefix = forcedPrefix ?? (prefixPart !== undefined ? Number(prefixPart) : bits);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;

  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix);
  const network = value & mask;
  const total = 1n << BigInt(bits - prefix);
  const broadcast = prefix < bits ? network | (~mask & (bits === 32 ? V4_MASK : (1n << BigInt(bits)) - 1n)) : network;
  const usableHosts = bits === 32 && prefix <= 30 ? total - 2n : bits === 128 && prefix < 128 ? total : total;
  const firstHost = bits === 32 && prefix <= 30 ? network + 1n : network;
  const lastHost = bits === 32 && prefix <= 30 ? network + usableHosts : broadcast;

  return {
    input: text,
    version: isV6 ? 6 : 4,
    address: isV6 ? formatV6(value) : formatV4(value),
    prefix,
    network: isV6 ? formatV6(network) : formatV4(network),
    netmask: isV6 ? formatV6(mask) : formatV4(mask & V4_MASK),
    wildcard: bits === 32 ? formatV4(~mask & V4_MASK) : '',
    broadcast: bits === 32 && prefix < 31 ? formatV4(broadcast) : isV6 && prefix < 128 ? formatV6(broadcast) : null,
    firstHost: isV6 ? formatV6(firstHost) : formatV4(firstHost),
    lastHost: isV6 ? formatV6(lastHost) : formatV4(lastHost),
    hostCount: usableHosts.toString(),
    totalAddresses: total.toString(),
    scope: isV6 ? v6Scope(network) : v4Scope(network),
    cidr: `${isV6 ? formatV6(network) : formatV4(network)}/${prefix}`,
  };
}

/** The first `count` subnets of a CIDR at a narrower prefix — a subnet plan. */
export function split(input: string, newPrefix: number, count = 8): string[] {
  const base = describe(input);
  if (!base) return [];
  const bits = base.version === 4 ? 32 : 128;
  if (newPrefix <= base.prefix || newPrefix > bits) return [];
  const parts = Math.min(Math.max(1, count), 256);
  const step = 1n << BigInt(bits - newPrefix);
  const start = (base.version === 4 ? parseV4(base.network) : parseV6(base.network)) ?? 0n;
  const out: string[] = [];
  for (let index = 0; index < parts; index++) {
    const value = start + step * BigInt(index);
    out.push(`${base.version === 4 ? formatV4(value) : formatV6(value)}/${newPrefix}`);
  }
  return out;
}

/** Would this address be inside that subnet? */
export function contains(cidr: string, address: string): boolean {
  const subnet = describe(cidr);
  if (!subnet) return false;
  const bits = subnet.version === 4 ? 32 : 128;
  const value = subnet.version === 4 ? parseV4(address) : parseV6(address);
  if (value === null) return false;
  const mask = subnet.prefix === 0 ? 0n : ((1n << BigInt(subnet.prefix)) - 1n) << BigInt(bits - subnet.prefix);
  const start = (subnet.version === 4 ? parseV4(subnet.network) : parseV6(subnet.network)) ?? 0n;
  return (value & mask) === start;
}

/** Turn a first/last pair into the smallest set of CIDRs that covers it (e.g. for firewall rules). */
export function summarize(first: string, last: string): string[] {
  const start = describe(first);
  const end = describe(last);
  if (!start || !end || start.version !== end.version) return [];
  const bits = start.version === 4 ? 32 : 128;
  const toValue = (address: string): bigint => (start.version === 4 ? (parseV4(address) ?? 0n) : (parseV6(address) ?? 0n));
  let low = toValue(first);
  const high = toValue(last);
  const out: string[] = [];
  while (low <= high && out.length < 256) {
    let prefix = bits;
    while (prefix > 0) {
      const mask = ((1n << BigInt(prefix - 1)) - 1n) << BigInt(bits - prefix + 1);
      const size = 1n << BigInt(bits - prefix + 1);
      if ((low & mask) !== low || low + size - 1n > high) break;
      prefix--;
    }
    out.push(`${start.version === 4 ? formatV4(low) : formatV6(low)}/${prefix}`);
    low += 1n << BigInt(bits - prefix);
  }
  return out;
}

/** Every fact about a list of addresses, for the "IP range analysis" panel. */
export function analyse(values: string[]) {
  const rows = values.map((value) => describe(value)).filter((row): row is Subnet => !!row);
  const versions = new Set(rows.map((row) => row.version));
  return {
    rows,
    count: rows.length,
    publicCount: rows.filter((row) => row.scope === 'public').length,
    mixedVersions: versions.size > 1,
  };
}
