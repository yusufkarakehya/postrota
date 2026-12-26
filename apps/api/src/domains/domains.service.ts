import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, Prisma, Tx } from '@postrota/database';
import { ProviderError, type OpenProvider } from '@postrota/email-providers';
import { AppError, notFound } from '@postrota/shared';
import { pageArgs, toPage, type PageQuery } from '../common/pagination.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DnsResolver } from '../infra/dns-resolver.js';
import { DATABASE, OPEN_PROVIDER } from '../infra/infra.module.js';
import { RateLimiter } from '../infra/rate-limiter.js';
import { checkDns, checkRecord, type CheckedRecord, type DnsStatus } from './dns-check.js';
import type { CreateSenderDto, UpdateSenderDto } from './domains.dto.js';

const DOMAIN = {
  id: true,
  name: true,
  verificationToken: true,
  verifiedAt: true,
  dkimSelectors: true,
  dnsStatus: true,
  dnsCheckedAt: true,
  createdAt: true,
  verifications: {
    select: {
      providerId: true,
      status: true,
      dnsRecords: true,
      checkedAt: true,
      provider: { select: { name: true, type: true } },
    },
  },
} as const;
const SENDER = {
  id: true,
  email: true,
  displayName: true,
  enabled: true,
  createdAt: true,
  domain: { select: { id: true, name: true, verifiedAt: true } },
} as const;

const recordName = (domain: string) => `_postrota.${domain}`;
const recordValue = (token: string) => `postrota-verification=${token}`;

function present({
  verificationToken,
  verifications,
  ...domain
}: Prisma.DomainGetPayload<{ select: typeof DOMAIN }>) {
  return {
    ...domain,
    dnsStatus: domain.dnsStatus as DnsStatus | null,
    providers: verifications.map(({ provider, dnsRecords, ...verification }) => ({
      ...verification,
      ...provider,
      records: dnsRecords as CheckedRecord[] | null,
    })),
    providerIds: verifications.map(({ providerId }) => providerId),
    verificationRecord: {
      type: 'TXT',
      name: recordName(domain.name),
      value: recordValue(verificationToken),
    },
  };
}

@Injectable()
export class DomainsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(OPEN_PROVIDER) private readonly open: OpenProvider,
    private readonly dns: DnsResolver,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, page: PageQuery) {
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.domain.findMany({ ...pageArgs(page), select: DOMAIN }),
    );
    return toPage(rows.map(present), page);
  }

  create(orgId: string, name: string, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const domain = await tx.domain.create({
        data: { organizationId: orgId, name, verificationToken: randomBytes(20).toString('hex') },
        select: DOMAIN,
      });
      await this.record(tx, actor, 'domain.created', orgId, domain.id, { name });
      return present(domain);
    });
  }

  async verify(orgId: string, domainId: string, actor: Actor) {
    const domain = await this.db.withTenant(orgId, (tx) => this.find(tx, domainId));
    const records = await this.dns.txt(recordName(domain.name));
    if (!records.includes(recordValue(domain.verificationToken))) {
      throw new AppError('conflict', 'The verification TXT record was not found', {
        expected: recordValue(domain.verificationToken),
        found: records.slice(0, 10),
      });
    }
    return this.db.withTenant(orgId, async (tx) => {
      const updated = await tx.domain.update({
        where: { id: domainId },
        data: { verifiedAt: domain.verifiedAt ?? new Date() },
        select: DOMAIN,
      });
      await this.record(tx, actor, 'domain.verified', orgId, domainId, { name: domain.name });
      return present(updated);
    });
  }

  get(orgId: string, domainId: string) {
    return this.db.withTenant(orgId, async (tx) => present(await this.find(tx, domainId)));
  }

  setSelectors(orgId: string, domainId: string, dkimSelectors: string[], actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const { name } = await this.find(tx, domainId);
      await tx.domain.update({ where: { id: domainId }, data: { dkimSelectors } });
      await this.record(tx, actor, 'domain.updated', orgId, domainId, { name });
      return present(await this.find(tx, domainId));
    });
  }

  /** Only reads. DNS stays in the hands of the user. */
  async check(orgId: string, domainId: string) {
    await this.limiter.consume(`domain-check:${orgId}`, 60, 60 * 60);
    const { domain, providers } = await this.db.withTenant(orgId, async (tx) => {
      const domain = await this.find(tx, domainId);
      const ids = domain.verifications.map(({ providerId }) => providerId);
      const providers = await tx.provider.findMany({
        where: { id: { in: ids } },
        include: { credential: true },
      });
      return { domain, providers };
    });

    const errors: { providerId: string; message: string }[] = [];
    const answers = await Promise.all(
      providers.map(async (stored) => {
        const provider = this.open(stored);
        if (!provider.getDomain) return null;
        try {
          const answer = await provider.getDomain(domain.name);
          const records = await Promise.all(
            (answer?.records ?? []).map((record) => checkRecord(this.dns, domain.name, record)),
          );
          return { providerId: stored.id, status: answer?.status ?? 'failed', records } as const;
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          errors.push({ providerId: stored.id, message: error.message });
          return null;
        }
      }),
    );

    const found = answers.flatMap((answer) =>
      (answer?.records ?? []).flatMap(({ host }) => {
        const suffix = `._domainkey.${domain.name}`;
        return host.endsWith(suffix) ? [host.slice(0, -suffix.length)] : [];
      }),
    );
    const selectors = [...new Set([...domain.dkimSelectors, ...found])];
    const dnsStatus = await checkDns(this.dns, domain.name, selectors);
    const now = new Date();
    return this.db.withTenant(orgId, async (tx) => {
      await tx.domain.update({
        where: { id: domainId },
        data: { dnsStatus: dnsStatus as unknown as Prisma.InputJsonObject, dnsCheckedAt: now },
      });
      for (const answer of answers) {
        if (!answer) continue;
        // The provider knows best whether it will send for this domain, and routing follows it.
        await tx.domainProviderVerification.updateMany({
          where: { domainId, providerId: answer.providerId },
          data: {
            status: answer.status,
            dnsRecords: answer.records as unknown as Prisma.InputJsonArray,
            checkedAt: now,
            verifiedAt: answer.status === 'verified' ? now : null,
          },
        });
      }
      return { ...present(await this.find(tx, domainId)), errors };
    });
  }

  /** The user states where the domain is set up. A wrong answer only makes that provider refuse. */
  setProviders(orgId: string, domainId: string, ids: string[], actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      await this.find(tx, domainId);
      const unique = [...new Set(ids)];
      if ((await tx.provider.count({ where: { id: { in: unique } } })) !== unique.length) {
        throw notFound('Provider');
      }
      const now = new Date();
      await tx.domainProviderVerification.deleteMany({
        where: { domainId, providerId: { notIn: unique } },
      });
      await tx.domainProviderVerification.createMany({
        data: unique.map((providerId) => ({
          organizationId: orgId,
          domainId,
          providerId,
          status: 'verified' as const,
          verifiedAt: now,
        })),
        // Keeps what the provider itself said about the domain.
        skipDuplicates: true,
      });
      await this.record(tx, actor, 'domain.providers_set', orgId, domainId, {
        ids: unique.join(','),
      });
      return present(await this.find(tx, domainId));
    });
  }

  remove(orgId: string, domainId: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const { name } = await this.find(tx, domainId);
      await tx.domain.delete({ where: { id: domainId } });
      await this.record(tx, actor, 'domain.deleted', orgId, domainId, { name });
    });
  }

  async listSenders(orgId: string, page: PageQuery) {
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.sender.findMany({ ...pageArgs(page), select: SENDER }),
    );
    return toPage(rows, page);
  }

  createSender(orgId: string, { email, displayName }: CreateSenderDto, actor: Actor) {
    const domainName = email.slice(email.lastIndexOf('@') + 1);
    return this.db.withTenant(orgId, async (tx) => {
      const domain = await tx.domain.findFirst({ where: { name: domainName } });
      if (!domain) throw new AppError('validation_failed', `Add the domain ${domainName} first`);
      const sender = await tx.sender.create({
        data: {
          organizationId: orgId,
          domainId: domain.id,
          email,
          ...(displayName && { displayName }),
        },
        select: SENDER,
      });
      await this.record(tx, actor, 'sender.created', orgId, sender.id, { email });
      return sender;
    });
  }

  updateSender(orgId: string, senderId: string, dto: UpdateSenderDto, actor: Actor) {
    const { displayName, ...rest } = dto;
    return this.db.withTenant(orgId, async (tx) => {
      const sender = await tx.sender.update({
        where: { id: senderId },
        data: { ...rest, ...(displayName !== undefined && { displayName: displayName || null }) },
        select: SENDER,
      });
      await this.record(tx, actor, 'sender.updated', orgId, senderId, { email: sender.email });
      return sender;
    });
  }

  removeSender(orgId: string, senderId: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const sender = await tx.sender.findUnique({ where: { id: senderId } });
      if (!sender) throw notFound('Sender');
      await tx.sender.delete({ where: { id: senderId } });
      await this.record(tx, actor, 'sender.deleted', orgId, senderId, { email: sender.email });
    });
  }

  private async find(tx: Tx, id: string) {
    const domain = await tx.domain.findUnique({ where: { id }, select: DOMAIN });
    if (!domain) throw notFound('Domain');
    return domain;
  }

  private record(
    tx: Tx,
    actor: Actor,
    action: string,
    organizationId: string,
    targetId: string,
    data: Record<string, string>,
  ) {
    const targetType = action.split('.')[0]!;
    return this.audit.record(tx, actor, { action, organizationId, targetType, targetId, data });
  }
}
