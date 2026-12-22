-- MVP-189 (D-283): documents generated from a template into a file; the row is the job, then points at its Document.

-- CreateEnum
CREATE TYPE "GeneratedDocumentFormat" AS ENUM ('PDF', 'DOCX');

-- CreateEnum
CREATE TYPE "GeneratedDocumentStatus" AS ENUM ('QUEUED', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "generated_documents" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "template_name" TEXT NOT NULL,
    "template_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "language" "UiLanguage" NOT NULL,
    "format" "GeneratedDocumentFormat" NOT NULL,
    "status" "GeneratedDocumentStatus" NOT NULL DEFAULT 'QUEUED',
    "fields_used" TEXT[],
    "missing_fields" TEXT[],
    "overridden_fields" TEXT[],
    "document_id" UUID,
    "error_code" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "generated_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "generated_documents_office_id_file_id_created_at_idx" ON "generated_documents"("office_id", "file_id", "created_at");

-- CreateIndex
CREATE INDEX "generated_documents_created_by_id_office_id_idx" ON "generated_documents"("created_by_id", "office_id");

-- CreateIndex
CREATE UNIQUE INDEX "generated_documents_document_id_office_id_key" ON "generated_documents"("document_id", "office_id");

-- AddForeignKey
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey (only the document id is nulled when the document is purged: the office id is not nullable)
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_document_id_office_id_fkey" FOREIGN KEY ("document_id", "office_id") REFERENCES "documents"("id", "office_id") ON DELETE SET NULL ("document_id") ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_created_by_id_office_id_fkey" FOREIGN KEY ("created_by_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A READY job names its document (until a purge removes it) and its completion; a failed one says why.
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_ready_check" CHECK ("status" <> 'READY' OR "completed_at" IS NOT NULL);
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_failed_check" CHECK (("status" = 'FAILED') = ("error_code" IS NOT NULL));
