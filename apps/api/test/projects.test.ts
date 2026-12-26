import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Harness } from './harness.js';

let h: Harness;
let token: string;
let projects: string;
let orgId: string;
beforeAll(async () => {
  h = await Harness.start();
});
afterAll(() => h.stop());
beforeEach(async () => {
  orgId = (await h.createOrganization()).id;
  token = (await h.createUser({ orgId })).token;
  projects = `/manage/v1/orgs/${orgId}/projects`;
});

const createProject = async (name = 'Mira') =>
  (await h.call('post', projects, { token, body: { name } })).body;
const createKey = (projectId: string, body: object = {}) =>
  h.call('post', `${projects}/${projectId}/api-keys`, {
    token,
    body: { name: 'Server', scopes: ['emails:send'], ...body },
  });
const useKey = (key: string, ip?: string) =>
  h.call('get', '/v1/project', { token: key, ...(ip && { ip }) });

describe('projects', () => {
  it('are created, updated and archived', async () => {
    const { id } = await createProject();
    expect((await h.call('post', projects, { token, body: { name: 'Mira' } })).status).toBe(409);
    const updated = await h.call('patch', `${projects}/${id}`, {
      token,
      body: { status: 'paused' },
    });
    expect(updated.body).toMatchObject({ name: 'Mira', status: 'paused' });
    expect(
      (await h.call('patch', `${projects}/${id}`, { token, body: { name: null } })).status,
    ).toBe(400);
    expect((await h.call('delete', `${projects}/${id}`, { token })).status).toBe(204);
    expect((await createKey(id)).status).toBe(409);
  });

  it('are paged newest first', async () => {
    for (const name of ['A', 'B', 'C']) await createProject(name);
    const first = await h.call('get', `${projects}?limit=2`, { token });
    expect(first.body.data.map(({ name }) => name)).toEqual(['C', 'B']);
    const second = await h.call('get', `${projects}?limit=2&cursor=${first.body.nextCursor}`, {
      token,
    });
    expect(second.body.data.map(({ name }) => name)).toEqual(['A']);
    expect(second.body.nextCursor).toBeNull();
  });
});

describe('API keys', () => {
  it('work, are shown once and are stored only as a hash', async () => {
    const { id } = await createProject();
    const created = await createKey(id);
    expect(created.status).toBe(201);
    expect((await useKey(created.body.key)).body).toMatchObject({ id, name: 'Mira' });

    const list = await h.call('get', `${projects}/${id}/api-keys`, { token });
    const secret = created.body.key.split('_')[2]!;
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(list.body.data[0]!.lastUsedAt).not.toBeNull();
    const row = await h.db.withTenant(orgId, (tx) => tx.apiKey.findFirstOrThrow());
    expect(JSON.stringify(row)).not.toContain(secret);
  });

  it('stop working when revoked, expired or when the project is archived', async () => {
    const { id } = await createProject();
    const [revoked, expired, archived] = [
      (await createKey(id)).body,
      (await createKey(id)).body,
      (await createKey(id)).body,
    ];
    await h.call('delete', `${projects}/${id}/api-keys/${revoked.id}`, { token });
    await h.db.withTenant(orgId, (tx) =>
      tx.apiKey.update({ where: { id: expired.id }, data: { expiresAt: new Date(0) } }),
    );
    expect((await useKey(revoked.key)).status).toBe(401);
    expect((await useKey(expired.key)).status).toBe(401);
    expect((await useKey(archived.key)).status).toBe(200);
    await h.call('delete', `${projects}/${id}`, { token });
    expect((await useKey(archived.key)).status).toBe(401);
  });

  it('rotate with and without a grace period', async () => {
    const { id } = await createProject();
    const rotate = async (keyId: string, body: object) =>
      (await h.call('post', `${projects}/${id}/api-keys/${keyId}/rotate`, { token, body })).body;
    const first = (await createKey(id)).body;
    const second = await rotate(first.id, { graceSeconds: 60 });
    expect((await useKey(first.key)).status).toBe(200);
    const third = await rotate(second.id, {});
    expect((await useKey(second.key)).status).toBe(401);
    expect((await useKey(third.key)).status).toBe(200);
  });

  it('are validated on creation', async () => {
    const { id } = await createProject();
    expect((await createKey(id, { scopes: ['admin'] })).status).toBe(400);
    expect((await createKey(id, { scopes: [] })).status).toBe(400);
    expect((await createKey(id, { expiresAt: '2020-01-01T00:00:00Z' })).status).toBe(400);
  });

  it('and user tokens are not interchangeable', async () => {
    const { id } = await createProject();
    const { key } = (await createKey(id)).body;
    expect((await h.call('get', projects, { token: key })).status).toBe(401);
    expect((await useKey(token)).status).toBe(401);
  });

  it('are rate limited even when the header is missing', async () => {
    const ip = '192.0.2.78';
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      statuses.push((await h.call('get', '/v1/project', { ip })).status);
    }
    expect(statuses.at(0)).toBe(401);
    expect(statuses.at(-1)).toBe(429);
  });

  it('cannot be guessed at speed', async () => {
    const ip = '192.0.2.77';
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await useKey('btg_nope', ip)).status);
    expect(statuses.slice(0, 30).every((status) => status === 401)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});

it('writes an audit log without secrets', async () => {
  const { id } = await createProject();
  const { key } = (await createKey(id)).body;
  const { body } = await h.call('get', `/manage/v1/orgs/${orgId}/audit-logs`, { token });
  expect(body.data.map(({ action }) => action)).toEqual(['api_key.created', 'project.created']);
  expect(JSON.stringify(body)).not.toContain(key.split('_')[2]);
});
