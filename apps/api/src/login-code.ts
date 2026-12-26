import { createDatabase } from '@postrota/database';
import { generateRescueCode, rescueCodeHash } from '@postrota/shared';

/**
 * Makes a login code on the server, for when the email with the code does not arrive. It replaces
 * only the emailed code: the password is still needed.
 */
const MINUTES = 15;
const email = process.argv[2]?.trim().toLowerCase();
const url = process.env.DATABASE_URL;
if (!email || !url) {
  console.error('Usage: node dist/login-code.js <email>');
  process.exit(1);
}

const db = createDatabase(url);
try {
  const user = await db.client.user.findUnique({ where: { email } });
  if (!user) throw new Error(`There is no account for ${email}`);
  const code = generateRescueCode();
  await db.withSystem(async (tx) => {
    await tx.loginCode.deleteMany({ where: { userId: user.id, tokenHash: null } });
    await tx.loginCode.create({
      data: {
        userId: user.id,
        codeHash: rescueCodeHash(user.id, code),
        expiresAt: new Date(Date.now() + MINUTES * 60 * 1000),
      },
    });
    await tx.auditLog.create({ data: { userId: user.id, action: 'auth.rescue_code_created' } });
  });
  console.log(`${code.match(/.{4}/g)!.join('-')}\nValid once, for ${MINUTES} minutes.`);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await db.client.$disconnect();
}
