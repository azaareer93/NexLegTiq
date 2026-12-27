import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

import { FieldCipher } from './common/crypto/field-cipher';
import { PrismaService } from './database/prisma.service';
import { KeyRotationModule, rotateEncryption } from './maintenance/key-rotation';

// Entry of dist/rotate-encryption.js (webpack.config.js): re-encrypts every field under the current ENCRYPTION_KEY,
// run by the operator in the worker container after a key change (docs/runbooks/secrets-rotation.md, D-270).
async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(KeyRotationModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);
  try {
    const counts = await rotateEncryption(app.get(PrismaService), app.get(FieldCipher));
    logger.log(counts, 'Encryption key rotation done');
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  // eslint-disable-next-line no-console -- a failed boot has no logger yet; the operator reads stderr
  console.error(error);
  process.exit(1);
});
