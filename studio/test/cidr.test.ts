import { describe, expect, it } from 'vitest';
import { describe as describeSubnet, split, contains, summarize, analyse } from '../api/src/lib/cidr';

describe('IPv4 arithmetic', () => {
  it('describes a /24 the way a network engineer reads it', () => {
    const subnet = describeSubnet('192.168.10.37/24');
    expect(subnet).not.toBeNull();
    expect(subnet).toMatchObject({
      version: 4,
      prefix: 24,
      network: '192.168.10.0',
      netmask: '255.255.255.0',
      wildcard: '0.0.0.255',
      broadcast: '192.168.10.255',
      firstHost: '192.168.10.1',
      lastHost: '192.168.10.254',
      hostCount: '254',
      totalAddresses: '256',
      scope: 'private',
      cidr: '192.168.10.0/24',
    });
  });

  it('handles a /31 (two hosts, no broadcast) and a /32', () => {
    expect(describeSubnet('10.0.0.0/31')).toMatchObject({ hostCount: '2', broadcast: null, firstHost: '10.0.0.0', lastHost: '10.0.0.1' });
    expect(describeSubnet('10.0.0.7/32')).toMatchObject({ hostCount: '1', firstHost: '10.0.0.7', lastHost: '10.0.0.7' });
  });

  it('knows the scope of an address', () => {
    expect(describeSubnet('8.8.8.8')?.scope).toBe('public');
    expect(describeSubnet('172.20.4.1')?.scope).toBe('private');
    expect(describeSubnet('127.0.0.1')?.scope).toBe('loopback');
    expect(describeSubnet('169.254.1.1')?.scope).toBe('link-local');
    expect(describeSubnet('224.0.0.1')?.scope).toBe('multicast');
    expect(describeSubnet('100.100.1.1')?.scope).toBe('private');
  });

  it('rejects nonsense', () => {
    expect(describeSubnet('300.1.1.1')).toBeNull();
    expect(describeSubnet('10.0.0.0/33')).toBeNull();
    expect(describeSubnet('')).toBeNull();
    expect(describeSubnet('10.0.0.0/abc')).toBeNull();
  });

  it('splits a /24 into four /26s', () => {
    expect(split('10.0.0.0/24', 26, 4)).toEqual(['10.0.0.0/26', '10.0.0.64/26', '10.0.0.128/26', '10.0.0.192/26']);
    expect(split('10.0.0.0/24', 24, 4)).toEqual([]);
  });

  it('answers containment questions', () => {
    expect(contains('10.0.0.0/8', '10.9.9.9')).toBe(true);
    expect(contains('10.0.0.0/8', '11.0.0.1')).toBe(false);
    expect(contains('2001:db8::/32', '2001:db8:1::5')).toBe(true);
    expect(contains('2001:db8::/32', '2001:db9::5')).toBe(false);
  });

  it('summarises a range into the smallest CIDR set', () => {
    expect(summarize('10.0.0.0', '10.0.0.3')).toEqual(['10.0.0.0/30']);
    expect(summarize('10.0.0.1', '10.0.0.6')).toEqual(['10.0.0.1/32', '10.0.0.2/31', '10.0.0.4/31', '10.0.0.6/32']);
  });
});

describe('IPv6 arithmetic', () => {
  it('compresses and expands correctly', () => {
    expect(describeSubnet('2001:0db8:0000:0000:0000:0000:0000:0001/64')).toMatchObject({
      version: 6,
      network: '2001:db8::',
      address: '2001:db8::1',
      prefix: 64,
      scope: 'public',
    });
    expect(describeSubnet('::1/128')?.scope).toBe('loopback');
    expect(describeSubnet('fe80::1/64')?.scope).toBe('link-local');
    expect(describeSubnet('fd12:3456::1/48')?.scope).toBe('unique-local');
    expect(describeSubnet('ff02::1/128')?.scope).toBe('multicast');
  });

  it('counts a /48 honestly (2^80 addresses)', () => {
    expect(describeSubnet('2001:db8::/48')?.totalAddresses).toBe((2n ** 80n).toString());
  });

  it('splits a /126 into four /128s', () => {
    expect(split('2001:db8::/126', 128, 3)).toEqual(['2001:db8::/128', '2001:db8::1/128', '2001:db8::2/128']);
  });

  it('refuses an address with too many groups', () => {
    expect(describeSubnet('2001:db8:1:2:3:4:5:6:7/64')).toBeNull();
  });
});

describe('analysis helper', () => {
  it('counts public rows', () => {
    const result = analyse(['10.0.0.0/24', '8.8.8.8', '::1']);
    expect(result.count).toBe(3);
    expect(result.publicCount).toBe(1);
    expect(result.mixedVersions).toBe(true);
  });
});
