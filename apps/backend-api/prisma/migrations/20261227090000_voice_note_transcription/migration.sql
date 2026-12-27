-- Voice note transcription (MVP-196, D-298): the transcript on the note, searchable; billed audio seconds on AiUsage;
-- the office's opt-in.
-- AlterEnum
ALTER TYPE "TranscriptStatus" ADD VALUE 'PENDING';
ALTER TYPE "TranscriptStatus" ADD VALUE 'DONE';
ALTER TYPE "TranscriptStatus" ADD VALUE 'FAILED';

-- AlterTable
ALTER TABLE "voice_notes" ADD COLUMN     "transcript_text" TEXT,
ADD COLUMN     "transcript_language" TEXT,
ADD COLUMN     "transcript_error_code" TEXT,
ADD COLUMN     "transcript_seconds" INTEGER,
ADD COLUMN     "transcript_job_id" UUID,
ADD COLUMN     "transcribed_at" TIMESTAMPTZ(3),
ADD COLUMN     "transcript_edited_at" TIMESTAMPTZ(3),
ADD COLUMN     "transcript_edited_by_id" UUID,
ADD COLUMN     "search_vector_simple" tsvector,
ADD COLUMN     "search_vector_english" tsvector;

-- AlterTable
ALTER TABLE "ai_usages" ADD COLUMN     "audio_seconds" INTEGER;

-- AlterTable
ALTER TABLE "office_settings" ADD COLUMN     "enable_transcription" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "voice_notes_search_simple_idx" ON "voice_notes" USING GIN ("search_vector_simple");

-- CreateIndex
CREATE INDEX "voice_notes_search_english_idx" ON "voice_notes" USING GIN ("search_vector_english");

-- AddForeignKey
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_transcript_edited_by_id_office_id_fkey" FOREIGN KEY ("transcript_edited_by_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- D-298: billed seconds are never negative; a DONE note has its text (an edit may empty it to '' but never to null). The
-- status is compared as text: an enum value added in this migration cannot be used before it commits.
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_transcript_seconds_check" CHECK ("transcript_seconds" IS NULL OR "transcript_seconds" >= 0);
ALTER TABLE "voice_notes" ADD CONSTRAINT "voice_notes_transcript_text_check" CHECK ("transcript_status"::text <> 'DONE' OR "transcript_text" IS NOT NULL);
ALTER TABLE "ai_usages" ADD CONSTRAINT "ai_usages_audio_seconds_check" CHECK ("audio_seconds" IS NULL OR "audio_seconds" >= 0);

-- Search vectors from the transcript, as witness statements (D-165, D-298): filled by trigger (unaccent is STABLE).
CREATE FUNCTION nlq_voice_notes_search() RETURNS trigger LANGUAGE plpgsql
SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  IF NEW.transcript_text IS NULL OR btrim(NEW.transcript_text) = '' THEN
    NEW.search_vector_simple := NULL;
    NEW.search_vector_english := NULL;
  ELSE
    v := nlq_search_vectors(NEW.transcript_text);
    NEW.search_vector_simple := v.simple;
    NEW.search_vector_english := v.english;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "voice_notes_search" BEFORE INSERT OR UPDATE OF "transcript_text", "search_vector_simple", "search_vector_english"
  ON "voice_notes" FOR EACH ROW EXECUTE FUNCTION nlq_voice_notes_search();

-- Transcripts are case content: the read-only support role no longer reads voice notes (as witness statements).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexlegtiq_readonly') THEN
    REVOKE ALL ON "voice_notes" FROM nexlegtiq_readonly;
  END IF;
END
$$;
