-- CreateEnum
CREATE TYPE "ClaimKind" AS ENUM ('CLAIM', 'DEFENSE');

-- CreateEnum
CREATE TYPE "EvidenceSuggestionKind" AS ENUM ('SUPPORT', 'MISSING');

-- CreateEnum
CREATE TYPE "EvidenceStrength" AS ENUM ('STRONG', 'PARTIAL', 'WEAK');

-- CreateEnum
CREATE TYPE "EvidenceSuggestionStatus" AS ENUM ('PROPOSED', 'ACCEPTED', 'REJECTED');

-- AlterEnum
ALTER TYPE "TimelineEventType" ADD VALUE 'EVIDENCE_ACCEPTED';

-- CreateTable
CREATE TABLE "file_claims" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "kind" "ClaimKind" NOT NULL,
    "text" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "file_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_suggestions" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "kind" "EvidenceSuggestionKind" NOT NULL,
    "document_id" UUID,
    "version_number" INTEGER,
    "excerpt" TEXT,
    "strength" "EvidenceStrength",
    "rationale" TEXT NOT NULL,
    "is_confidential" BOOLEAN NOT NULL DEFAULT false,
    "status" "EvidenceSuggestionStatus" NOT NULL DEFAULT 'PROPOSED',
    "language" "UiLanguage" NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "ai_job_id" UUID,
    "created_by_id" UUID NOT NULL,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "evidence_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "file_claims_office_id_file_id_created_at_idx" ON "file_claims"("office_id", "file_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "file_claims_id_office_id_key" ON "file_claims"("id", "office_id");

-- CreateIndex
CREATE UNIQUE INDEX "file_claims_id_file_id_office_id_key" ON "file_claims"("id", "file_id", "office_id");

-- CreateIndex
CREATE INDEX "evidence_suggestions_office_id_file_id_claim_id_idx" ON "evidence_suggestions"("office_id", "file_id", "claim_id");

-- CreateIndex
CREATE INDEX "evidence_suggestions_office_id_document_id_idx" ON "evidence_suggestions"("office_id", "document_id");

-- AddForeignKey
ALTER TABLE "file_claims" ADD CONSTRAINT "file_claims_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_claims" ADD CONSTRAINT "file_claims_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "evidence_suggestions" ADD CONSTRAINT "evidence_suggestions_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_suggestions" ADD CONSTRAINT "evidence_suggestions_claim_id_file_id_office_id_fkey" FOREIGN KEY ("claim_id", "file_id", "office_id") REFERENCES "file_claims"("id", "file_id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "evidence_suggestions" ADD CONSTRAINT "evidence_suggestions_document_id_office_id_fkey" FOREIGN KEY ("document_id", "office_id") REFERENCES "documents"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "evidence_suggestions" ADD CONSTRAINT "evidence_suggestions_created_by_id_office_id_fkey" FOREIGN KEY ("created_by_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "evidence_suggestions" ADD CONSTRAINT "evidence_suggestions_decided_by_id_office_id_fkey" FOREIGN KEY ("decided_by_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A SUPPORT names a document version, a verbatim excerpt and a strength; a MISSING names none of them (D-281).
ALTER TABLE "evidence_suggestions" ADD CONSTRAINT "evidence_suggestions_kind_check" CHECK (
  ("kind" = 'SUPPORT' AND "document_id" IS NOT NULL AND "version_number" IS NOT NULL AND "excerpt" IS NOT NULL AND "strength" IS NOT NULL)
  OR ("kind" = 'MISSING' AND "document_id" IS NULL AND "version_number" IS NULL AND "excerpt" IS NULL AND "strength" IS NULL)
);

-- Claims and excerpts are case content: the read-only support role never reads them (as document_texts, D-119).
-- Repeated in docs/runbooks/db-roles.sql.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexlegtiq_readonly') THEN
    REVOKE ALL ON "file_claims", "evidence_suggestions" FROM nexlegtiq_readonly;
  END IF;
END
$$;
