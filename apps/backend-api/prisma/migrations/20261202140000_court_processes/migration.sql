-- Local court processes (platform rows + office copies) and the tracker of one process per file (MVP-192, D-273).

-- AlterEnum: new values, not used in this transaction (PostgreSQL 12+ accepts ADD VALUE inside one).
ALTER TYPE "TimelineEventType" ADD VALUE 'PROCESS_STEP_COMPLETED';
ALTER TYPE "TimelineEventType" ADD VALUE 'PROCESS_STEP_UNDONE';

-- CreateTable
CREATE TABLE "local_court_processes" (
    "id" UUID NOT NULL,
    "office_id" UUID,
    "jurisdiction" "Jurisdiction" NOT NULL,
    "court_type" "CourtType" NOT NULL,
    "file_type" TEXT,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "local_court_processes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_process_trackers" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "process_id" UUID,
    "court_type" "CourtType" NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "started_on" DATE NOT NULL,
    "next_due_on" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "file_process_trackers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "local_court_processes_jurisdiction_office_id_idx" ON "local_court_processes"("jurisdiction", "office_id");

-- CreateIndex
CREATE INDEX "local_court_processes_office_id_idx" ON "local_court_processes"("office_id");

-- CreateIndex
CREATE INDEX "file_process_trackers_office_id_next_due_on_idx" ON "file_process_trackers"("office_id", "next_due_on");

-- CreateIndex
CREATE INDEX "file_process_trackers_process_id_idx" ON "file_process_trackers"("process_id");

-- CreateIndex
CREATE UNIQUE INDEX "file_process_trackers_file_id_office_id_key" ON "file_process_trackers"("file_id", "office_id");

-- AddForeignKey
ALTER TABLE "local_court_processes" ADD CONSTRAINT "local_court_processes_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "file_process_trackers" ADD CONSTRAINT "file_process_trackers_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_process_trackers" ADD CONSTRAINT "file_process_trackers_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "file_process_trackers" ADD CONSTRAINT "file_process_trackers_process_id_fkey" FOREIGN KEY ("process_id") REFERENCES "local_court_processes"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- Names are never blank and steps are an array with at least one step (the API validates each step, D-273).
ALTER TABLE "local_court_processes" ADD CONSTRAINT "local_court_processes_shape_check"
  CHECK (btrim("name_ar") <> '' AND btrim("name_en") <> ''
         AND jsonb_typeof("steps") = 'array' AND jsonb_array_length("steps") BETWEEN 1 AND 50);
ALTER TABLE "file_process_trackers" ADD CONSTRAINT "file_process_trackers_shape_check"
  CHECK (jsonb_typeof("steps") = 'array' AND jsonb_array_length("steps") BETWEEN 1 AND 50);

-- A process never changes office (D-115): an office copy cannot become a platform row or another office's.
CREATE TRIGGER "local_court_processes_office_fixed" BEFORE UPDATE OF "office_id" ON "local_court_processes"
  FOR EACH ROW WHEN (OLD.office_id IS DISTINCT FROM NEW.office_id) EXECUTE FUNCTION nlq_reference_owner_fixed();

-- A tracker names a process its office sees (a platform row or its own copy); the API checks it, this is the backstop.
CREATE FUNCTION nlq_process_tracker_check() RETURNS trigger LANGUAGE plpgsql
SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.process_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM local_court_processes p
    WHERE p.id = NEW.process_id AND (p.office_id IS NULL OR p.office_id = NEW.office_id)
  ) THEN
    RAISE EXCEPTION 'tracker % names a process its office cannot see', NEW.id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "file_process_trackers_process_visible" BEFORE INSERT OR UPDATE OF "process_id" ON "file_process_trackers"
  FOR EACH ROW EXECUTE FUNCTION nlq_process_tracker_check();
