-- CreateTable
CREATE TABLE "AgentAuthority" (
    "id" TEXT NOT NULL DEFAULT 'ca',
    "caCertPem" TEXT NOT NULL,
    "caKeySealed" TEXT NOT NULL,
    "serverCertPem" TEXT NOT NULL,
    "serverKeySealed" TEXT NOT NULL,
    "serverHosts" TEXT NOT NULL,
    "serverExpires" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentAuthority_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Agent" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "certFingerprint" TEXT,
    "certExpiresAt" TIMESTAMP(3),
    "enrolledAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "version" TEXT,
    "proto" INTEGER,
    "lastSeenAt" TIMESTAMP(3),
    "health" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentEnrollment" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentResource" (
    "agentId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "freeBytes" BIGINT,

    CONSTRAINT "AgentResource_pkey" PRIMARY KEY ("agentId","resourceId")
);

-- CreateTable
CREATE TABLE "FileSource" (
    "id" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "subPath" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FileSource_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Agent_certFingerprint_key" ON "Agent"("certFingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "AgentEnrollment_tokenHash_key" ON "AgentEnrollment"("tokenHash");

-- CreateIndex
CREATE INDEX "FileSource_folderId_idx" ON "FileSource"("folderId");

-- AddForeignKey
ALTER TABLE "AgentEnrollment" ADD CONSTRAINT "AgentEnrollment_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentResource" ADD CONSTRAINT "AgentResource_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileSource" ADD CONSTRAINT "FileSource_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileSource" ADD CONSTRAINT "FileSource_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
