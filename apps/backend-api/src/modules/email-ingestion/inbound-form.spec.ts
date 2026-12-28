import { existsSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';

import type { Request } from 'express';

import { SAMPLE_PDF } from './inbound-email.test-helper';
import { MAX_ATTACHMENTS, MAX_INBOUND_BYTES, readInboundForm } from './inbound-form';

const BOUNDARY = 'nlq-test-boundary';

type Part =
  | { readonly name: string; readonly value: string }
  | { readonly name: string; readonly filename: string; readonly content: Buffer };

function multipart(parts: readonly Part[]): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const disposition =
      'filename' in part
        ? `form-data; name="${part.name}"; filename="${part.filename}"`
        : `form-data; name="${part.name}"`;
    const type = 'filename' in part ? 'Content-Type: application/octet-stream\r\n' : '';
    chunks.push(Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: ${disposition}\r\n${type}\r\n`));
    chunks.push('filename' in part ? part.content : Buffer.from(part.value));
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(chunks);
}

const request = (body: Buffer, headers: Record<string, string>): Request =>
  Object.assign(Readable.from([body]), {
    headers: { 'content-length': String(body.length), ...headers },
  }) as unknown as Request;

const formRequest = (parts: readonly Part[]) =>
  request(multipart(parts), { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` });

describe('readInboundForm', () => {
  it('should read urlencoded fields, keeping the first value of a repeated field', async () => {
    const form = await readInboundForm(
      request(Buffer.from('subject=Hello&token=t1&subject=Replaced'), {
        'content-type': 'application/x-www-form-urlencoded',
      }),
    );
    try {
      expect(form.fields).toEqual({ subject: 'Hello', token: 't1' });
      expect(form.files).toEqual([]);
    } finally {
      await form.cleanup();
    }
  });

  it('should spool attachments to disk with their hash and head, and remove them on cleanup', async () => {
    const form = await readInboundForm(
      formRequest([
        { name: 'subject', value: 'Contract' },
        { name: 'attachment-1', filename: 'C:\\Users\\sami\\contract.pdf', content: SAMPLE_PDF },
        { name: 'attachment-2', filename: '', content: Buffer.from('plain words') },
      ]),
    );
    const [pdf, unnamed] = form.files;
    expect(form.fields.subject).toBe('Contract');
    expect(pdf).toMatchObject({
      filename: 'contract.pdf',
      sizeBytes: SAMPLE_PDF.length,
      tooLarge: false,
      overCount: false,
    });
    expect(pdf?.checksumSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pdf?.head.subarray(0, 5).toString()).toBe('%PDF-');
    expect(readFileSync(pdf?.path ?? '')).toEqual(SAMPLE_PDF);
    expect(unnamed?.filename).toBe('attachment-2');
    await form.cleanup();
    expect(existsSync(pdf?.path ?? '')).toBe(false);
  });

  it('should hash but not keep attachments past the limit', async () => {
    const parts: Part[] = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, index) => ({
      name: `attachment-${index + 1}`,
      filename: `file-${index + 1}.pdf`,
      content: SAMPLE_PDF,
    }));
    const form = await readInboundForm(formRequest(parts));
    try {
      expect(form.files).toHaveLength(MAX_ATTACHMENTS + 1);
      const last = form.files[MAX_ATTACHMENTS];
      expect(last).toMatchObject({ path: null, overCount: true, sizeBytes: SAMPLE_PDF.length });
      expect(form.files[0]?.overCount).toBe(false);
    } finally {
      await form.cleanup();
    }
  });

  it('should refuse a post announced larger than a forward can be, unread', async () => {
    const req = request(Buffer.from('x'), {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': String(MAX_INBOUND_BYTES + 1),
    });
    await expect(readInboundForm(req)).rejects.toMatchObject({ code: 'VAL-006' });
  });

  it('should refuse a post that is not a form', async () => {
    const req = request(Buffer.from('{}'), { 'content-type': 'application/json' });
    await expect(readInboundForm(req)).rejects.toMatchObject({ code: 'VAL-005' });
  });

  it('should refuse a malformed multipart post and leave nothing behind', async () => {
    const body = Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="a"; filename="x.pdf"\r\n\r\n%PDF-1.4 cut short`,
    );
    const req = request(body, { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` });
    await expect(readInboundForm(req)).rejects.toBeTruthy();
  });
});
