-- Plan entitlements for the Phase 2 AI features (MVP-187, D-297).
-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "case_questions_monthly" INTEGER DEFAULT 0,
ADD COLUMN     "contract_analyses_monthly" INTEGER DEFAULT 0,
ADD COLUMN     "transcription_minutes_monthly" INTEGER DEFAULT 0;

-- D-297: a quota is never negative (null = unlimited).
ALTER TABLE "plans" ADD CONSTRAINT "plans_contract_analyses_monthly_check" CHECK ("contract_analyses_monthly" IS NULL OR "contract_analyses_monthly" >= 0);
ALTER TABLE "plans" ADD CONSTRAINT "plans_case_questions_monthly_check" CHECK ("case_questions_monthly" IS NULL OR "case_questions_monthly" >= 0);
ALTER TABLE "plans" ADD CONSTRAINT "plans_transcription_minutes_monthly_check" CHECK ("transcription_minutes_monthly" IS NULL OR "transcription_minutes_monthly" >= 0);

-- D-297: the seeded paid plans get the Phase 2 AI features and their starting quotas, so offices on them keep contract
-- analysis, evidence and case questions after this release. The columns are new, so no admin edit is overwritten; a flag
-- an admin already set on a plan wins (`||` keeps the right-hand value). Free (PS_FREE) and admin-made plans get none.
UPDATE "plans" AS p
SET "contract_analyses_monthly" = q.analyses,
    "case_questions_monthly" = q.questions,
    "transcription_minutes_monthly" = q.minutes,
    "features" = '{"contractAnalysis": true, "evidence": true, "caseQa": true, "transcription": true}'::jsonb || p."features"
FROM (VALUES
    ('PS_STARTER', 10, 100, 60),
    ('PS_PROFESSIONAL', 20, 200, 120),
    ('PS_ENTERPRISE', 40, 400, 240),
    ('GLOBAL_SOLO', 10, 100, 60),
    ('GLOBAL_SMALL_FIRM', 20, 200, 120),
    ('GLOBAL_PROFESSIONAL', 40, 400, 240),
    ('GLOBAL_ENTERPRISE', 80, 800, 480)
) AS q(code, analyses, questions, minutes)
WHERE p."code" = q.code;
