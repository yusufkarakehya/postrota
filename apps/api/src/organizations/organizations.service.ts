import { Inject, Injectable } from '@nestjs/common';
import type { Database, Tx, User } from '@postrota/database';
import { AppError, generateToken, hashToken, notFound, type RoleKey } from '@postrota/shared';
import type { UserAuth } from '../access/access.js';
import { pageArgs, toPage, type PageQuery } from '../common/pagination.js';
import { CONFIG, type Config } from '../config.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import { RateLimiter } from '../infra/rate-limiter.js';
import { SystemMailService } from '../system/system-mail.service.js';
import type { CreateInvitationDto } from './organizations.dto.js';

const INVITATION_MS = 7 * 24 * 60 * 60 * 1000;

const ORGANIZATION = { id: true, name: true, status: true, createdAt: true } as const;
const MEMBER = {
  id: true,
  createdAt: true,
  user: { select: { id: true, email: true, name: true, status: true } },
  role: { select: { key: true } },
} as const;
const INVITATION = {
  id: true,
  email: true,
  expiresAt: true,
  createdAt: true,
  role: { select: { key: true } },
} as const;

const flattenRole = <T extends { role: { key: string } }>({ role, ...rest }: T) => ({
  ...rest,
  role: role.key,
});

@Injectable()
export class OrganizationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
    private readonly mail: SystemMailService,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
  ) {}

  async list(user: User, page: PageQuery) {
    const { where, ...args } = pageArgs(page);
    const rows = await this.db.withSystem((tx) =>
      tx.organization.findMany({
        ...args,
        where: { ...where, ...(!user.isSuperAdmin && { members: { some: { userId: user.id } } }) },
        select: ORGANIZATION,
      }),
    );
    return toPage(rows, page);
  }

  async create(user: User, name: string, actor: Actor) {
    // Otherwise closed registration could be bypassed by members creating organizations.
    if (!user.isSuperAdmin) {
      throw new AppError('forbidden', 'Only platform administrators can create organizations');
    }
    return this.db.withSystem(async (tx) => {
      const organization = await tx.organization.create({ data: { name }, select: ORGANIZATION });
      await tx.organizationMember.create({
        data: {
          organizationId: organization.id,
          userId: user.id,
          roleId: await this.roleId(tx, 'owner'),
        },
      });
      await this.audit.record(tx, actor, {
        action: 'organization.created',
        organizationId: organization.id,
      });
      return organization;
    });
  }

  get(orgId: string) {
    return this.db.withTenant(orgId, (tx) =>
      tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: ORGANIZATION }),
    );
  }

  update(orgId: string, name: string, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const organization = await tx.organization.update({
        where: { id: orgId },
        data: { name },
        select: ORGANIZATION,
      });
      await this.audit.record(tx, actor, {
        action: 'organization.updated',
        organizationId: orgId,
        data: { name },
      });
      return organization;
    });
  }

  async listMembers(orgId: string, page: PageQuery) {
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.organizationMember.findMany({ ...pageArgs(page), select: MEMBER }),
    );
    return toPage(rows.map(flattenRole), page);
  }

  updateMember(orgId: string, memberId: string, role: RoleKey, auth: UserAuth, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const member = await this.lockMember(tx, orgId, memberId, auth);
      if (role === 'owner') this.assertOwner(auth);
      if (member.role.key === 'owner' && role !== 'owner') await this.assertAnotherOwner(tx);
      const updated = await tx.organizationMember.update({
        where: { id: memberId },
        data: { roleId: await this.roleId(tx, role) },
        select: MEMBER,
      });
      await this.audit.record(tx, actor, {
        action: 'member.role_changed',
        organizationId: orgId,
        targetType: 'member',
        targetId: memberId,
        data: { from: member.role.key, to: role },
      });
      return flattenRole(updated);
    });
  }

  removeMember(orgId: string, memberId: string, auth: UserAuth, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const member = await this.lockMember(tx, orgId, memberId, auth);
      if (member.role.key === 'owner') await this.assertAnotherOwner(tx);
      await tx.organizationMember.delete({ where: { id: memberId } });
      await this.audit.record(tx, actor, {
        action: 'member.removed',
        organizationId: orgId,
        targetType: 'user',
        targetId: member.userId,
      });
    });
  }

  async listInvitations(orgId: string, page: PageQuery) {
    const { where, ...args } = pageArgs(page);
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.invitation.findMany({
        ...args,
        where: { ...where, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        select: INVITATION,
      }),
    );
    return toPage(rows.map(flattenRole), page);
  }

  /** The link is only shown when it could not be sent: whoever has it can join as that person. */
  async invite(orgId: string, { email, role }: CreateInvitationDto, auth: UserAuth, actor: Actor) {
    if (role === 'owner') this.assertOwner(auth);
    // These emails leave from the address of the platform, with a name the organization chooses.
    await this.limiter.consume(`invite:${orgId}`, 50, 60 * 60);
    await this.limiter.consume(`invite-to:${email}`, 5, 24 * 60 * 60);
    const invitation = await this.db.withTenant(orgId, async (tx) => {
      await this.lockOrganization(tx, orgId);
      const member = await tx.organizationMember.findFirst({ where: { user: { email } } });
      if (member) throw new AppError('conflict', 'This user is already a member');
      const pendingOwner = await tx.invitation.findFirst({
        where: { email, acceptedAt: null, revokedAt: null, role: { key: 'owner' } },
      });
      if (pendingOwner) this.assertOwner(auth);
      await tx.invitation.updateMany({
        where: { email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const token = generateToken();
      const invitation = await tx.invitation.create({
        data: {
          organizationId: orgId,
          email,
          roleId: await this.roleId(tx, role),
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + INVITATION_MS),
        },
        select: INVITATION,
      });
      await this.audit.record(tx, actor, {
        action: 'invitation.created',
        organizationId: orgId,
        targetType: 'invitation',
        targetId: invitation.id,
        data: { email, role },
      });
      const { name } = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
      return { ...flattenRole(invitation), organizationName: name, token };
    });
    const { organizationName, token, ...rest } = invitation;
    const url = `${this.config.PANEL_URL}/accept-invitation#${token}`;
    const data = { organizationName, actionUrl: url };
    const emailSent = await this.mail.send('invitation', email, data);
    return { ...rest, emailSent, token: emailSent ? null : token, url: emailSent ? null : url };
  }

  revokeInvitation(
    orgId: string,
    invitationId: string,
    auth: UserAuth,
    actor: Actor,
  ): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const invitation = await tx.invitation.findUnique({
        where: { id: invitationId },
        include: { role: true },
      });
      if (invitation?.role.key === 'owner') this.assertOwner(auth);
      const { count } = await tx.invitation.updateMany({
        where: { id: invitationId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) throw notFound('Invitation');
      await this.audit.record(tx, actor, {
        action: 'invitation.revoked',
        organizationId: orgId,
        targetType: 'invitation',
        targetId: invitationId,
      });
    });
  }

  async listAuditLogs(orgId: string, page: PageQuery) {
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.auditLog.findMany({
        ...pageArgs(page),
        omit: { organizationId: true, userId: true },
        include: { user: { select: { id: true, email: true, name: true } } },
      }),
    );
    return toPage(rows, page);
  }

  private async lockMember(tx: Tx, orgId: string, memberId: string, auth: UserAuth) {
    await this.lockOrganization(tx, orgId);
    const member = await tx.organizationMember.findUnique({
      where: { id: memberId },
      include: { role: true },
    });
    if (!member) throw notFound('Member');
    if (member.role.key === 'owner') this.assertOwner(auth);
    return member;
  }

  /** Serializes membership changes: no lost last owner, no duplicate pending invitations. */
  private async lockOrganization(tx: Tx, orgId: string) {
    await tx.$queryRaw`SELECT 1 FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
  }

  private assertOwner(auth: UserAuth) {
    if (!auth.isOwner) throw new AppError('forbidden', 'Only owners can manage owners');
  }

  private async assertAnotherOwner(tx: Tx) {
    const owners = await tx.organizationMember.count({ where: { role: { key: 'owner' } } });
    if (owners < 2) throw new AppError('last_owner', 'An organization needs at least one owner');
  }

  private async roleId(tx: Tx, key: RoleKey) {
    return (await tx.role.findUniqueOrThrow({ where: { key } })).id;
  }
}
