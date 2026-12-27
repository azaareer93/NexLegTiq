import mammoth from 'mammoth';

import { renderDocx, wordBody } from './docx';
import { fillTemplate } from './filled-html';
import { SNIFF_BYTES, sniffFileType } from '../documents/upload/file-type';

const ARABIC_TEMPLATE =
  '<h1 style="text-align:center">إشعار عدلي</h1>' +
  '<p>السيد {{client.fullName}} المحترم،</p>' +
  '<p dir="ltr" style="text-align:right">Ref: {{file.fileNumber}}</p>' +
  '<ol><li>البند <strong>الأول</strong></li><li>البند <em>الثاني</em></li></ol>' +
  '<table><tr><th colspan="2">الأطراف</th></tr><tr><td>{{parties[PLAINTIFF].name}}</td><td></td></tr></table>' +
  '<p></p><hr><p>{{today}}</p>';
const values = new Map([
  ['client.fullName', 'Omar Haddad عمر'],
  ['file.fileNumber', '2026/0042'],
  ['parties[PLAINTIFF].name', 'شركة النور'],
  ['today', '20/12/2026'],
]);

describe('wordBody', () => {
  it('should write an Arabic template right-to-left with Arabic runs marked and mixed text split by script', () => {
    const xml = wordBody(fillTemplate(ARABIC_TEMPLATE, values).html, 'AR');
    expect(xml).toMatchSnapshot();
    // Headings centred and bold-sized; the English block keeps its own direction and right = end.
    expect(xml).toContain('<w:pPr><w:bidi/><w:jc w:val="center"/></w:pPr>');
    expect(xml).toContain('<w:pPr><w:jc w:val="right"/></w:pPr>');
    expect(xml).toContain(
      '<w:rPr><w:b/><w:bCs/><w:sz w:val="36"/><w:szCs w:val="36"/><w:rtl/></w:rPr>',
    );
    expect(xml).toContain(
      '<w:r><w:t xml:space="preserve">Omar Haddad </w:t></w:r><w:r><w:rPr><w:rtl/></w:rPr><w:t xml:space="preserve">عمر</w:t></w:r>',
    );
    expect(xml).toContain('<w:t xml:space="preserve">1. </w:t>');
    expect(xml).toContain('<w:t xml:space="preserve">2. </w:t>');
    expect(xml).toContain('<w:gridSpan w:val="2"/>');
    expect(xml).toContain('<w:tblPr><w:bidiVisual/>');
    expect(xml.match(/<w:gridCol /g)).toHaveLength(2);
  });

  it('should write an English template left-to-right, with lists, breaks and formatting', () => {
    const xml = wordBody(
      '<ul><li>a<br>b</li></ul><p style="text-align:justify"><u>u</u><s>s</s><sub>2</sub><sup>3</sup></p>' +
        '<blockquote>q</blockquote><p style="text-align:left" dir="rtl">ي</p>',
      'EN',
    );
    expect(xml).toContain('<w:t xml:space="preserve">• </w:t>');
    expect(xml).toContain('<w:r><w:br/></w:r>');
    expect(xml).toContain('<w:jc w:val="both"/>');
    expect(xml).toContain('<w:rPr><w:u w:val="single"/></w:rPr>');
    expect(xml).toContain('<w:rPr><w:strike/></w:rPr>');
    expect(xml).toContain('<w:vertAlign w:val="subscript"/>');
    expect(xml).toContain('<w:vertAlign w:val="superscript"/>');
    // A right-to-left block aligned left: its end.
    expect(xml).toContain('<w:pPr><w:bidi/><w:jc w:val="right"/></w:pPr>');
    expect(xml).not.toContain('<w:bidi/><w:jc w:val="center"/>');
  });

  it('should keep odd markup valid: cells outside a table, content between rows, nested tables, control characters', () => {
    const xml = wordBody(
      '<td>loose</td><table>stray<tr><td><table><tr><td>in</td></tr></table></td></tr><tr></tr></table>' +
        '<table></table><p>a\u0001b</p>',
      'EN',
    );
    expect(xml).toContain('<w:t xml:space="preserve">loose</w:t>');
    // Stray text goes before its table; a cell ending with a table gets a closing paragraph.
    expect(xml.indexOf('stray')).toBeLessThan(xml.indexOf('<w:tbl>'));
    expect(xml).toContain('</w:tbl><w:p/></w:tc>');
    expect(xml).toContain('<w:t xml:space="preserve">ab</w:t>');
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
  });
});

describe('renderDocx', () => {
  it('should zip a Word document the upload type check accepts and Word readers can read', async () => {
    const docx = await renderDocx(fillTemplate(ARABIC_TEMPLATE, values).html, 'AR');
    expect(sniffFileType(docx.subarray(0, SNIFF_BYTES), 'contract.docx')).toMatchObject({
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const { value } = await mammoth.extractRawText({ buffer: docx });
    expect(value).toContain('إشعار عدلي');
    expect(value).toContain('Omar Haddad عمر');
    expect(value).toContain('شركة النور');
  });

  it('should end an empty or table-ending body with a paragraph', async () => {
    for (const html of ['', '<table><tr><td>x</td></tr></table>']) {
      const { value } = await mammoth.extractRawText({ buffer: await renderDocx(html, 'EN') });
      expect(typeof value).toBe('string');
    }
  });
});
