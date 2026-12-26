-- AlterTable
ALTER TABLE "domains" ADD COLUMN     "dkimSelectors" TEXT[];

-- AlterTable
ALTER TABLE "email_attachments" DROP COLUMN "storageKey",
ADD COLUMN     "content" BYTEA NOT NULL;

-- AlterTable
ALTER TABLE "email_template_versions" ADD COLUMN     "sampleData" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "email_templates" ADD COLUMN     "defaultLocale" TEXT NOT NULL DEFAULT 'tr';

-- AlterTable
ALTER TABLE "provider_credentials" ADD COLUMN     "webhookCiphertext" BYTEA,
ADD COLUMN     "webhookKeyVersion" INTEGER;

-- CreateTable
CREATE TABLE "password_resets" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_usage" (
    "projectId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "period" "UsagePeriod" NOT NULL,
    "periodStart" TIMESTAMPTZ(3) NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "project_usage_pkey" PRIMARY KEY ("projectId","period","periodStart")
);

-- CreateIndex
CREATE UNIQUE INDEX "password_resets_tokenHash_key" ON "password_resets"("tokenHash");

-- CreateIndex
CREATE INDEX "password_resets_userId_idx" ON "password_resets"("userId");

-- AddForeignKey
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_usage" ADD CONSTRAINT "project_usage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Nothing wrote attachments before this version, so the new column needs no default.
SELECT enable_tenant_isolation('project_usage');

-- Every provider has a health row from now on.
SELECT set_config('app.system', 'on', true);
INSERT INTO provider_health ("providerId", "organizationId", "updatedAt")
SELECT id, "organizationId", now() FROM providers
ON CONFLICT DO NOTHING;
