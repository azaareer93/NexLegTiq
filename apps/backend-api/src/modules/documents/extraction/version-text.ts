import type { OcrResult } from './ocr';

/** The text of a version, as `DocumentExtraction` stores it. */
export interface VersionText {
  readonly text: string;
  readonly pageCount: number | null;
  readonly ocrEngine: string;
  readonly ocrConfidence?: number | null;
  readonly pageConfidences?: (number | null)[];
  readonly ocrCostUsd?: string;
}

export const tesseractText = (result: OcrResult): VersionText => ({
  text: result.text,
  pageCount: result.pageCount,
  ocrEngine: 'tesseract',
  ocrConfidence: result.confidence,
  pageConfidences: [...result.pageConfidences],
});

/** Written with a generated document's version (D-283): its text as filled in, kept instead of reading the file back. */
export const TEMPLATE_TEXT_ENGINE = 'template';

interface TextReader {
  documentText: {
    findFirst(args: {
      where: { documentId: string; versionNumber: number; ocrEngine: string };
      select: { text: true; pageCount: true };
    }): Promise<{ text: string; pageCount: number | null } | null>;
  };
}

/** The template text of a generated version, or null for an upload. */
export async function templateText(
  db: TextReader,
  job: { documentId: string; versionNumber: number },
): Promise<VersionText | null> {
  const row = await db.documentText.findFirst({
    where: { ...job, ocrEngine: TEMPLATE_TEXT_ENGINE },
    select: { text: true, pageCount: true },
  });
  return row && { ...row, ocrEngine: TEMPLATE_TEXT_ENGINE };
}
