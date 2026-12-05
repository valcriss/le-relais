-- CreateEnum
CREATE TYPE "FolderTemplate" AS ENUM ('generic', 'server', 'application', 'documents', 'media', 'domain', 'account', 'contract', 'message', 'backup');

-- CreateEnum
CREATE TYPE "FolderPriority" AS ENUM ('low', 'normal', 'high', 'critical');

-- CreateEnum
CREATE TYPE "ProcedureKind" AS ENUM ('install', 'restore', 'admin', 'maintenance', 'troubleshoot', 'migration', 'shutdown');

-- CreateTable
CREATE TABLE "Folder" (
    "id" TEXT NOT NULL,
    "parentId" TEXT,
    "template" "FolderTemplate" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "icon" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "instructions" TEXT NOT NULL DEFAULT '',
    "priority" "FolderPriority" NOT NULL DEFAULT 'normal',
    "lastVerifiedAt" TIMESTAMP(3),
    "config" JSONB NOT NULL DEFAULT '{}',
    "bitwardenRefs" TEXT[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Folder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrustedUser" (
    "id" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrustedUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RootGrant" (
    "id" TEXT NOT NULL,
    "trustedUserId" TEXT NOT NULL,
    "rootFolderId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RootGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contact" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company" TEXT NOT NULL DEFAULT '',
    "role" TEXT NOT NULL DEFAULT '',
    "emails" TEXT[],
    "phone" TEXT NOT NULL DEFAULT '',
    "address" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FolderContact" (
    "folderId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT '',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "circumstances" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "FolderContact_pkey" PRIMARY KEY ("folderId","contactId")
);

-- CreateTable
CREATE TABLE "Procedure" (
    "id" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "kind" "ProcedureKind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "lastVerifiedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Procedure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Folder_parentId_position_idx" ON "Folder"("parentId", "position");

-- CreateIndex
CREATE INDEX "RootGrant_rootFolderId_idx" ON "RootGrant"("rootFolderId");

-- CreateIndex
CREATE UNIQUE INDEX "RootGrant_trustedUserId_rootFolderId_key" ON "RootGrant"("trustedUserId", "rootFolderId");

-- CreateIndex
CREATE INDEX "FolderContact_contactId_idx" ON "FolderContact"("contactId");

-- CreateIndex
CREATE INDEX "Procedure_folderId_idx" ON "Procedure"("folderId");

-- CreateIndex
CREATE INDEX "Document_folderId_idx" ON "Document"("folderId");

-- AddForeignKey
ALTER TABLE "Folder" ADD CONSTRAINT "Folder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Folder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RootGrant" ADD CONSTRAINT "RootGrant_trustedUserId_fkey" FOREIGN KEY ("trustedUserId") REFERENCES "TrustedUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RootGrant" ADD CONSTRAINT "RootGrant_rootFolderId_fkey" FOREIGN KEY ("rootFolderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FolderContact" ADD CONSTRAINT "FolderContact_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FolderContact" ADD CONSTRAINT "FolderContact_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Procedure" ADD CONSTRAINT "Procedure_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Invariants de l'arbre et des ACL (dernière ligne de défense, en plus des services).

-- Une ACL ne peut cibler qu'un dossier racine.
CREATE FUNCTION "RootGrant_root_only"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Folder" WHERE id = NEW."rootFolderId" AND "parentId" IS NOT NULL) THEN
    RAISE EXCEPTION 'ACL refusée : le dossier % n''est pas une racine', NEW."rootFolderId";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "RootGrant_root_only" BEFORE INSERT OR UPDATE ON "RootGrant"
FOR EACH ROW EXECUTE FUNCTION "RootGrant_root_only"();

-- Template immuable, pas de cycle, et une racine portant des ACL ne peut pas devenir un descendant
-- sans suppression préalable de ses ACL (déplacement atomique dans une transaction).
CREATE FUNCTION "Folder_tree_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."template" <> OLD."template" THEN
    RAISE EXCEPTION 'Le template d''un dossier est immuable';
  END IF;
  IF NEW."parentId" IS DISTINCT FROM OLD."parentId" AND NEW."parentId" IS NOT NULL THEN
    IF NEW."parentId" = NEW.id OR EXISTS (
      WITH RECURSIVE up AS (
        SELECT id, "parentId" FROM "Folder" WHERE id = NEW."parentId"
        UNION ALL
        SELECT f.id, f."parentId" FROM "Folder" f JOIN up ON f.id = up."parentId"
      )
      SELECT 1 FROM up WHERE id = NEW.id
    ) THEN
      RAISE EXCEPTION 'Déplacement refusé : cycle dans l''arborescence';
    END IF;
    IF EXISTS (SELECT 1 FROM "RootGrant" WHERE "rootFolderId" = NEW.id) THEN
      RAISE EXCEPTION 'Déplacement refusé : le dossier porte des ACL de racine';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Folder_tree_guard" BEFORE UPDATE ON "Folder"
FOR EACH ROW EXECUTE FUNCTION "Folder_tree_guard"();
