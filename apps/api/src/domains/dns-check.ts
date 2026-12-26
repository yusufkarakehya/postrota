import type { DnsRecord } from '@postrota/email-providers';
import type { DnsResolver } from '../infra/dns-resolver.js';

/** RFC 7208: receivers give up on an SPF record that needs more lookups than this. */
const MAX_SPF_LOOKUPS = 10;

export interface SpfResult {
  status: 'ok' | 'missing' | 'invalid';
  records: string[];
  lookups: number;
  problems: ('multiple_records' | 'too_many_lookups' | 'allows_everyone' | 'broken_include')[];
}

export interface DnsStatus {
  spf: SpfResult;
  dkim: { selector: string; status: 'ok' | 'missing' | 'revoked' }[];
  dmarc: { status: 'ok' | 'missing' | 'invalid'; record: string | null; policy: string | null };
  mx: { status: 'ok' | 'missing'; records: string[] };
}

export interface CheckedRecord extends DnsRecord {
  /** Full name. The name a provider gives may be relative. */
  host: string;
  found: boolean;
  /** The existing SPF record with the new parts added. A domain must never have two. */
  mergedValue: string | null;
}

export const isSpf = (record: string) => /^v=spf1(\s|$)/i.test(record);

/**
 * Providers name records in different ways: complete, relative to the domain ("send"), or relative
 * to the registered domain ("send.mail" for mail.example.com).
 */
export function fullName(name: string, domain: string): string {
  const host = name.trim().toLowerCase().replace(/\.$/, '');
  if (host === '' || host === '@') return domain;
  if (host === domain || host.endsWith(`.${domain}`)) return host;
  const labels = domain.split('.');
  for (let i = 1; i <= labels.length - 2; i++) {
    const front = labels.slice(0, i).join('.');
    if (host === front || host.endsWith(`.${front}`)) {
      return `${host}.${labels.slice(i).join('.')}`;
    }
  }
  return `${host}.${domain}`;
}

/** Adds what is missing in front of the final "all". Keeps everything that is already there. */
export function mergeSpf(current: string, wanted: string): string {
  const terms = current.trim().split(/\s+/);
  const known = new Set(terms.map((term) => term.toLowerCase().replace(/^\+/, '')));
  const missing = wanted
    .trim()
    .split(/\s+/)
    .slice(1)
    .filter((term) => !/^[-~?+]?all$/i.test(term) && !known.has(term.toLowerCase()));
  const end = terms.findIndex((term) => /^([-~?+]?all$|redirect=)/i.test(term));
  terms.splice(end === -1 ? terms.length : end, 0, ...missing);
  return terms.join(' ');
}

async function countLookups(
  dns: DnsResolver,
  record: string,
  state: { lookups: number; broken: boolean },
): Promise<void> {
  for (const term of record.trim().split(/\s+/).slice(1)) {
    const name = /^[-~?+]?(include|a|mx|ptr|exists|redirect)(?=[:=/]|$)/i.exec(term)?.[1];
    if (!name) continue;
    state.lookups++;
    // Stops loops as well: every step of a loop is a lookup.
    if (state.lookups > MAX_SPF_LOOKUPS) return;
    if (/^(include|redirect)$/i.test(name)) {
      const target = term.slice(term.search(/[:=]/) + 1);
      // Macros depend on the email, so what they include cannot be known here.
      if (target.includes('%')) continue;
      const next = (await dns.txt(target)).filter(isSpf);
      if (next.length === 1) await countLookups(dns, next[0]!, state);
      else state.broken = true;
    }
  }
}

export async function checkSpf(dns: DnsResolver, domain: string): Promise<SpfResult> {
  const records = (await dns.txt(domain)).filter(isSpf);
  if (records.length === 0) return { status: 'missing', records, lookups: 0, problems: [] };
  const problems: SpfResult['problems'] = [];
  const state = { lookups: 0, broken: false };
  if (records.length > 1) problems.push('multiple_records');
  else await countLookups(dns, records[0]!, state);
  if (state.lookups > MAX_SPF_LOOKUPS) problems.push('too_many_lookups');
  if (state.broken) problems.push('broken_include');
  if (records.some((record) => /\s\+?all$/i.test(record.trim()))) problems.push('allows_everyone');
  return {
    status: problems.length > 0 ? 'invalid' : 'ok',
    records,
    lookups: state.lookups,
    problems,
  };
}

async function checkDkim(dns: DnsResolver, domain: string, selector: string) {
  const records = await dns.txt(`${selector}._domainkey.${domain}`);
  const key = records.map((record) => /(?:^|;)\s*p=\s*([^;]*)/i.exec(record)).find(Boolean);
  const status = !key ? 'missing' : key[1]!.trim() === '' ? 'revoked' : 'ok';
  return { selector, status } as const;
}

async function checkDmarc(dns: DnsResolver, domain: string): Promise<DnsStatus['dmarc']> {
  const labels = domain.split('.');
  // A subdomain without its own record uses the one of the domain above it.
  for (let i = 0; i <= labels.length - 2; i++) {
    const records = (await dns.txt(`_dmarc.${labels.slice(i).join('.')}`)).filter((record) =>
      /^v=DMARC1\s*(;|$)/i.test(record),
    );
    if (records.length === 0) continue;
    const record = records[0]!;
    const read = (tag: string) =>
      new RegExp(`;\\s*${tag}\\s*=\\s*(none|quarantine|reject)`, 'i').exec(record)?.[1];
    const policy = ((i > 0 && read('sp')) || read('p'))?.toLowerCase() ?? null;
    return { status: records.length === 1 && policy ? 'ok' : 'invalid', record, policy };
  }
  return { status: 'missing', record: null, policy: null };
}

export async function checkDns(
  dns: DnsResolver,
  domain: string,
  selectors: string[],
): Promise<DnsStatus> {
  const [spf, dkim, dmarc, mx] = await Promise.all([
    checkSpf(dns, domain),
    Promise.all(selectors.map((selector) => checkDkim(dns, domain, selector))),
    checkDmarc(dns, domain),
    dns.mx(domain),
  ]);
  return {
    spf,
    dkim,
    dmarc,
    mx: {
      status: mx.length > 0 ? 'ok' : 'missing',
      records: mx.map(({ priority, exchange }) => `${priority} ${exchange}`),
    },
  };
}

const plain = (value: string) => value.toLowerCase().replace(/\.$/, '');
const unquoted = (value: string) => value.replace(/^"|"$/g, '').replace(/"\s*"/g, '').trim();

/** Compares what a provider asks for with what is published now. */
export async function checkRecord(
  dns: DnsResolver,
  domain: string,
  record: DnsRecord,
): Promise<CheckedRecord> {
  const host = fullName(record.name, domain);
  const base = { ...record, host, mergedValue: null };
  if (record.type === 'CNAME') {
    const targets = await dns.cname(host);
    return { ...base, found: targets.some((target) => plain(target) === plain(record.value)) };
  }
  if (record.type === 'MX') {
    const [, exchange = ''] = /^(?:\d+\s+)?(\S+)$/.exec(record.value.trim()) ?? [];
    const servers = await dns.mx(host);
    return { ...base, found: servers.some((server) => plain(server.exchange) === plain(exchange)) };
  }
  if (record.type !== 'TXT') return { ...base, found: false };
  const value = unquoted(record.value);
  const published = await dns.txt(host);
  if (!isSpf(value)) return { ...base, value, found: published.includes(value) };
  const current = published.filter(isSpf);
  if (current.length !== 1) return { ...base, value, found: false };
  const merged = mergeSpf(current[0]!, value);
  const found = merged === current[0]!.trim().split(/\s+/).join(' ');
  return { ...base, value, found, mergedValue: found ? null : merged };
}
