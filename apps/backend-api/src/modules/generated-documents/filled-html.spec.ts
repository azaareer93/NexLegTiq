import { decodeEntities, fillTemplate, htmlTokens, MISSING_MARK, plainText } from './filled-html';

const values = new Map([
  ['client.fullName', 'Omar <b>"O\'Neil"</b> & Co'],
  ['client.address', 'Ramallah\nAl-Irsal St'],
  ['file.title', 'قضية إيجار'],
]);

describe('fillTemplate', () => {
  it('should escape every value, isolate it in <bdi>, and turn its line breaks into <br>', () => {
    const filled = fillTemplate(
      '<p>{{client.fullName}} — {{ client.address }}</p><p>{{file.title}}</p>',
      values,
    );
    expect(filled.html).toBe(
      '<p><bdi>Omar &lt;b&gt;&quot;O&#39;Neil&quot;&lt;/b&gt; &amp; Co</bdi> — ' +
        '<bdi>Ramallah<br>Al-Irsal St</bdi></p><p><bdi>قضية إيجار</bdi></p>',
    );
    expect(filled).toMatchObject({
      fields: ['client.fullName', 'client.address', 'file.title'],
      missing: [],
      overridden: [],
    });
  });

  it('should list each missing field once and print a blank line for it', () => {
    const filled = fillTemplate(
      '<p>{{client.nationalId}} / {{client.nationalId}} {{today}}</p>',
      values,
    );
    expect(filled.html).toBe(`<p>${MISSING_MARK} / ${MISSING_MARK} ${MISSING_MARK}</p>`);
    expect(filled.missing).toEqual(['client.nationalId', 'today']);
    expect(filled.fields).toEqual(['client.nationalId', 'today']);
  });

  it("should prefer the user's overrides, fill missing fields from them and ignore blank or inherited ones", () => {
    const filled = fillTemplate(
      '<p>{{file.title}} {{client.nationalId}} {{client.phone}} {{constructor}}</p>',
      values,
      { 'file.title': 'Lease <x>', 'client.nationalId': '401', 'client.phone': '' },
    );
    expect(filled.html).toBe(
      `<p><bdi>Lease &lt;x&gt;</bdi> <bdi>401</bdi> ${MISSING_MARK} ${MISSING_MARK}</p>`,
    );
    expect(filled.overridden).toEqual(['file.title', 'client.nationalId']);
    expect(filled.missing).toEqual(['client.phone', 'constructor']);
  });
});

describe('htmlTokens and decodeEntities', () => {
  it('should split tags (lower-cased, with attributes) from text', () => {
    expect([...htmlTokens('<P dir="rtl">a &amp; b<br></P>')]).toEqual([
      { tag: 'p', closing: false, attributes: ' dir="rtl"' },
      { text: 'a &amp; b' },
      { tag: 'br', closing: false, attributes: '' },
      { tag: 'p', closing: true, attributes: '' },
    ]);
  });

  it('should decode the basic named, decimal and hex entities and keep anything else as written', () => {
    expect(decodeEntities('&lt;&AMP;&quot;&apos;&nbsp;&#1605;&#x645;&copy;&#0;&#x110000;')).toBe(
      '<&"\'\u00a0مم&copy;&#0;&#x110000;',
    );
  });
});

describe('plainText', () => {
  it('should give one line per block, cells apart and whitespace collapsed', () => {
    const html =
      '<h1>عقد\n  إيجار</h1><p>Between <bdi>A</bdi> and <bdi>B</bdi><br>today</p>' +
      '<table><tr><td>one</td><td>two</td></tr></table><ul><li>first</li></ul><hr><p> </p>';
    expect(plainText(html)).toBe('عقد إيجار\nBetween A and B\ntoday\none two\nfirst');
  });
});
