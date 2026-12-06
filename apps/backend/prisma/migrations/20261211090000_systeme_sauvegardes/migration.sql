-- CreateTable
CREATE TABLE "SystemState" (
    "id" TEXT NOT NULL DEFAULT 'system',
    "maintenanceAt" TIMESTAMP(3),
    "safeModeAt" TIMESTAMP(3),
    "backupKeySealed" TEXT,
    "autoBackup" BOOLEAN NOT NULL DEFAULT false,
    "autoEveryHours" INTEGER NOT NULL DEFAULT 24,
    "keepDaily" INTEGER NOT NULL DEFAULT 7,
    "keepWeekly" INTEGER NOT NULL DEFAULT 4,
    "keepMonthly" INTEGER NOT NULL DEFAULT 6,
    "lastAutoAt" TIMESTAMP(3),
    "schedulerSeenAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SystemState_pkey" PRIMARY KEY ("id")
);
