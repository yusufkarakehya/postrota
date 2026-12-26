import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERMISSIONS, ROLES, type RoleKey } from '@postrota/shared';
import { createDatabase, hashPassword, type Database } from '../src/index.js';

/** Applies migrations, syncs roles and creates the first administrator. Safe to run repeatedly. */
const url = process.env.DATABASE_OWNER_URL;
if (!url) throw new Error('DATABASE_OWNER_URL is required');

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
  cwd: packageRoot,
  stdio: 'inherit',
});

async function syncRoles({ client }: Database) {
  await client.$transaction(async (tx) => {
    for (const [key, description] of Object.entries(PERMISSIONS)) {
      await tx.permission.upsert({
        where: { key },
        create: { key, description },
        update: { description },
      });
    }
    await tx.permission.deleteMany({ where: { key: { notIn: Object.keys(PERMISSIONS) } } });
    for (const key of Object.keys(ROLES) as RoleKey[]) {
      const { name, permissions } = ROLES[key];
      const role = await tx.role.upsert({
        where: { key },
        create: { key, name },
        update: { name },
      });
      await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
      await tx.rolePermission.createMany({
        data: permissions.map((permissionKey) => ({ roleId: role.id, permissionKey })),
      });
    }
  });
}

async function createFirstAdmin(db: Database) {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password) return;
  if (password.length < 12) throw new Error('SEED_ADMIN_PASSWORD must have at least 12 characters');
  if ((await db.client.user.count()) > 0) return;

  const passwordHash = await hashPassword(password);
  await db.withSystem(async (tx) => {
    const user = await tx.user.create({
      data: { email, name: 'Admin', passwordHash, isSuperAdmin: true },
    });
    const owner = await tx.role.findUniqueOrThrow({ where: { key: 'owner' } });
    const organization = await tx.organization.create({
      data: { name: process.env.SEED_ORGANIZATION_NAME || 'Postrota' },
    });
    await tx.organizationMember.create({
      data: { organizationId: organization.id, userId: user.id, roleId: owner.id },
    });
  });
  console.log('First administrator created');
}

const db = createDatabase(url);
try {
  await syncRoles(db);
  await createFirstAdmin(db);
} finally {
  await db.client.$disconnect();
}
