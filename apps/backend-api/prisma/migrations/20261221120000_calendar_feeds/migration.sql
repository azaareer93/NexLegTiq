-- Calendar subscription (MVP-200, D-286): one private iCal feed per user; the token is stored as SHA-256 only.

-- CreateTable
CREATE TABLE "calendar_feeds" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "include_tasks" BOOLEAN NOT NULL DEFAULT true,
    "include_client_names" BOOLEAN NOT NULL DEFAULT false,
    "fetch_count" INTEGER NOT NULL DEFAULT 0,
    "last_fetched_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calendar_feeds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "calendar_feeds_token_hash_key" ON "calendar_feeds"("token_hash");

-- CreateIndex
CREATE INDEX "calendar_feeds_office_id_idx" ON "calendar_feeds"("office_id");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_feeds_user_id_office_id_key" ON "calendar_feeds"("user_id", "office_id");

-- AddForeignKey
ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_user_id_office_id_fkey" FOREIGN KEY ("user_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;
