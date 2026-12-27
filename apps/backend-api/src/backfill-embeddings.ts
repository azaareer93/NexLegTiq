import { NestFactory } from '@nestjs/core';
import { Logger, PinoLogger } from 'nestjs-pino';

import { TenantRunner } from './common/tenancy/tenant-runner';
import { AppConfig } from './config/app-config';
import { PrismaService } from './database/prisma.service';
import { BackfillEmbeddingsModule, backfillEmbeddings } from './maintenance/backfill-embeddings';
import { EmbeddingQueue } from './modules/embeddings/embedding-queue';

// Entry of dist/backfill-embeddings.js (webpack.config.js): queues the embedding of existing documents and files,
// run by the operator in the worker container once embeddings are switched on (D-271). Safe to re-run.
async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(BackfillEmbeddingsModule, {
    bufferLogs: true,
  });
  const logger = app.get(Logger);
  app.useLogger(logger);
  try {
    const counts = await backfillEmbeddings({
      prisma: app.get(PrismaService),
      tenant: app.get(TenantRunner),
      queue: app.get(EmbeddingQueue),
      config: app.get(AppConfig),
      logger: await app.resolve(PinoLogger),
    });
    logger.log(counts, 'Embeddings backfill queued');
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  // eslint-disable-next-line no-console -- a failed boot has no logger yet; the operator reads stderr
  console.error(error);
  process.exit(1);
});
