-- DropIndex
DROP INDEX "email_attempts_providerId_providerMessageId_key";

-- DropIndex
DROP INDEX "outbox_events_publishedAt_availableAt_idx";

-- AlterTable
ALTER TABLE "domains" ADD COLUMN     "verificationToken" TEXT NOT NULL,
ADD COLUMN     "verifiedAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "emails" ADD COLUMN     "nextActionAt" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "outbox_events" DROP COLUMN "publishedAt";

-- CreateIndex
CREATE INDEX "email_attempts_providerId_providerMessageId_idx" ON "email_attempts"("providerId", "providerMessageId");

-- CreateIndex
CREATE INDEX "emails_nextActionAt_idx" ON "emails"("nextActionAt");

-- CreateIndex
CREATE INDEX "outbox_events_availableAt_idx" ON "outbox_events"("availableAt");

