-- CreateTable
CREATE TABLE "contract_analyses" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "language" "UiLanguage" NOT NULL,
    "jurisdiction" "Jurisdiction" NOT NULL,
    "risk_score" INTEGER NOT NULL,
    "risk_level" "AiRiskLevel" NOT NULL,
    "clauses" JSONB NOT NULL DEFAULT '[]',
    "missing_clauses" JSONB NOT NULL DEFAULT '[]',
    "recommendations" JSONB NOT NULL DEFAULT '[]',
    "dropped_clauses" INTEGER NOT NULL DEFAULT 0,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "chunks" INTEGER NOT NULL DEFAULT 1,
    "ai_job_id" UUID,
    "created_by_id" UUID NOT NULL,
    "regeneration" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contract_analyses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "contract_analyses_risk_score_check" CHECK ("risk_score" BETWEEN 0 AND 100)
);

-- CreateIndex
CREATE INDEX "contract_analyses_office_id_file_id_idx" ON "contract_analyses"("office_id", "file_id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_analyses_office_id_document_id_version_number_lang_key" ON "contract_analyses"("office_id", "document_id", "version_number", "language", "prompt_version", "regeneration");

-- AddForeignKey
ALTER TABLE "contract_analyses" ADD CONSTRAINT "contract_analyses_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_analyses" ADD CONSTRAINT "contract_analyses_document_id_office_id_fkey" FOREIGN KEY ("document_id", "office_id") REFERENCES "documents"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contract_analyses" ADD CONSTRAINT "contract_analyses_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contract_analyses" ADD CONSTRAINT "contract_analyses_created_by_id_office_id_fkey" FOREIGN KEY ("created_by_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Analyses are history: append-only for the app role, like ai_summaries (D-148, D-282).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexlegtiq_app') THEN
    REVOKE UPDATE, TRUNCATE ON "contract_analyses" FROM nexlegtiq_app;
  END IF;
  -- They quote document content: the read-only support role never reads them (as ai_summaries, D-119).
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexlegtiq_readonly') THEN
    REVOKE ALL ON "contract_analyses" FROM nexlegtiq_readonly;
  END IF;
END
$$;
