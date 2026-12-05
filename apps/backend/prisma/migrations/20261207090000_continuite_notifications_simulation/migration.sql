-- CreateEnum
CREATE TYPE "ContinuityState" AS ENUM ('STANDBY', 'AWAITING_CONFIRMATION', 'REMINDER_1', 'REMINDER_2', 'CONTINUITY_ACTIVE');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'SENDING', 'ACCEPTED', 'FAILED', 'DEAD', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SimulationStatus" AS ENUM ('RUNNING', 'COMPLETED', 'CANCELLED');

-- CreateTable
CREATE TABLE "ContinuitySettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "armed" BOOLEAN NOT NULL DEFAULT false,
    "nDays" INTEGER NOT NULL DEFAULT 30,
    "xDays" INTEGER NOT NULL DEFAULT 7,
    "sendHour" INTEGER NOT NULL DEFAULT 9,
    "timeZone" TEXT NOT NULL DEFAULT 'Europe/Paris',
    "state" "ContinuityState" NOT NULL DEFAULT 'STANDBY',
    "cycleId" TEXT NOT NULL,
    "lastConfirmationAt" TIMESTAMP(3) NOT NULL,
    "nextDueAt" TIMESTAMP(3),
    "maintenanceStartedAt" TIMESTAMP(3),
    "schedulerBlocked" BOOLEAN NOT NULL DEFAULT false,
    "testEveryDays" INTEGER NOT NULL DEFAULT 30,
    "lastDeliveryTestAt" TIMESTAMP(3),
    "lastSpamCheckAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContinuitySettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Activation" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "activatedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "Activation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConfirmationToken" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "outboxId" TEXT,
    "simulationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ConfirmationToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationTemplate" (
    "key" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationTemplate_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "Outbox" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "contactFirstName" TEXT,
    "step" INTEGER,
    "cycleId" TEXT,
    "simulationId" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,
    "lockedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "usedRecipient" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "testResult" TEXT,
    "testResultAt" TIMESTAMP(3),

    CONSTRAINT "Outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TestAddress" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "codeHash" TEXT,
    "codeExpires" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TestAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Simulation" (
    "id" TEXT NOT NULL,
    "status" "SimulationStatus" NOT NULL DEFAULT 'RUNNING',
    "nDays" INTEGER NOT NULL,
    "xDays" INTEGER NOT NULL,
    "sendHour" INTEGER NOT NULL,
    "timeZone" TEXT NOT NULL,
    "virtualNow" TIMESTAMP(3) NOT NULL,
    "state" "ContinuityState" NOT NULL DEFAULT 'STANDBY',
    "cycleId" TEXT NOT NULL,
    "lastConfirmationAt" TIMESTAMP(3) NOT NULL,
    "nextDueAt" TIMESTAMP(3),
    "allowlist" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "Simulation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SimulationEvent" (
    "id" TEXT NOT NULL,
    "simulationId" TEXT NOT NULL,
    "virtualAt" TIMESTAMP(3) NOT NULL,
    "type" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SimulationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConfirmationToken_tokenHash_key" ON "ConfirmationToken"("tokenHash");

-- CreateIndex
CREATE INDEX "ConfirmationToken_cycleId_idx" ON "ConfirmationToken"("cycleId");

-- CreateIndex
CREATE UNIQUE INDEX "Outbox_idempotencyKey_key" ON "Outbox"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Outbox_status_nextAttemptAt_idx" ON "Outbox"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "Outbox_simulationId_idx" ON "Outbox"("simulationId");

-- CreateIndex
CREATE UNIQUE INDEX "TestAddress_email_key" ON "TestAddress"("email");

-- CreateIndex
CREATE INDEX "SimulationEvent_simulationId_createdAt_idx" ON "SimulationEvent"("simulationId", "createdAt");

-- AddForeignKey
ALTER TABLE "SimulationEvent" ADD CONSTRAINT "SimulationEvent_simulationId_fkey" FOREIGN KEY ("simulationId") REFERENCES "Simulation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Garde-fous en base (défense en profondeur derrière les contrôles applicatifs).
ALTER TABLE "ContinuitySettings" ADD CONSTRAINT "ContinuitySettings_singleton" CHECK ("id" = 1);
ALTER TABLE "ContinuitySettings" ADD CONSTRAINT "ContinuitySettings_ranges" CHECK (
  "nDays" BETWEEN 1 AND 365 AND "xDays" BETWEEN 1 AND 90 AND "sendHour" BETWEEN 0 AND 23 AND "testEveryDays" BETWEEN 1 AND 365
);
-- Un seul plan actif à la fois : au plus une activation non terminée.
CREATE UNIQUE INDEX "Activation_single_active" ON "Activation" ((1)) WHERE "endedAt" IS NULL;
-- Un envoi de simulation n'a jamais d'étape de plan réel et un envoi réel jamais de contexte de simulation.
ALTER TABLE "Outbox" ADD CONSTRAINT "Outbox_isolation" CHECK (
  ("simulationId" IS NULL AND "usedRecipient" IS NULL OR "simulationId" IS NOT NULL) AND
  ("simulationId" IS NULL OR "cycleId" IS NOT NULL) AND
  NOT ("simulationId" IS NOT NULL AND "isTest")
);
-- Jetons : un jeton de simulation n'est lié qu'à une simulation, jamais à un envoi réel.
ALTER TABLE "ConfirmationToken" ADD CONSTRAINT "ConfirmationToken_scope" CHECK ("simulationId" IS NULL OR "outboxId" IS NOT NULL);
