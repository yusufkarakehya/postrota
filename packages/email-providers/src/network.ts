import { lookup } from 'node:dns/promises';
import { BlockList, isIPv6 } from 'node:net';
import { ProviderError } from './types.js';

const blockedV4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  blockedV4.addSubnet(network, prefix, 'ipv4');
}

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
// Teredo and 6to4 embed IPv4 addresses. 2001:db8::/32 is documentation.
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
] as const) {
  blockedV6.addSubnet(network, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  if (isIPv6(address)) {
    return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
  }
  return !blockedV4.check(address, 'ipv4');
}

/**
 * Resolves a user-supplied host once. Callers connect to the returned address, so a second DNS
 * answer cannot redirect them to an internal service.
 */
export async function resolveHost(host: string, allowPrivate: boolean): Promise<string> {
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'EDNS';
    throw new ProviderError('network_timeout', `Could not resolve ${host}`, code);
  }
  if (!allowPrivate && !addresses.every(({ address }) => isPublicAddress(address))) {
    throw new ProviderError('permanent', `${host} points to a private address`, 'private_address');
  }
  return addresses[0]!.address;
}
