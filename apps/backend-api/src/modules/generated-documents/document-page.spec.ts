import { amiriFaces, documentPage } from './document-page';
import { fillTemplate } from './filled-html';

describe('documentPage', () => {
  it('should print an Arabic template right-to-left with values isolated, and nothing loadable', () => {
    const { html } = fillTemplate(
      '<h2 style="text-align:center">وكالة عامة</h2><p>أنا {{client.fullName}} أوكل المحامي {{user.fullName}}.</p>',
      new Map([
        ['client.fullName', 'Omar <script>alert(1)</script>'],
        ['user.fullName', 'ليلى Haddad'],
      ]),
    );
    const page = documentPage(html, 'AR', () => '/* fonts */');
    expect(page).toMatchSnapshot();
    expect(page).toContain('<html lang="ar" dir="rtl">');
    expect(page).toContain("default-src 'none'");
    expect(page).not.toContain('<script>');
  });

  it('should print an English template left-to-right', () => {
    expect(documentPage('<p>x</p>', 'EN', () => '')).toContain('<html lang="en" dir="ltr">');
  });

  it('should embed the four Amiri faces once, from the installed package', () => {
    const faces = amiriFaces();
    expect(faces.match(/@font-face/g)).toHaveLength(4);
    expect(faces).toContain('font-family:AmiriArabic;font-weight:700');
    expect(faces).toContain('font-family:AmiriLatin;font-weight:400');
    expect(amiriFaces()).toBe(faces);
    expect(documentPage('', 'AR')).toContain(faces);
  });
});
