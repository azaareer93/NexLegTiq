import {
  aligned,
  htmlToText,
  MAX_BODY_CHARS,
  parseAddressList,
  parseHeaders,
  parseMailbox,
  parseMailgunMessage,
  senderVerified,
} from './parsed-message';

const headers = (...pairs: [string, string][]) => JSON.stringify(pairs);

describe('parseMailgunMessage (D-300)', () => {
  const base = {
    from: 'Layla Haddad <Layla@Example.com>',
    sender: 'bounce@example.com',
    recipient: 'f-abc@in.example.com',
    subject: '  Hearing   moved\r\n to Monday ',
    'body-plain': 'Line one\r\nLine two\u0000',
    'message-headers': headers(
      ['Message-Id', '<CAF123@mail.example.com>'],
      ['Date', 'Mon, 28 Dec 2026 09:30:00 +0200'],
      ['To', '"Office, Court" <f-abc@in.example.com>, other@example.org'],
      ['Cc', 'colleague@example.com'],
      ['DKIM-Signature', 'v=1; a=rsa-sha256; d=example.com; s=s1; b=xyz'],
      ['X-Mailgun-Dkim-Check-Result', 'Pass'],
      ['X-Mailgun-Spf', 'Neutral'],
    ),
  };

  it('should read the headers, addresses, subject and a cleaned text body', () => {
    const message = parseMailgunMessage(base);
    expect(message).toEqual({
      messageId: 'CAF123@mail.example.com',
      from: { address: 'layla@example.com', name: 'Layla Haddad' },
      to: ['f-abc@in.example.com', 'other@example.org'],
      cc: ['colleague@example.com'],
      recipients: ['f-abc@in.example.com'],
      subject: 'Hearing moved to Monday',
      sentAt: new Date('2026-12-28T07:30:00.000Z'),
      bodyText: 'Line one\nLine two',
      spamFlagged: false,
      senderVerified: true,
    });
  });

  it('should fall back to the HTML part as text, never as HTML', () => {
    const message = parseMailgunMessage({
      ...base,
      'body-plain': '  ',
      'body-html':
        '<html><head><style>p{}</style></head><body><p>Dear &amp; <b>Sir</b></p><script>alert(1)</script><div>مرحبا&#160;بكم</div></body></html>',
    });
    expect(message.bodyText).toBe('Dear & Sir\nمرحبا\u00a0بكم');
  });

  it('should hash the message when it has no Message-Id, the same way every time', () => {
    const fields = {
      ...base,
      'message-headers': headers(['Date', 'Mon, 28 Dec 2026 09:30:00 +0200']),
    };
    const first = parseMailgunMessage(fields).messageId;
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(parseMailgunMessage(fields).messageId).toBe(first);
  });

  it('should flag spam and cut a long body', () => {
    const message = parseMailgunMessage({
      ...base,
      'body-plain': 'x'.repeat(MAX_BODY_CHARS + 10),
      'message-headers': headers(['X-Mailgun-Sflag', 'Yes']),
    });
    expect(message.spamFlagged).toBe(true);
    expect(message.bodyText).toHaveLength(MAX_BODY_CHARS);
    expect(message.senderVerified).toBe(false);
  });

  it('should survive broken headers JSON and a missing From', () => {
    const message = parseMailgunMessage({ 'message-headers': '{not json', from: 'nobody' });
    expect(message.from).toBeNull();
    expect(message.sentAt).toBeNull();
    expect(message.senderVerified).toBe(false);
  });
});

describe('senderVerified (D-300)', () => {
  const pairs = (...extra: [string, string][]) => [...extra] as [string, string][];

  it('should count DKIM only for a signing domain aligned with the From domain', () => {
    const dkim = (d: string) =>
      pairs(['DKIM-Signature', `v=1; d=${d}; s=x`], ['X-Mailgun-Dkim-Check-Result', 'Pass']);
    expect(senderVerified(dkim('example.com'), 'a@example.com', undefined)).toBe(true);
    expect(senderVerified(dkim('mail.example.com'), 'a@example.com', undefined)).toBe(true);
    expect(senderVerified(dkim('attacker.net'), 'a@example.com', undefined)).toBe(false);
  });

  it('should refuse when any copy of the verdict is not Pass (a forged header next to Mailgun’s)', () => {
    const forged = pairs(
      ['X-Mailgun-Dkim-Check-Result', 'Fail'],
      ['DKIM-Signature', 'v=1; d=example.com; s=x'],
      ['X-Mailgun-Dkim-Check-Result', 'Pass'],
    );
    expect(senderVerified(forged, 'a@example.com', undefined)).toBe(false);
  });

  it('should refuse when one of several signatures is for another domain', () => {
    const two = pairs(
      ['DKIM-Signature', 'v=1; d=example.com; s=x'],
      ['DKIM-Signature', 'v=1; d=bulk-sender.net; s=y'],
      ['X-Mailgun-Dkim-Check-Result', 'Pass'],
    );
    expect(senderVerified(two, 'a@example.com', undefined)).toBe(false);
  });

  it('should count SPF only for an envelope sender aligned with the From domain', () => {
    const spf = pairs(['X-Mailgun-Spf', 'Pass']);
    expect(senderVerified(spf, 'a@example.com', 'bounces@example.com')).toBe(true);
    expect(senderVerified(spf, 'a@example.com', 'bounces@mailer.net')).toBe(false);
    expect(senderVerified(spf, 'a@example.com', undefined)).toBe(false);
  });
});

describe('address helpers', () => {
  it('should split lists at commas outside quotes and brackets, without duplicates', () => {
    expect(parseAddressList('"Doe, J" <j@x.com>, k@y.com, J@X.com, not-an-address')).toEqual([
      'j@x.com',
      'k@y.com',
    ]);
  });

  it('should read a mailbox with or without a display name', () => {
    expect(parseMailbox('j@x.com')).toEqual({ address: 'j@x.com', name: null });
    expect(parseMailbox('"Doe, J" <J@X.com>')).toEqual({ address: 'j@x.com', name: 'Doe, J' });
    expect(parseMailbox('<>')).toBeNull();
  });

  it('should align a domain with itself and its sub-domains only', () => {
    expect(aligned('example.com', 'EXAMPLE.com')).toBe(true);
    expect(aligned('a.example.com', 'example.com')).toBe(true);
    expect(aligned('badexample.com', 'example.com')).toBe(false);
  });

  it('should drop comments and decode entities when reading HTML', () => {
    expect(htmlToText('a<!-- hidden -->b<br>c &lt;d&gt; &#x41;')).toBe('ab\nc <d> A');
  });
  it('should decode every named and numeric entity it knows, and leave the rest as written', () => {
    expect(
      htmlToText('&quot;Hi&quot; &apos;there&apos;&nbsp;&amp; &#65;&#X42; &copy; &#0; &#x110000;'),
    ).toBe('"Hi" \'there\' & AB &copy; &#0; &#x110000;');
    expect(htmlToText('<style>p{}</style><title>T</title><p>One</p><div>Two</div>')).toBe(
      'One\nTwo\n',
    );
  });

  it('should keep only well-formed header pairs', () => {
    expect(parseHeaders(undefined)).toEqual([]);
    expect(parseHeaders('{"From":"x"}')).toEqual([]);
    expect(parseHeaders('[["From","a@b.test"],["Bad"],[1,"x"],"loose",["To","c@d.test"]]')).toEqual(
      [
        ['From', 'a@b.test'],
        ['To', 'c@d.test'],
      ],
    );
  });

  it('should refuse a mailbox that is not an email address, and read a quoted name', () => {
    expect(parseMailbox('not an address')).toBeNull();
    expect(parseMailbox(`${'a'.repeat(250)}@b.test`)).toBeNull();
    expect(parseMailbox('"Haddad, Layla" <Layla@Client.test>')).toEqual({
      address: 'layla@client.test',
      name: 'Haddad, Layla',
    });
    expect(parseAddressList(undefined)).toEqual([]);
    expect(aligned('example.com.', 'example.com')).toBe(true);
  });
});
