import { sanitizeTemplateHtml as clean } from './template-html';

describe('sanitizeTemplateHtml', () => {
  it('should keep the allowed subset, merge fields and Arabic text as written', () => {
    const html =
      '<h2 dir="rtl">عقد إيجار</h2><p>بين <strong>{{office.name}}</strong> و{{client.fullName}}</p><ul><li>أ</li></ul><br>';
    expect(clean(html)).toBe(html);
  });

  it('should drop script-like elements with their content', () => {
    expect(clean('<p>a</p><script>alert(1)</script><style>p{}</style><p>b</p>')).toBe(
      '<p>a</p><p>b</p>',
    );
    expect(clean('<SCRIPT src=x>alert(1)</ScRiPt >ok')).toBe('ok');
    expect(clean('<svg><script>alert(1)</script></svg>x')).toBe('x');
    expect(clean('<script>never closed')).toBe('');
  });

  it('should drop event handlers, links, images and unknown attributes', () => {
    expect(clean('<p onclick="x()" class="c" id="i">t</p>')).toBe('<p>t</p>');
    expect(clean('<a href="javascript:alert(1)">t</a><img src=x onerror=alert(1)>')).toBe('t');
    expect(clean('<p dir="rtl" dir="ltr" style="color:red">t</p>')).toBe('<p dir="rtl">t</p>');
    expect(clean('<p dir="evil">t</p>')).toBe('<p>t</p>');
  });

  it('should keep text alignment and table spans only in their safe form', () => {
    expect(clean('<p style="TEXT-ALIGN: Center;">t</p>')).toBe(
      '<p style="text-align:center">t</p>',
    );
    expect(clean('<p style="text-align:center;background:url(x)">t</p>')).toBe('<p>t</p>');
    expect(clean('<table><tr><td colspan="2" rowspan="x">a</td></tr></table>')).toBe(
      '<table><tr><td colspan="2">a</td></tr></table>',
    );
  });

  it('should escape stray angle brackets and ampersands but keep entities', () => {
    expect(clean('a < b && c > d &amp; &#1575; &lt;script&gt;')).toBe(
      'a &lt; b &amp;&amp; c &gt; d &amp; &#1575; &lt;script&gt;',
    );
    expect(clean('<scr<script>ipt>alert(1)</script>')).toBe('&lt;scr');
    expect(clean('<scr<b>ipt>x')).toBe('&lt;scr<b>ipt&gt;x</b>');
  });

  it('should remove comments and declarations', () => {
    expect(clean('<!DOCTYPE html><!-- <script>x</script> --><p>t</p><?php x ?>')).toBe('<p>t</p>');
    expect(clean('t<!-- never closed <p>')).toBe('t');
  });

  it('should balance tags', () => {
    expect(clean('<p><strong>a</p>b</em></div>')).toBe('<p><strong>a</strong></p>b');
    expect(clean('<ul><li>a')).toBe('<ul><li>a</li></ul>');
    expect(clean('<div><p><div>x')).toBe('<div><p><div>x</div></p></div>');
  });

  it('should keep the text after a self-closed or attribute-closed script-like element', () => {
    expect(clean('<iframe/>rest')).toBe('rest');
    expect(clean('<svg />a<p>b</p>')).toBe('a<p>b</p>');
    expect(clean('<script>x</script foo>rest')).toBe('rest');
    expect(clean('<p DIR="RTL">t</p>')).toBe('<p dir="rtl">t</p>');
    expect(clean("<p dir='ltr'>a</p><td colspan=3 rowspan='2'>b</td>")).toBe(
      '<p dir="ltr">a</p><td colspan="3" rowspan="2">b</td>',
    );
    expect(clean('<p dir>a</p><p style=>b</p>')).toBe('<p>a</p><p>b</p>');
  });

  it('should stay linear on hostile input', () => {
    const started = Date.now();
    clean('<a'.repeat(99_500));
    clean(`<p ${'a'.repeat(199_000)}>`);
    clean('<script></script>'.repeat(11_000));
    clean(`<p ${'a '.repeat(99_000)}>`);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
