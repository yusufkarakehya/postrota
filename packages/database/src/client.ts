import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from './generated/client.js';

export type Tx = Prisma.TransactionClient;

export interface Database {
  /** Global tables only (users, roles...). Tenant tables return no rows through this client. */
  readonly client: PrismaClient;
  /** Runs `fn` in a transaction that can only see one organization. */
  withTenant<T>(organizationId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Runs `fn` across organizations. Only for work that has no tenant yet. */
  withSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  assertRestrictedRole(): Promise<void>;
}

export function createDatabase(connectionString: string): Database {
  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    // Longer formats print query arguments, which can include password hashes, into the logs.
    errorFormat: 'minimal',
  });

  const run = <T>(organizationId: string, system: 'on' | 'off', fn: (tx: Tx) => Promise<T>) =>
    client.$transaction(async (tx) => {
      // Transaction-local, so a pooled connection never leaks its tenant to the next request.
      await tx.$queryRaw`SELECT set_config('app.org_id', ${organizationId}, true),
                                set_config('app.system', ${system}, true)`;
      return fn(tx);
    });

  return {
    client,
    withTenant: (organizationId, fn) => run(organizationId, 'off', fn),
    withSystem: (fn) => run('', 'on', fn),
    async assertRestrictedRole() {
      const [role] = await client.$queryRaw<{ unsafe: boolean }[]>`
        SELECT (r.rolsuper OR r.rolbypassrls OR EXISTS (
          SELECT 1 FROM pg_tables t
          WHERE t.schemaname = 'public' AND pg_has_role(r.rolname, t.tableowner, 'MEMBER')
        )) AS unsafe
        FROM pg_roles r WHERE r.rolname = current_user`;
      if (!role || role.unsafe) {
        throw new Error(
          'DATABASE_URL must use a role that is not a superuser, table owner or BYPASSRLS role',
        );
      }
    },
  };
}
