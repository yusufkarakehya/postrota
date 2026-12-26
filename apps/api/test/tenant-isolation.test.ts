import { createDatabase } from '@postrota/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_ENV } from './env.js';
import { Harness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await Harness.start();
});
afterAll(() => h.stop());

async function tenant() {
  const org = await h.createOrganization();
  const { token, memberId } = await h.createUser({ orgId: org.id });
  const path = `/manage/v1/orgs/${org.id}`;
  const project = (await h.call('post', `${path}/projects`, { token, body: { name: 'P' } })).body;
  const keys = `${path}/projects/${project.id}/api-keys`;
  const key = (await h.call('post', keys, { token, body: { name: 'K', scopes: ['emails:read'] } }))
    .body;
  return { org, token, memberId, path, project, key };
}

describe('over HTTP', () => {
  it('hides other organizations completely', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    for (const suffix of ['', '/members', '/projects', '/audit-logs', '/invitations']) {
      const response = await h.call('get', theirs.path + suffix, { token: mine.token });
      expect(response.status, suffix).toBe(404);
    }
    const list = await h.call('get', '/manage/v1/orgs', { token: mine.token });
    expect(list.body.data.map(({ id }) => id)).toEqual([mine.org.id]);
  });

  it("rejects another organization's ids under my own path", async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    const { token } = mine;
    const foreign = `${mine.path}/projects/${theirs.project.id}`;
    const results = await Promise.all([
      h.call('get', foreign, { token }),
      h.call('patch', foreign, { token, body: { name: 'stolen' } }),
      h.call('delete', foreign, { token }),
      h.call('get', `${foreign}/api-keys`, { token }),
      h.call('post', `${foreign}/api-keys`, {
        token,
        body: { name: 'K', scopes: ['emails:send'] },
      }),
      h.call('delete', `${foreign}/api-keys/${theirs.key.id}`, { token }),
      h.call('post', `${foreign}/api-keys/${theirs.key.id}/rotate`, { token, body: {} }),
      h.call('delete', `${mine.path}/members/${theirs.memberId}`, { token }),
    ]);
    expect(results.map(({ status }) => status)).toEqual(Array(8).fill(404));
    expect((await h.call('get', '/v1/project', { token: theirs.key.key })).status).toBe(200);
  });
});

describe('in the database', () => {
  it('returns nothing when the tenant was not set', async () => {
    await tenant();
    expect(await h.db.client.project.count()).toBe(0);
    expect(await h.db.client.organization.count()).toBe(0);
  });

  it('blocks reads, writes and inserts across tenants even without a where clause', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    await h.db.withTenant(mine.org.id, async (tx) => {
      expect((await tx.project.findMany()).map(({ id }) => id)).toEqual([mine.project.id]);
      const update = await tx.project.updateMany({ data: { description: 'x' } });
      expect(update.count).toBe(1);
    });
    await expect(
      h.db.withTenant(mine.org.id, (tx) =>
        tx.project.create({ data: { organizationId: theirs.org.id, name: 'planted' } }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('does not leak the tenant to the next query on the same connection', async () => {
    const mine = await tenant();
    await Promise.all(
      Array.from({ length: 30 }, () => h.db.withTenant(mine.org.id, (tx) => tx.project.count())),
    );
    const counts = await Promise.all(Array.from({ length: 30 }, () => h.db.client.project.count()));
    expect(new Set(counts)).toEqual(new Set([0]));
  });

  it('covers every table that belongs to an organization', async () => {
    const unprotected = await h.db.client.$queryRaw`
      SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace
        AND (a.attname = 'organizationId' OR (c.relname = 'organizations' AND a.attname = 'id'))
        AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`;
    expect(unprotected).toEqual([]);
  });

  it('keeps audit logs append-only', async () => {
    const mine = await tenant();
    await expect(h.db.withTenant(mine.org.id, (tx) => tx.auditLog.deleteMany())).rejects.toThrow(
      /permission denied/,
    );
  });

  it('refuses to start with the owner role', async () => {
    const owner = createDatabase(TEST_ENV.ownerUrl);
    await expect(owner.assertRestrictedRole()).rejects.toThrow(/must use a role/);
    await owner.client.$disconnect();
    await expect(Harness.start({ DATABASE_URL: TEST_ENV.ownerUrl })).rejects.toThrow(
      /must use a role/,
    );
  });
});
