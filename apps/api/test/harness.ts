import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createDatabase, hashPassword, type Database } from '@postrota/database';
import { API_KEY_SCOPES, Keyring, openContent, type RoleKey } from '@postrota/shared';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TEST_ENV } from './env.js';

export const PASSWORD = 'correct horse battery';
const passwordHash = hashPassword(PASSWORD);
const ENCRYPTION_KEYS = `1:${'0'.repeat(64)}`;
export const keyring = new Keyring(ENCRYPTION_KEYS);

export interface Response<T = Record<string, unknown>> {
  status: number;
  body: T;
  text: string;
  headers: Record<string, string>;
  cookie: string | undefined;
}
export interface Body {
  id: string;
  key: string;
  token: string;
  accessToken: string;
  data: { id: string; [field: string]: unknown }[];
  nextCursor: string | null;
  error: { code: string; details: unknown; requestId: string };
  [field: string]: unknown;
}

export class Harness {
  private nextIp = 1;
  private constructor(
    readonly app: NestExpressApplication,
    readonly db: Database,
  ) {}

  static async start(overrides: NodeJS.ProcessEnv = {}) {
    const app = await createApp(
      loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: TEST_ENV.databaseUrl,
        REDIS_URL: TEST_ENV.redisUrl,
        JWT_SECRET: 'test-secret-test-secret-test-secret',
        ENCRYPTION_KEYS,
        ALLOW_PRIVATE_NETWORK: 'true',
        ALLOW_PRIVATE_WEBHOOKS: 'true',
        TRUST_PROXY_HOPS: '1',
        ...overrides,
      }),
    );
    await app.init();
    return new Harness(app, createDatabase(TEST_ENV.databaseUrl));
  }

  async stop() {
    await this.app.close();
    await this.db.client.$disconnect();
  }

  /** Requests come from a fresh IP unless one is given, so rate limits do not leak between tests. */
  async call(
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    path: string,
    options: {
      token?: string;
      body?: object;
      cookie?: string;
      ip?: string;
      idempotencyKey?: string;
    } = {},
  ): Promise<Response<Body>> {
    const n = this.nextIp++;
    const ip = options.ip ?? `10.${process.pid % 250}.${n >> 8}.${n & 255}`;
    let call = request(this.app.getHttpServer())[method](path).set('X-Forwarded-For', ip);
    if (options.token) call = call.set('Authorization', `Bearer ${options.token}`);
    if (options.idempotencyKey) call = call.set('Idempotency-Key', options.idempotencyKey);
    if (options.cookie) call = call.set('Cookie', options.cookie);
    const response = await (options.body ? call.send(options.body) : call);
    const setCookie = response.headers['set-cookie'] as unknown as string[] | undefined;
    return {
      status: response.status,
      body: response.body as Body,
      text: response.text,
      headers: response.headers,
      cookie: setCookie?.[0],
    };
  }

  /** Sends the exact text, for requests with a signature. */
  async raw(path: string, text: string, headers: Record<string, string> = {}) {
    const response = await request(this.app.getHttpServer()).post(path).set(headers).send(text);
    return { status: response.status, body: response.body as Body };
  }

  createOrganization(name = 'Org') {
    return this.db.withSystem((tx) => tx.organization.create({ data: { name } }));
  }

  async createUser(options: { orgId?: string; role?: RoleKey; superAdmin?: boolean } = {}) {
    const email = `${randomUUID()}@example.test`;
    const hash = await passwordHash;
    const { user, memberId } = await this.db.withSystem(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          name: 'Test',
          passwordHash: hash,
          isSuperAdmin: options.superAdmin ?? false,
        },
      });
      if (!options.orgId) return { user, memberId: '' };
      const role = await tx.role.findUniqueOrThrow({ where: { key: options.role ?? 'owner' } });
      const member = await tx.organizationMember.create({
        data: { organizationId: options.orgId, userId: user.id, roleId: role.id },
      });
      return { user, memberId: member.id };
    });
    const login = await this.login(email);
    return { ...user, memberId, token: login.body.accessToken, cookie: login.cookie! };
  }

  /** An organization that is ready to send from noreply@example.com through the fake provider. */
  async tenant() {
    const org = await this.createOrganization();
    const { token } = await this.createUser({ orgId: org.id });
    const path = `/manage/v1/orgs/${org.id}`;
    const request =
      (method: 'get' | 'post' | 'put' | 'patch' | 'delete') => (url: string, body?: object) =>
        this.call(method, path + url, { token, ...(body && { body }) });
    const post = async (url: string, body: object) => (await request('post')(url, body)).body;
    const put = (url: string, ids: string[]) => request('put')(url, { ids });
    const provider = await post('/providers', { name: 'Fake', type: 'fake' });
    const domain = await post('/domains', { name: 'example.com' });
    const sender = await post('/senders', {
      email: 'noreply@example.com',
      displayName: 'Postrota',
    });
    await this.db.withTenant(org.id, (tx) =>
      tx.domain.update({ where: { id: domain.id }, data: { verifiedAt: new Date() } }),
    );
    const project = await post('/projects', { name: 'P' });
    await put(`/projects/${project.id}/providers`, [provider.id]);
    await put(`/projects/${project.id}/senders`, [sender.id]);
    await put(`/domains/${domain.id}/providers`, [provider.id]);
    const { key } = await post(`/projects/${project.id}/api-keys`, {
      name: 'K',
      scopes: [...API_KEY_SCOPES],
    });
    const manage = {
      get: request('get'),
      post: request('post'),
      put: request('put'),
      patch: request('patch'),
      delete: request('delete'),
    };
    const send = (body: object = {}, idempotencyKey?: string) =>
      this.call('post', '/v1/emails', {
        token: key,
        body: {
          from: 'noreply@example.com',
          to: 'a@example.net',
          ...(!('template' in body) && { subject: 'Hi', text: 'code 4711' }),
          ...body,
        },
        ...(idempotencyKey && { idempotencyKey }),
      });
    const api = (method: 'get' | 'post', url: string, body?: object) =>
      this.call(method, url, { token: key, ...(body && { body }) });
    const base = { orgId: org.id, path, token, key, provider, domain, sender, project };
    return { ...base, post, put, manage, send, api };
  }

  /** What was last sent to an address, by any organization. */
  async lastEmailTo(email: string) {
    const found = await this.db.withSystem((tx) =>
      tx.email.findFirst({ where: { to: { has: email } }, orderBy: { id: 'desc' } }),
    );
    return found && { ...found, ...openContent(keyring, found) };
  }

  /**
   * Enters the code from the email when one is asked for. The system email is a setting of the
   * whole platform, so a test in another file can turn codes on at any time.
   */
  async login(email: string, password = PASSWORD, ip?: string) {
    const first = await this.enterPassword(email, password, ip);
    const { verification } = first.body as { verification?: { token: string } };
    if (!verification) return first;
    const code = /\b\d{6}\b/.exec((await this.lastEmailTo(email))!.text!)![0];
    return this.call('post', '/manage/v1/auth/login/verify', {
      body: { token: verification.token, code },
    });
  }

  enterPassword(email: string, password = PASSWORD, ip?: string) {
    return this.call('post', '/manage/v1/auth/login', {
      body: { email, password },
      ...(ip && { ip }),
    });
  }
}
