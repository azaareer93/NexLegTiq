-- Portal messaging (MVP-202, D-280): one thread per (file, portal account), encrypted messages.

-- CreateEnum
CREATE TYPE "PortalThreadStatus" AS ENUM ('OPEN', 'CLOSED');

-- AlterEnum
ALTER TYPE "TimelineEventType" ADD VALUE 'CLIENT_MESSAGE';

-- CreateTable
CREATE TABLE "portal_threads" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "client_user_id" UUID NOT NULL,
    "status" "PortalThreadStatus" NOT NULL DEFAULT 'OPEN',
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_id" UUID,
    "last_message_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "office_notified_at" TIMESTAMPTZ(3),
    "client_notified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "portal_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_messages" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "thread_id" UUID NOT NULL,
    "sender_user_id" UUID,
    "sender_client_user_id" UUID,
    "body" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "portal_threads_client_user_id_idx" ON "portal_threads"("client_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "portal_threads_id_office_id_key" ON "portal_threads"("id", "office_id");

-- CreateIndex
CREATE UNIQUE INDEX "portal_threads_office_id_file_id_client_user_id_key" ON "portal_threads"("office_id", "file_id", "client_user_id");

-- CreateIndex
CREATE INDEX "portal_messages_office_id_thread_id_id_idx" ON "portal_messages"("office_id", "thread_id", "id" DESC);

-- AddForeignKey
ALTER TABLE "portal_threads" ADD CONSTRAINT "portal_threads_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_threads" ADD CONSTRAINT "portal_threads_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_threads" ADD CONSTRAINT "portal_threads_client_id_office_id_fkey" FOREIGN KEY ("client_id", "office_id") REFERENCES "clients"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_threads" ADD CONSTRAINT "portal_threads_client_user_id_fkey" FOREIGN KEY ("client_user_id") REFERENCES "client_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_threads" ADD CONSTRAINT "portal_threads_closed_by_id_office_id_fkey" FOREIGN KEY ("closed_by_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_thread_id_office_id_fkey" FOREIGN KEY ("thread_id", "office_id") REFERENCES "portal_threads"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_sender_user_id_office_id_fkey" FOREIGN KEY ("sender_user_id", "office_id") REFERENCES "users"("id", "office_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_sender_client_user_id_fkey" FOREIGN KEY ("sender_client_user_id") REFERENCES "client_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Exactly one sender: an office user or the thread's portal account.
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_one_sender_check"
  CHECK (num_nonnulls("sender_user_id", "sender_client_user_id") = 1);

-- Message text is always field-encrypted (D-056): never stored as plaintext.
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_body_encrypted_check" CHECK ("body" ~ '^v[0-9]+:');

-- A closed thread says when and by whom; an open one carries neither.
ALTER TABLE "portal_threads" ADD CONSTRAINT "portal_threads_closed_check"
  CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL AND "closed_by_id" IS NOT NULL));

-- The office's unread client messages per thread (badges): only unread rows from the portal side.
CREATE INDEX "portal_messages_unread_from_client_idx" ON "portal_messages"("office_id", "thread_id")
  WHERE "read_at" IS NULL AND "sender_client_user_id" IS NOT NULL;
