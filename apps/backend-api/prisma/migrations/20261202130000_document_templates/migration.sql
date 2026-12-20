-- Document templates (MVP-188, D-037, D-272): office_id NULL = a platform template, set = an office's own.

-- CreateEnum
CREATE TYPE "TemplateCategory" AS ENUM ('NDA', 'EMPLOYMENT', 'RENTAL', 'LEGAL_NOTICE', 'POA', 'COMPANY_FORMATION', 'DEMAND_LETTER', 'WILL', 'OTHER');

-- CreateTable
CREATE TABLE "document_templates" (
    "id" UUID NOT NULL,
    "office_id" UUID,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT,
    "category" "TemplateCategory" NOT NULL,
    "language" "UiLanguage" NOT NULL,
    "country" "Jurisdiction",
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "document_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_templates_office_id_category_idx" ON "document_templates"("office_id", "category");

-- AddForeignKey (RESTRICT: nulling office_id would turn an office's templates into platform templates)
ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
