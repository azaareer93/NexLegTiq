import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream';
import type { Readable } from 'node:stream';
import { pipeline as pipelineAsync } from 'node:stream/promises';

import { MAX_UPLOAD_BYTES, OriginalFilenameSchema } from '@nexlegtiq/shared-contracts';
import busboy from 'busboy';
import type { Request } from 'express';

import { AppException } from '../../common/errors/app.exception';
import { SNIFF_BYTES } from '../documents/upload/file-type';
import { discardBody } from '../documents/upload/multipart';

/** Mailgun refuses messages over 25 MB; a post bigger than this is not one of its forwards. */
export const MAX_INBOUND_BYTES = 40 * 1024 * 1024;
/** Attachments kept per email; the rest are recorded as skipped (VAL-001). */
export const MAX_ATTACHMENTS = 20;
/** Text fields: `body-html` of a long thread can be large; a longer value is cut (the text part is preferred anyway). */
const MAX_FIELD_BYTES = 2 * 1024 * 1024;

/** An attachment written to the API's temporary disk while the post is read (never held in memory whole). */
export interface SpooledFile {
  readonly filename: string;
  /** Null once over `MAX_ATTACHMENTS` (not written) or over the size limit (written, then removed). */
  readonly path: string | null;
  readonly sizeBytes: number;
  readonly checksumSha256: string;
  /** The first 64 KiB, to judge the type by its bytes (D-126). */
  readonly head: Buffer;
  readonly tooLarge: boolean;
  readonly overCount: boolean;
}

export interface InboundForm {
  readonly fields: Readonly<Record<string, string>>;
  readonly files: readonly SpooledFile[];
  /** Removes the temporary files; call it whatever happens next. */
  readonly cleanup: () => Promise<void>;
}

/**
 * Reads the provider's post (`multipart/form-data`, or urlencoded when a message has no attachment) to the end: the
 * signature fields may come after the attachments, so nothing is trusted or stored before the whole post is in. Files
 * go to a private temporary directory, hashed on the way. A post announced larger than `MAX_INBOUND_BYTES` is refused
 * unread (413 VAL-006); one in another format is 415 VAL-005.
 */
export async function readInboundForm(req: Request): Promise<InboundForm> {
  const announced = Number(req.headers['content-length'] ?? 0);
  if (announced > MAX_INBOUND_BYTES) {
    await discardBody(req);
    throw new AppException('VAL-006', 'The message is too large');
  }
  let parser: busboy.Busboy;
  try {
    parser = busboy({
      headers: req.headers,
      defParamCharset: 'utf8',
      limits: {
        fieldSize: MAX_FIELD_BYTES,
        fields: 200,
        files: MAX_ATTACHMENTS * 2,
        fileSize: MAX_UPLOAD_BYTES + 1,
      },
    });
  } catch {
    await discardBody(req);
    throw new AppException('VAL-005', 'Expected a form post');
  }
  const dir = await mkdtemp(join(tmpdir(), 'nlq-inbound-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  const fields: Record<string, string> = {};
  const writes: Promise<SpooledFile>[] = [];
  let received = 0;
  let tooBig = false;
  req.on('data', (chunk: Buffer) => {
    received += chunk.length;
    if (received > MAX_INBOUND_BYTES) tooBig = true;
  });
  parser.on('field', (name, value) => {
    // The first value wins: a field sent twice cannot replace what was read.
    if (!(name in fields)) fields[name] = value;
  });
  parser.on('file', (_name, stream, info) => {
    const index = writes.length;
    const sent = ((info.filename as string | undefined) ?? '').replace(/^.*[/\\]/, '');
    const parsedName = OriginalFilenameSchema.safeParse(sent);
    const filename = parsedName.success ? parsedName.data : `attachment-${index + 1}`;
    writes.push(spool(stream, filename, index < MAX_ATTACHMENTS ? join(dir, `${index}`) : null));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      parser.on('close', resolve);
      parser.on('error', reject);
      pipeline(req, parser, (error) => {
        if (error) reject(error);
      });
    });
    const files = await Promise.all(writes);
    if (tooBig) throw new AppException('VAL-006', 'The message is too large');
    return { fields, files, cleanup };
  } catch (error) {
    await Promise.allSettled(writes);
    await cleanup();
    throw error;
  }
}

/** Writes one part to `path` (or nowhere), hashing it and keeping its head; a part over the size limit is removed. */
async function spool(
  stream: Readable,
  filename: string,
  path: string | null,
): Promise<SpooledFile> {
  const hash = createHash('sha256');
  const head: Buffer[] = [];
  let headBytes = 0;
  let sizeBytes = 0;
  let cut = false;
  stream.on('limit', () => {
    cut = true;
  });
  stream.on('data', (chunk: Buffer) => {
    hash.update(chunk);
    sizeBytes += chunk.length;
    if (headBytes < SNIFF_BYTES) {
      head.push(chunk);
      headBytes += chunk.length;
    }
  });
  if (path) {
    await pipelineAsync(stream, createWriteStream(path, { mode: 0o600 }));
  } else {
    stream.resume();
    await new Promise((resolve) => stream.once('end', resolve));
  }
  const tooLarge = cut || sizeBytes > MAX_UPLOAD_BYTES;
  if (tooLarge && path) await rm(path, { force: true });
  return {
    filename,
    path: path && !tooLarge ? path : null,
    sizeBytes,
    checksumSha256: hash.digest('hex'),
    head: Buffer.concat(head).subarray(0, SNIFF_BYTES),
    tooLarge,
    overCount: path === null,
  };
}
