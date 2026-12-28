-- Email ingestion (MVP-198, D-300): file inbound addresses, ingested emails and their attachments.
-- CreateEnum
CREATE TYPE "IngestedEmailStatus" AS ENUM ('RECEIVED', 'ACCEPTED', 'QUARANTINED', 'DROPPED');

-- CreateEnum
CREATE TYPE "EmailQuarantineReason" AS ENUM ('UNKNOWN_SENDER', 'UNVERIFIED_SENDER', 'SPAM', 'FILE_ARCHIVED');

-- CreateEnum
CREATE TYPE "EmailAttachmentStatus" AS ENUM ('STORED', 'IMPORTED', 'SKIPPED', 'DISCARDED');

-- AlterEnum
ALTER TYPE "TimelineEventType" ADD VALUE 'EMAIL_RECEIVED';

-- CreateTable
CREATE TABLE "file_email_addresses" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "rotated_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "file_email_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingested_emails" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "message_id" TEXT NOT NULL,
    "from_address" TEXT NOT NULL,
    "from_name" TEXT,
    "to_addresses" TEXT[],
    "cc_addresses" TEXT[],
    "subject" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "body_text" TEXT,
    "body_purged_at" TIMESTAMPTZ(3),
    "status" "IngestedEmailStatus" NOT NULL DEFAULT 'RECEIVED',
    "quarantine_reason" "EmailQuarantineReason",
    "sender_verified" BOOLEAN NOT NULL DEFAULT false,
    "spam_flagged" BOOLEAN NOT NULL DEFAULT false,
    "sender_user_id" UUID,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ingested_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingested_email_attachments" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "email_id" UUID NOT NULL,
    "original_filename" TEXT NOT NULL,
    "mime_type" TEXT,
    "size_bytes" BIGINT NOT NULL,
    "checksum_sha256" CHAR(64),
    "storage_key" TEXT,
    "status" "EmailAttachmentStatus" NOT NULL,
    "skip_reason" TEXT,
    "document_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ingested_email_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "file_email_addresses_token_key" ON "file_email_addresses"("token");

-- CreateIndex
CREATE INDEX "file_email_addresses_office_id_idx" ON "file_email_addresses"("office_id");

-- CreateIndex
CREATE UNIQUE INDEX "file_email_addresses_file_id_office_id_key" ON "file_email_addresses"("file_id", "office_id");

-- CreateIndex
CREATE INDEX "ingested_emails_office_id_file_id_status_received_at_idx" ON "ingested_emails"("office_id", "file_id", "status", "received_at" DESC);

-- CreateIndex
CREATE INDEX "ingested_emails_office_id_status_received_at_idx" ON "ingested_emails"("office_id", "status", "received_at");

-- CreateIndex
CREATE INDEX "ingested_emails_received_at_idx" ON "ingested_emails"("received_at");

-- CreateIndex
CREATE UNIQUE INDEX "ingested_emails_id_office_id_key" ON "ingested_emails"("id", "office_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingested_emails_office_id_file_id_message_id_key" ON "ingested_emails"("office_id", "file_id", "message_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingested_email_attachments_storage_key_key" ON "ingested_email_attachments"("storage_key");

-- CreateIndex
CREATE INDEX "ingested_email_attachments_office_id_email_id_idx" ON "ingested_email_attachments"("office_id", "email_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingested_email_attachments_document_id_office_id_key" ON "ingested_email_attachments"("document_id", "office_id");

-- AddForeignKey
ALTER TABLE "file_email_addresses" ADD CONSTRAINT "file_email_addresses_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_email_addresses" ADD CONSTRAINT "file_email_addresses_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ingested_emails" ADD CONSTRAINT "ingested_emails_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingested_emails" ADD CONSTRAINT "ingested_emails_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ingested_emails" ADD CONSTRAINT "ingested_emails_sender_user_id_office_id_fkey" FOREIGN KEY ("sender_user_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ingested_emails" ADD CONSTRAINT "ingested_emails_reviewed_by_id_office_id_fkey" FOREIGN KEY ("reviewed_by_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ingested_email_attachments" ADD CONSTRAINT "ingested_email_attachments_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingested_email_attachments" ADD CONSTRAINT "ingested_email_attachments_email_id_office_id_fkey" FOREIGN KEY ("email_id", "office_id") REFERENCES "ingested_emails"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ingested_email_attachments" ADD CONSTRAINT "ingested_email_attachments_document_id_office_id_fkey" FOREIGN KEY ("document_id", "office_id") REFERENCES "documents"("id", "office_id") ON DELETE SET NULL ("document_id") ON UPDATE RESTRICT;

-- Integrity as for documents and client uploads (D-119, D-187): keys inside the office's prefix, lower-case hex checksums.
ALTER TABLE "file_email_addresses" ADD CONSTRAINT "file_email_addresses_token_check" CHECK ("token" ~ '^[a-z2-7]{26}$');
ALTER TABLE "ingested_email_attachments" ADD CONSTRAINT "ingested_email_attachments_storage_key_check" CHECK (starts_with("storage_key", "office_id"::text || '/'));
ALTER TABLE "ingested_email_attachments" ADD CONSTRAINT "ingested_email_attachments_checksum_check" CHECK ("checksum_sha256" ~ '^[0-9a-f]{64}$');
-- A STORED or IMPORTED attachment has its object; a SKIPPED one never had one.
ALTER TABLE "ingested_email_attachments" ADD CONSTRAINT "ingested_email_attachments_object_check" CHECK (
  ("status" IN ('STORED', 'IMPORTED') AND "storage_key" IS NOT NULL AND "checksum_sha256" IS NOT NULL AND "mime_type" IS NOT NULL)
  OR ("status" = 'SKIPPED' AND "storage_key" IS NULL AND "skip_reason" IS NOT NULL)
  OR "status" = 'DISCARDED'
);
-- Quarantined emails say why; the others never carry a reason.
ALTER TABLE "ingested_emails" ADD CONSTRAINT "ingested_emails_quarantine_reason_check" CHECK (("status" = 'QUARANTINED') = ("quarantine_reason" IS NOT NULL) OR "status" = 'DROPPED');
