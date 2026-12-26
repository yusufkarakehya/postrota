-- Existing content is not encrypted, and this migration has no key to change that. It is deleted;
-- emails still waiting for it cannot be sent any more.
SELECT set_config('app.system', 'on', true);
DELETE FROM email_attachments;
UPDATE emails SET status = 'failed', "nextActionAt" = NULL, "lastErrorCategory" = 'permanent',
  "lastErrorMessage" = 'The content was deleted when content encryption was introduced'
WHERE status IN ('queued', 'scheduled', 'deferred');
UPDATE emails SET "bodyPurgedAt" = COALESCE("bodyPurgedAt", now()), "requestHash" = NULL;

-- AlterTable
ALTER TABLE "emails" DROP COLUMN "headers",
DROP COLUMN "html",
DROP COLUMN "text",
ADD COLUMN     "contentCiphertext" BYTEA,
ADD COLUMN     "contentKeyVersion" INTEGER;

-- AlterTable
ALTER TABLE "email_attachments" ADD COLUMN     "keyVersion" INTEGER NOT NULL;

-- CreateTable
CREATE TABLE "login_codes" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT,
    "codeHash" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trusted_devices" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trusted_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_mailboxes" (
    "providerId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "uidValidity" TEXT,
    "lastUid" BIGINT NOT NULL DEFAULT 0,
    "checkedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastError" TEXT,

    CONSTRAINT "provider_mailboxes_pkey" PRIMARY KEY ("providerId")
);

-- CreateIndex
CREATE UNIQUE INDEX "login_codes_tokenHash_key" ON "login_codes"("tokenHash");

-- CreateIndex
CREATE INDEX "login_codes_userId_idx" ON "login_codes"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "trusted_devices_tokenHash_key" ON "trusted_devices"("tokenHash");

-- CreateIndex
CREATE INDEX "trusted_devices_userId_idx" ON "trusted_devices"("userId");

-- AddForeignKey
ALTER TABLE "login_codes" ADD CONSTRAINT "login_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_mailboxes" ADD CONSTRAINT "provider_mailboxes_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT enable_tenant_isolation('provider_mailboxes');
