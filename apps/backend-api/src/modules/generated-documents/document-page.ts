import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

// Resolved at run time from the app directory: webpack would otherwise try to bundle the font files.
const fromCwd = createRequire(join(process.cwd(), 'noop.js'));
let fonts: string | undefined;

/**
 * Amiri, the documents' font (D-088), embedded as data URIs like the invoice fonts (D-171). Two families: Chromium picks
 * the Arabic file for Arabic letters and the Latin one for the rest, so mixed text needs no unicode-range.
 */
export function amiriFaces(): string {
  fonts ??= ['arabic-400', 'arabic-700', 'latin-400', 'latin-700']
    .map((face) => {
      const [subset = '', weight = ''] = face.split('-');
      const family = subset === 'arabic' ? 'AmiriArabic' : 'AmiriLatin';
      const path = `@fontsource/amiri/files/amiri-${subset}-${weight}-normal.woff2`;
      const data = readFileSync(fromCwd.resolve(path)).toString('base64');
      return `@font-face{font-family:${family};font-weight:${weight};src:url(data:font/woff2;base64,${data}) format('woff2');}`;
    })
    .join('\n');
  return fonts;
}

const STYLE = `@page{size:A4;margin:20mm}
body{margin:0;font-family:AmiriLatin,AmiriArabic,serif;font-size:13pt;line-height:1.7;color:#111}
h1{font-size:20pt}h2{font-size:17pt}h3{font-size:15pt}h4{font-size:13.5pt}
p{margin:0 0 8pt}
table{border-collapse:collapse;width:100%;margin:6pt 0}
td,th{border:1px solid #555;padding:4pt 6pt;vertical-align:top}
blockquote{margin-block:6pt;margin-inline:18pt 0;padding-inline-start:8pt;border-inline-start:2pt solid #999}
.nlq-missing{color:#555}`;

/**
 * The printable page of a filled template (D-283): the body is the sanitized subset with every value escaped (D-272),
 * so nothing in it can load or run anything; the CSP says the same to Chromium. The page direction follows the template's
 * language, blocks keep their own `dir`, and each value is a `<bdi>`.
 */
export function documentPage(
  body: string,
  language: 'AR' | 'EN',
  fontFaces: () => string = amiriFaces,
): string {
  const lang = language === 'AR' ? 'ar' : 'en';
  const dir = language === 'AR' ? 'rtl' : 'ltr';
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
<style>
${fontFaces()}
${STYLE}
</style>
</head>
<body>
${body}
</body>
</html>`;
}
