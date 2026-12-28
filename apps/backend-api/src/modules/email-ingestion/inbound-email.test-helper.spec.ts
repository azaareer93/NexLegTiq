import type { Test } from 'supertest';

import { mailgunPost, SAMPLE_PDF } from './inbound-email.test-helper';
import { verifyMailgunSignature } from './mailgun-signature';
import { parseMailgunMessage } from './parsed-message';

const KEY = 'ci-only-mailgun-signing-key';

/** Collects what `mailgunPost` puts on a supertest request. */
function fakeRequest() {
  const fields: Record<string, string> = {};
  const files: string[] = [];
  const req = {
    field(name: string, value: string) {
      fields[name] = value;
      return req;
    },
    attach(_name: string, _content: Buffer, options: { filename: string }) {
      files.push(options.filename);
      return req;
    },
  };
  return { req: req as unknown as Test, fields, files };
}

describe('the signed sample post (integration fixture)', () => {
  it('should be a post the receiver accepts: signed, parsed and vouched for', () => {
    const { req, fields, files } = fakeRequest();
    const sent = mailgunPost(req, KEY, {
      to: 'f-abcdefghijklmnopqrstuvwxyz@in.example.test',
      from: 'Sami <sami@office.test>',
      attachments: [{ filename: 'notice.pdf', content: SAMPLE_PDF }],
      token: 't'.repeat(50),
    });
    expect(sent.token).toBe('t'.repeat(50));
    expect(files).toEqual(['notice.pdf']);
    expect(verifyMailgunSignature(fields, KEY)).toBe('valid');
    const message = parseMailgunMessage(fields);
    expect(message).toMatchObject({
      subject: 'Hearing moved',
      senderVerified: true,
      spamFlagged: false,
    });
  });

  it('should be able to send unsigned, spam-flagged, aged mail', () => {
    const { req, fields, files } = fakeRequest();
    mailgunPost(req, KEY, {
      to: 'f-abcdefghijklmnopqrstuvwxyz@in.example.test',
      from: 'layla@client.test',
      subject: 'Contract',
      body: 'See attached.',
      messageId: 'fixed-id',
      dkim: false,
      spam: true,
      signedAgo: 13 * 60 * 60,
    });
    expect(files).toEqual([]);
    expect(verifyMailgunSignature(fields, KEY)).toBe('stale');
    expect(parseMailgunMessage(fields)).toMatchObject({
      subject: 'Contract',
      messageId: 'fixed-id@client.test',
      senderVerified: false,
      spamFlagged: true,
    });
  });
});
