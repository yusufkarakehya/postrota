import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openContent } from '@postrota/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_ENV } from './env.js';
import { Harness, keyring, PASSWORD, type Response, type Body } from './harness.js';

/**
 * Runs after all other files: the system email is a setting of the whole platform, and while it is
 * set every login needs a code.
 */
let h: Harness;
let t: Awaited<ReturnType<Harness['tenant']>>;
beforeAll(async () => {
  h = await Harness.start();
});
const clear = () => h.db.client.systemSetting.deleteMany();
afterAll(async () => {
  await clear();
  await h.stop();
});
beforeEach(async () => {
  await clear();
  t = await h.tenant();
});

const configure = async () => {
  const { token } = await h.createUser({ superAdmin: true });
  const body = { projectId: t.project.id, from: 'noreply@example.com', locale: 'en' };
  const set = (value: object) =>
    h.call('put', '/manage/v1/system/email', { token, body: { ...body, ...value } });
  expect((await set({ from: 'x@evil.com' })).status).toBe(403);
  expect((await set({})).status).toBe(200);
  return token;
};

describe('system emails', () => {
  const lastEmail = () =>
    h.db
      .withTenant(t.orgId, (tx) => tx.email.findFirst({ orderBy: { id: 'desc' } }))
      .then((email) => email && { ...email, ...openContent(keyring, email) });
  it('are configured by platform administrators only', async () => {
    const response = await h.call('get', '/manage/v1/system/email', { token: t.token });
    expect(response.status).toBe(403);
  });

  it('bring an invitation', async () => {
    await configure();
    const { body } = await t.manage.post('/invitations', { email: 'new@x.net', role: 'viewer' });
    // Only the invited person gets the link.
    expect(body).toMatchObject({ emailSent: true, token: null, url: null });
    const email = await lastEmail();
    expect(email).toMatchObject({ to: ['new@x.net'], priority: 'high' });
    expect(email!.text).toMatch(/\/accept-invitation#[\w-]+/);
  });

  it('cannot be redirected by the organization that sends them', async () => {
    await configure();
    const admin = await h.createUser({ superAdmin: true });
    const other = await h.tenant();
    const changes = [
      [`/projects/${t.project.id}/providers`, { ids: [t.provider.id] }],
      [`/domains/${t.domain.id}/providers`, { ids: [t.provider.id] }],
    ] as const;
    for (const [url, body] of changes) {
      expect((await t.manage.put(url, body)).status).toBe(403);
      const allowed = await h.call('put', t.path + url, { token: admin.token, body });
      expect(allowed.status).toBeLessThan(300);
    }
    const provider = { name: 'Mine', type: 'fake' };
    expect((await t.manage.post('/providers', provider)).status).toBe(403);
    expect((await t.manage.get('/providers')).status).toBe(200);
    expect((await other.manage.post('/providers', provider)).status).toBe(201);
  });

  it('let a user choose a new password once', async () => {
    await configure();
    const user = await h.createUser({ orgId: t.orgId });
    const forgot = (email: string) =>
      h.call('post', '/manage/v1/auth/forgot-password', { body: { email } });
    expect((await forgot('nobody@example.test')).status).toBe(204);
    expect((await forgot(user.email)).status).toBe(204);
    await expect.poll(async () => (await lastEmail())?.text).toContain('/reset-password#');
    expect((await lastEmail())!.to).toEqual([user.email]);
    const token = /#([\w-]+)/.exec((await lastEmail())!.text!)![1]!;
    const reset = () =>
      h.call('post', '/manage/v1/auth/reset-password', {
        body: { token, password: 'a brand new password' },
      });
    expect((await reset()).status).toBe(204);
    expect((await reset()).status).toBe(404);
    expect((await h.login(user.email, PASSWORD)).status).toBe(401);
    expect((await h.login(user.email, 'a brand new password')).status).toBe(200);
    expect((await h.call('get', '/manage/v1/auth/me', { token: user.token })).status).toBe(401);
  });
});

describe('login codes', () => {
  const AUTH = '/manage/v1/auth';
  const tokenOf = ({ body }: Response<Body>) =>
    (body as unknown as { verification: { token: string } }).verification.token;
  const codeFor = async (email: string) =>
    /\b\d{6}\b/.exec((await h.lastEmailTo(email))!.text!)![0];
  const verify = (token: string, code: string, trustDevice = false) =>
    h.call('post', `${AUTH}/login/verify`, { body: { token, code, trustDevice } });
  const wrong = (code: string) => (code === '000000' ? '000001' : '000000');

  it('are not asked for while no email can be sent', async () => {
    const user = await h.createUser();
    expect((await h.enterPassword(user.email)).body.accessToken).toBeTruthy();
  });

  it('are needed after the password, and work once', async () => {
    const user = await h.createUser();
    await configure();
    const first = await h.enterPassword(user.email);
    expect(first).toMatchObject({ status: 200, cookie: undefined });
    expect(first.body).toEqual({ verification: { token: tokenOf(first), emailSent: true } });
    const email = await h.lastEmailTo(user.email);
    const code = await codeFor(user.email);
    expect(email).toMatchObject({ priority: 'high' });
    expect(email!.subject).not.toContain(code);

    const token = tokenOf(first);
    expect((await verify(token, wrong(code))).body.error.code).toBe('invalid_login_code');
    const { body, cookie } = await verify(token, code);
    expect(cookie).toContain('postrota_refresh=');
    expect((await h.call('get', `${AUTH}/me`, { token: body.accessToken })).status).toBe(200);
    expect((await verify(token, code)).body.error.code).toBe('login_code_expired');
    expect((await h.enterPassword(user.email, 'wrong password')).status).toBe(401);
  });

  it('stop working after five wrong tries, also in parallel', async () => {
    const user = await h.createUser();
    await configure();
    const token = tokenOf(await h.enterPassword(user.email));
    const code = await codeFor(user.email);
    const answers = await Promise.all(Array.from({ length: 8 }, () => verify(token, wrong(code))));
    const codes = answers.map(({ body }) => body.error.code);
    expect(codes.filter((item) => item === 'invalid_login_code')).toHaveLength(5);
    expect((await verify(token, code)).body.error.code).toBe('login_code_expired');
  });

  it('belong to one login and expire', async () => {
    const [user, other] = [await h.createUser(), await h.createUser()];
    await configure();
    const token = tokenOf(await h.enterPassword(user.email));
    await h.enterPassword(other.email);
    const [code, foreign] = [await codeFor(user.email), await codeFor(other.email)];
    if (code !== foreign) expect((await verify(token, foreign)).status).toBe(401);
    await h.db.client.loginCode.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(0) },
    });
    expect((await verify(token, code)).body.error.code).toBe('login_code_expired');
  });

  it('are skipped on a trusted device until the password changes', async () => {
    const [user, other] = [await h.createUser(), await h.createUser()];
    await configure();
    const token = tokenOf(await h.enterPassword(user.email));
    const trusted = await verify(token, await codeFor(user.email), true);
    expect(trusted.cookie).toMatch(/^postrota_device=.*HttpOnly.*SameSite=Strict/);
    const login = ({ email }: { email: string }, password = PASSWORD) =>
      h.call('post', `${AUTH}/login`, { body: { email, password }, cookie: trusted.cookie! });
    expect((await login(user)).body.accessToken).toBeTruthy();
    // The cookie of one person is worth nothing for another account.
    expect((await login(other)).body).toHaveProperty('verification');
    const newPassword = 'another long password';
    const changed = await h.call('post', `${AUTH}/change-password`, {
      token: trusted.body.accessToken,
      body: { currentPassword: PASSWORD, newPassword },
    });
    expect(changed.status).toBe(200);
    expect((await login(user, newPassword)).body).toHaveProperty('verification');
  });

  it('are needed for an invitation to an existing account', async () => {
    const user = await h.createUser();
    await configure();
    await t.manage.post('/invitations', { email: user.email, role: 'viewer' });
    const token = /#([\w-]+)/.exec((await h.lastEmailTo(user.email))!.text!)![1];
    const accepted = await h.call('post', `${AUTH}/accept-invitation`, {
      body: { token, password: PASSWORD },
    });
    const session = await verify(tokenOf(accepted), await codeFor(user.email));
    const me = await h.call('get', `${AUTH}/me`, { token: session.body.accessToken });
    expect(me.body.organizations).toMatchObject([{ id: t.orgId, role: 'viewer' }]);
  });

  it('can be made on the server when no email arrives', async () => {
    const user = await h.createUser();
    await configure();
    await h.db.withTenant(t.orgId, (tx) =>
      tx.project.update({ where: { id: t.project.id }, data: { status: 'paused' } }),
    );
    const first = await h.enterPassword(user.email);
    expect(first.body.verification).toMatchObject({ emailSent: false });
    const script = fileURLToPath(new URL('../dist/login-code.js', import.meta.url));
    const output = execFileSync(process.execPath, [script, user.email], {
      env: { ...process.env, DATABASE_URL: TEST_ENV.databaseUrl },
      encoding: 'utf8',
    });
    const code = output.split('\n')[0]!;
    expect(code).toMatch(/^([0-9a-f]{4}-){4}[0-9a-f]{4}$/);
    const token = tokenOf(first);
    expect((await verify(token, 'ffff-ffff-ffff-ffff-ffff')).status).toBe(401);
    expect((await verify(token, code)).body.accessToken).toBeTruthy();
    const second = tokenOf(await h.enterPassword(user.email));
    expect((await verify(second, code)).status).toBe(401);
  });
});
