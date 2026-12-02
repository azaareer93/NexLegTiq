-- Embeddings foundation (D-271): passages of each document's current version and a profile vector per legal file,
-- 1536-dim (text-embedding-3-small). The vector extension is created by the init migration.

-- CreateTable
CREATE TABLE "document_chunks" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "char_start" INTEGER NOT NULL,
    "char_end" INTEGER NOT NULL,
    "model" TEXT NOT NULL,
    "embedding" vector(1536),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_chunks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "document_chunks_offsets_check" CHECK ("char_start" >= 0 AND "char_end" > "char_start")
);

-- CreateTable
CREATE TABLE "file_embeddings" (
    "id" UUID NOT NULL,
    "office_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "source_hash" CHAR(64) NOT NULL,
    "embedding" vector(1536),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "file_embeddings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_chunks_office_id_document_id_idx" ON "document_chunks"("office_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_chunks_document_id_chunk_index_key" ON "document_chunks"("document_id", "chunk_index");

-- CreateIndex
CREATE UNIQUE INDEX "file_embeddings_file_id_office_id_key" ON "file_embeddings"("file_id", "office_id");

-- AddForeignKey
ALTER TABLE "document_chunks" ADD CONSTRAINT "document_chunks_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_chunks" ADD CONSTRAINT "document_chunks_document_id_office_id_fkey" FOREIGN KEY ("document_id", "office_id") REFERENCES "documents"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "file_embeddings" ADD CONSTRAINT "file_embeddings_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_embeddings" ADD CONSTRAINT "file_embeddings_file_id_office_id_fkey" FOREIGN KEY ("file_id", "office_id") REFERENCES "legal_files"("id", "office_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Nearest-neighbour search by cosine distance (`<=>`), D-271. HNSW needs no training data, so it is built on empty tables.
-- Queries filter by office_id too: the index returns candidates, the filter keeps the office's own.
CREATE INDEX "document_chunks_embedding_idx" ON "document_chunks" USING hnsw ("embedding" vector_cosine_ops);
CREATE INDEX "file_embeddings_embedding_idx" ON "file_embeddings" USING hnsw ("embedding" vector_cosine_ops);

-- Vectors are derived from document content: the read-only support role never reads them (as document_texts, D-119).
-- Repeated in docs/runbooks/db-roles.sql.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexlegtiq_readonly') THEN
    REVOKE ALL ON "document_chunks", "file_embeddings" FROM nexlegtiq_readonly;
  END IF;
END
$$;
