import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, PASSWORD } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await Harness.start();
});
afterAll(() => h.stop());

const orgPath = (id: string) => `/manage/v1/orgs/${id}`;

async function orgWith(role: 'owner' | 'admin' | 'developer' | 'viewer') {
  const org = await h.createOrganization();
  return { path: orgPath(org.id), org, user: await h.createUser({ orgId: org.id, role }) };
}

describe('roles', () => {
  it.each([
    ['viewer', 403, 403, 403],
    ['developer', 201, 403, 403],
    ['admin', 201, 201, 200],
    ['owner', 201, 201, 200],
  ] as const)('%s: project %i, invitation %i, audit log %i', async (role, project, invite, log) => {
    const { path, user } = await orgWith(role);
    const { token } = user;
    const body = { email: 'someone@example.test', role: 'viewer' };
    expect((await h.call('get', `${path}/projects`, { token })).status).toBe(200);
    expect((await h.call('post', `${path}/projects`, { token, body: { name: 'P' } })).status).toBe(
      project,
    );
    expect((await h.call('post', `${path}/invitations`, { token, body })).status).toBe(invite);
    expect((await h.call('get', `${path}/audit-logs`, { token })).status).toBe(log);
  });

  it('lets only super admins create organizations', async () => {
    const { user } = await orgWith('owner');
    const admin = await h.createUser({ superAdmin: true });
    const create = (token: string) =>
      h.call('post', '/manage/v1/orgs', { token, body: { name: 'New' } });
    expect((await create(user.token)).status).toBe(403);
    expect((await create(admin.token)).status).toBe(201);
  });
});

describe('owners', () => {
  it('cannot be created, changed or removed by an admin', async () => {
    const { path, org, user: admin } = await orgWith('admin');
    const owner = await h.createUser({ orgId: org.id, role: 'owner' });
    const { token } = admin;
    const results = await Promise.all([
      h.call('patch', `${path}/members/${admin.memberId}`, { token, body: { role: 'owner' } }),
      h.call('patch', `${path}/members/${owner.memberId}`, { token, body: { role: 'viewer' } }),
      h.call('delete', `${path}/members/${owner.memberId}`, { token }),
      h.call('post', `${path}/invitations`, { token, body: { email: 'a@b.test', role: 'owner' } }),
    ]);
    expect(results.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
  });

  it('have invitations that an admin cannot revoke or replace', async () => {
    const { path, org, user: owner } = await orgWith('owner');
    const admin = await h.createUser({ orgId: org.id, role: 'admin' });
    const invite = (token: string, role: string) =>
      h.call('post', `${path}/invitations`, { token, body: { email: 'boss@example.test', role } });
    const { id } = (await invite(owner.token, 'owner')).body;
    expect((await invite(admin.token, 'viewer')).status).toBe(403);
    const revoke = (token: string) => h.call('delete', `${path}/invitations/${id}`, { token });
    expect((await revoke(admin.token)).status).toBe(403);
    expect((await revoke(owner.token)).status).toBe(204);
  });

  it('never drop to zero, even when two leave at once', async () => {
    const { path, org, user: first } = await orgWith('owner');
    const second = await h.createUser({ orgId: org.id, role: 'owner' });
    const results = await Promise.all(
      [first, second].map(({ memberId, token }) =>
        h.call('delete', `${path}/members/${memberId}`, { token }),
      ),
    );
    expect(results.map(({ status }) => status).sort()).toEqual([204, 409]);
  });
});

describe('invitations', () => {
  it('cannot be used to flood someone with emails', async () => {
    const { path, user } = await orgWith('owner');
    const body = { email: 'flooded@example.test', role: 'viewer' };
    const invite = () => h.call('post', `${path}/invitations`, { token: user.token, body });
    for (let count = 0; count < 5; count++) expect((await invite()).status).toBe(201);
    expect((await invite()).status).toBe(429);
  });

  const accept = (body: object) => h.call('post', '/manage/v1/auth/accept-invitation', { body });

  it('create an account and work once', async () => {
    const { path, user } = await orgWith('owner');
    const email = `${randomUUID()}@example.test`;
    const invited = await h.call('post', `${path}/invitations`, {
      token: user.token,
      body: { email, role: 'developer' },
    });
    const { token } = invited.body;
    expect((await accept({ token, password: 'short', name: 'N' })).status).toBe(400);
    const joined = await accept({ token, password: PASSWORD, name: 'N' });
    expect(joined.status).toBe(200);
    expect((await h.call('get', path, { token: joined.body.accessToken })).status).toBe(200);
    expect((await accept({ token, password: PASSWORD, name: 'N' })).status).toBe(404);
    const list = await h.call('get', `${path}/invitations`, { token: user.token });
    expect(list.body.data).toEqual([]);
  });

  it('require the password of an existing account', async () => {
    const { path, user } = await orgWith('owner');
    const existing = await h.createUser();
    const { body } = await h.call('post', `${path}/invitations`, {
      token: user.token,
      body: { email: existing.email, role: 'viewer' },
    });
    expect((await accept({ token: body.token, password: 'not the password' })).status).toBe(401);
    expect((await accept({ token: body.token, password: PASSWORD })).status).toBe(200);
  });

  it('leave one valid token when the same email is invited at once', async () => {
    const { path, user } = await orgWith('owner');
    const body = { email: `${randomUUID()}@example.test`, role: 'viewer' };
    await Promise.all(
      Array.from({ length: 4 }, () =>
        h.call('post', `${path}/invitations`, { token: user.token, body }),
      ),
    );
    const list = await h.call('get', `${path}/invitations`, { token: user.token });
    expect(list.body.data).toHaveLength(1);
  });

  it('stop working while the organization is suspended', async () => {
    const { path, org, user } = await orgWith('owner');
    const email = `${randomUUID()}@example.test`;
    const { token } = (
      await h.call('post', `${path}/invitations`, {
        token: user.token,
        body: { email, role: 'viewer' },
      })
    ).body;
    await h.db.withTenant(org.id, (tx) =>
      tx.organization.update({ where: { id: org.id }, data: { status: 'suspended' } }),
    );
    expect((await accept({ token, password: PASSWORD, name: 'N' })).status).toBe(404);
    expect(await h.db.client.user.count({ where: { email } })).toBe(0);
  });

  it('stop working when revoked or replaced', async () => {
    const { path, user } = await orgWith('owner');
    const invite = () =>
      h.call('post', `${path}/invitations`, {
        token: user.token,
        body: { email: 'again@example.test', role: 'viewer' },
      });
    const first = await invite();
    const second = await invite();
    await h.call('delete', `${path}/invitations/${second.body.id}`, { token: user.token });
    for (const { body } of [first, second]) {
      expect((await accept({ token: body.token, password: PASSWORD, name: 'N' })).status).toBe(404);
    }
  });
});
