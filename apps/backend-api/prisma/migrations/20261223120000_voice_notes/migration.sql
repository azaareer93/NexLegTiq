-- Voice notes (MVP-195, D-291): audio on a file, scanned before anyone may play it.
-- CreateEnum
CREATE TYPE "VoiceNoteStatus" AS ENUM ('SCANNING', 'READY', 'QUARANTINED', 'FAILED');

-- CreateEnum
CREATE TYPE "TranscriptStatus" AS ENUM ('NONE');

-- AlterEnum
ALTER TYPE "TimelineEventType" ADD VALUE 'VOICE_NOTE_ADDED';
ALTER TYPE "TimelineEventType" ADD VALUE 'VOICE_NOTE_DELETED';

-- CreateTable
CREATE TABLE "voice_notes" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "original_filename" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "duration_seconds" INTEGER,
    "checksum_sha256" CHAR(64) NOT NULL,
    "storage_key" TEXT NOT NULL,
    "status" "VoiceNoteStatus" NOT NULL DEFAULT 'SCANNING',
    "is_confidential" BOOLEAN NOT NULL DEFAULT false,
    "transcript_status" "TranscriptStatus" NOT NULL DEFAULT 'NONE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "voice_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "voice_notes_storage_key_key" ON "voice_notes"("storage_key");

-- CreateIndex
CREATE INDEX "voice_notes_office_id_file_id_created_at_idx" ON "voice_notes"("office_id", "file_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_author_id_office_id_fkey" FOREIGN KEY ("author_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Integrity as for documents and client uploads (D-119, D-187): keys inside the office's prefix, lower-case hex checksums.
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_storage_key_check" CHECK (starts_with("storage_key", "office_id"::text || '/'));
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_checksum_check" CHECK ("checksum_sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_duration_check" CHECK ("duration_seconds" > 0);
