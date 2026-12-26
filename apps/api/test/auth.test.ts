import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, PASSWORD } from './harness.js';

const AUTH = '/manage/v1/auth';
let h: Harness;
beforeAll(async () => {
  h = await Harness.start();
});
afterAll(() => h.stop());

const refresh = (cookie: string) => h.call('post', `${AUTH}/refresh`, { cookie });
const me = (token: string) => h.call('get', `${AUTH}/me`, { token });

describe('login', () => {
  it('returns an access token and an HttpOnly cookie', async () => {
    const org = await h.createOrganization();
    const user = await h.createUser({ orgId: org.id });
    expect(user.cookie).toMatch(/HttpOnly/);
    expect(user.cookie).toMatch(/SameSite=Strict/);
    const response = await me(user.token);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      user: { email: user.email },
      organizations: [{ id: org.id, role: 'owner' }],
    });
    expect(JSON.stringify(response.body)).not.toContain('argon2');
  });

  it('answers the same for an unknown email and a wrong password', async () => {
    const user = await h.createUser();
    const wrong = await h.login(user.email, 'wrong password');
    const unknown = await h.login('nobody@example.test', 'wrong password');
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.error.code).toBe('invalid_credentials');
    expect({ ...wrong.body.error, requestId: '' }).toEqual({
      ...unknown.body.error,
      requestId: '',
    });
  });

  it('locks out guessing from one address without locking out the user elsewhere', async () => {
    const user = await h.createUser();
    const ip = '192.0.2.10';
    for (let i = 0; i < 5; i++) expect((await h.login(user.email, 'nope', ip)).status).toBe(401);
    const blocked = await h.login(user.email, PASSWORD, ip);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await h.login(user.email)).status).toBe(200);
  });

  it('rejects disabled users, including tokens they already hold', async () => {
    const user = await h.createUser();
    await h.db.client.user.update({ where: { id: user.id }, data: { status: 'disabled' } });
    expect((await me(user.token)).status).toBe(401);
    expect((await refresh(user.cookie)).status).toBe(401);
    expect((await h.login(user.email)).status).toBe(401);
  });

  it('keeps registration closed by default', async () => {
    const response = await h.call('post', `${AUTH}/register`, {
      body: { email: 'x@example.test', password: PASSWORD, name: 'X', organizationName: 'X' },
    });
    expect(response.body.error.code).toBe('registration_disabled');
  });
});

describe('refresh token rotation', () => {
  it('replaces the token on every use', async () => {
    const user = await h.createUser();
    const next = await refresh(user.cookie);
    expect(next.status).toBe(200);
    expect(next.cookie).not.toBe(user.cookie);
    expect((await me(next.body.accessToken)).status).toBe(200);
  });

  it('lets only one of several simultaneous refreshes win and keeps the session', async () => {
    const user = await h.createUser();
    const results = await Promise.all(Array.from({ length: 5 }, () => refresh(user.cookie)));
    const winners = results.filter((result) => result.status === 200);
    expect(winners).toHaveLength(1);
    expect(
      results
        .filter((result) => result.status !== 200)
        .every((result) => result.body.error.code === 'refresh_conflict'),
    ).toBe(true);
    expect((await refresh(winners[0]!.cookie!)).status).toBe(200);
  });

  it('ends the whole session when a used token is replayed later', async () => {
    const user = await h.createUser();
    const next = await refresh(user.cookie);
    await h.db.client.refreshToken.updateMany({
      where: { userId: user.id, usedAt: { not: null } },
      data: { usedAt: new Date(Date.now() - 60_000) },
    });
    expect((await refresh(user.cookie)).status).toBe(401);
    expect((await refresh(next.cookie!)).status).toBe(401);
  });

  it('ends the session on logout', async () => {
    const user = await h.createUser();
    expect((await h.call('post', `${AUTH}/logout`, { cookie: user.cookie })).status).toBe(204);
    expect((await refresh(user.cookie)).status).toBe(401);
  });
});

it('ends other sessions when the password changes', async () => {
  const user = await h.createUser();
  const other = await h.login(user.email);
  const changed = await h.call('post', `${AUTH}/change-password`, {
    token: user.token,
    body: { currentPassword: PASSWORD, newPassword: 'another long password' },
  });
  expect(changed.status).toBe(200);
  expect((await me(other.body.accessToken)).status).toBe(401);
  expect((await refresh(other.cookie!)).status).toBe(401);
  expect((await me(changed.body.accessToken)).status).toBe(200);
  expect((await h.login(user.email)).status).toBe(401);
  expect((await h.login(user.email, 'another long password')).status).toBe(200);
});

it('lets only one of several simultaneous password changes win', async () => {
  const user = await h.createUser();
  const passwords = ['first new password', 'second new password', 'third new password'];
  const results = await Promise.all(
    passwords.map((newPassword) =>
      h.call('post', `${AUTH}/change-password`, {
        token: user.token,
        body: { currentPassword: PASSWORD, newPassword },
      }),
    ),
  );
  expect(results.map(({ status }) => status).sort()).toEqual([200, 401, 401]);
});

it('returns the standard error format with a request id', async () => {
  const response = await h.call('post', `${AUTH}/login`, { body: { email: 'bad', extra: 1 } });
  expect(response.status).toBe(400);
  expect(response.body.error.code).toBe('validation_failed');
  expect(response.body.error.requestId).toBe(response.headers['x-request-id']);
  const fields = (response.body.error.details as { field: string }[]).map(({ field }) => field);
  expect(fields.sort()).toEqual(['email', 'extra', 'password']);
});

it('reports health without authentication', async () => {
  expect((await h.call('get', '/health/live')).status).toBe(200);
  expect((await h.call('get', '/health/ready')).status).toBe(200);
});

it('creates an account and organization when registration is open', async () => {
  const open = await Harness.start({ ALLOW_REGISTRATION: 'true' });
  try {
    const body = {
      email: ` New-${Date.now()}@Example.test`,
      password: PASSWORD,
      name: 'New',
      organizationName: 'New Org',
    };
    const response = await open.call('post', `${AUTH}/register`, { body });
    expect(response.status).toBe(201);
    const profile = await open.call('get', `${AUTH}/me`, { token: response.body.accessToken });
    expect(profile.body.organizations).toMatchObject([{ name: 'New Org', role: 'owner' }]);
    expect((await open.call('post', `${AUTH}/register`, { body })).status).toBe(409);
  } finally {
    await open.stop();
  }
});
