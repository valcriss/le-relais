-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('TODO', 'IN_PROGRESS', 'WAITING', 'BLOCKED', 'DONE', 'DROPPED');

-- AlterTable
ALTER TABLE "TrustedUser" ADD COLUMN     "firstName" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "shareContact" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "welcomeMessage" TEXT;

-- CreateTable
CREATE TABLE "TrustedEmail" (
    "id" TEXT NOT NULL,
    "trustedUserId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "codeHash" TEXT,
    "codeExpires" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrustedEmail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccessLink" (
    "id" TEXT NOT NULL,
    "trustedEmailId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "sealed" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotatedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "AccessLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferentSession" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "csrfHash" TEXT NOT NULL,
    "trustedUserId" TEXT NOT NULL,
    "trustedEmailId" TEXT NOT NULL,
    "activationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "userAgent" TEXT,
    "ip" TEXT,
    "otpHash" TEXT,
    "otpAction" TEXT,
    "otpExpires" TIMESTAMP(3),
    "otpAttempts" INTEGER NOT NULL DEFAULT 0,
    "otpGrantAction" TEXT,
    "otpGrantUntil" TIMESTAMP(3),

    CONSTRAINT "ReferentSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskDefinition" (
    "id" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "position" INTEGER NOT NULL DEFAULT 0,
    "priority" "FolderPriority" NOT NULL DEFAULT 'normal',
    "dueAfterDays" INTEGER,
    "assigneeId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskDependency" (
    "taskId" TEXT NOT NULL,
    "prerequisiteId" TEXT NOT NULL,

    CONSTRAINT "TaskDependency_pkey" PRIMARY KEY ("taskId","prerequisiteId")
);

-- CreateTable
CREATE TABLE "TaskInstance" (
    "id" TEXT NOT NULL,
    "activationId" TEXT NOT NULL,
    "definitionId" TEXT,
    "folderId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "position" INTEGER NOT NULL DEFAULT 0,
    "priority" "FolderPriority" NOT NULL DEFAULT 'normal',
    "status" "TaskStatus" NOT NULL DEFAULT 'TODO',
    "dueAt" TIMESTAMP(3),
    "assigneeId" TEXT,
    "createdByTrustedId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "TaskInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskEvent" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorKind" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "fromStatus" "TaskStatus",
    "toStatus" "TaskStatus",
    "comment" TEXT,

    CONSTRAINT "TaskEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TrustedEmail_email_key" ON "TrustedEmail"("email");

-- CreateIndex
CREATE INDEX "TrustedEmail_trustedUserId_idx" ON "TrustedEmail"("trustedUserId");

-- CreateIndex
CREATE UNIQUE INDEX "AccessLink_trustedEmailId_key" ON "AccessLink"("trustedEmailId");

-- CreateIndex
CREATE UNIQUE INDEX "AccessLink_tokenHash_key" ON "AccessLink"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "ReferentSession_tokenHash_key" ON "ReferentSession"("tokenHash");

-- CreateIndex
CREATE INDEX "ReferentSession_trustedUserId_idx" ON "ReferentSession"("trustedUserId");

-- CreateIndex
CREATE INDEX "TaskDefinition_folderId_idx" ON "TaskDefinition"("folderId");

-- CreateIndex
CREATE INDEX "TaskDependency_prerequisiteId_idx" ON "TaskDependency"("prerequisiteId");

-- CreateIndex
CREATE INDEX "TaskInstance_activationId_folderId_idx" ON "TaskInstance"("activationId", "folderId");

-- CreateIndex
CREATE INDEX "TaskInstance_definitionId_idx" ON "TaskInstance"("definitionId");

-- CreateIndex
CREATE INDEX "TaskEvent_instanceId_at_idx" ON "TaskEvent"("instanceId", "at");

-- AddForeignKey
ALTER TABLE "TrustedEmail" ADD CONSTRAINT "TrustedEmail_trustedUserId_fkey" FOREIGN KEY ("trustedUserId") REFERENCES "TrustedUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessLink" ADD CONSTRAINT "AccessLink_trustedEmailId_fkey" FOREIGN KEY ("trustedEmailId") REFERENCES "TrustedEmail"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferentSession" ADD CONSTRAINT "ReferentSession_trustedUserId_fkey" FOREIGN KEY ("trustedUserId") REFERENCES "TrustedUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferentSession" ADD CONSTRAINT "ReferentSession_trustedEmailId_fkey" FOREIGN KEY ("trustedEmailId") REFERENCES "TrustedEmail"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskDefinition" ADD CONSTRAINT "TaskDefinition_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskDefinition" ADD CONSTRAINT "TaskDefinition_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "TrustedUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "TaskDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_prerequisiteId_fkey" FOREIGN KEY ("prerequisiteId") REFERENCES "TaskDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskInstance" ADD CONSTRAINT "TaskInstance_activationId_fkey" FOREIGN KEY ("activationId") REFERENCES "Activation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskInstance" ADD CONSTRAINT "TaskInstance_definitionId_fkey" FOREIGN KEY ("definitionId") REFERENCES "TaskDefinition"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskInstance" ADD CONSTRAINT "TaskInstance_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskInstance" ADD CONSTRAINT "TaskInstance_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "TrustedUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskEvent" ADD CONSTRAINT "TaskEvent_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "TaskInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Prénom des personnes de confiance existantes : premier mot du nom affiché.
UPDATE "TrustedUser" SET "firstName" = split_part("displayName", ' ', 1) WHERE "firstName" = '';

-- Gardes-fous : une tâche ne dépend jamais d'elle-même ; adresses normalisées ; délais bornés.
ALTER TABLE "TaskDependency" ADD CONSTRAINT "TaskDependency_not_self" CHECK ("taskId" <> "prerequisiteId");
ALTER TABLE "TrustedEmail" ADD CONSTRAINT "TrustedEmail_normalized" CHECK ("email" = lower(btrim("email")));
ALTER TABLE "TaskDefinition" ADD CONSTRAINT "TaskDefinition_due_range" CHECK ("dueAfterDays" IS NULL OR ("dueAfterDays" >= 0 AND "dueAfterDays" <= 3650));
