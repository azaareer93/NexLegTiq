import { chunkText, CHUNK_CHARS } from './chunk-text';

const slices = (text: string, size?: number, overlap?: number) =>
  chunkText(text, size, overlap).map(({ start, end }) => text.slice(start, end));

describe('chunkText', () => {
  it('gives no chunk for empty or blank text, one for short text (trimmed)', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText(' \n\t ')).toEqual([]);
    expect(slices('  عقد إيجار  \n')).toEqual(['عقد إيجار']);
  });

  it('cuts long English text at word boundaries, within the size, with overlap', () => {
    const words = Array.from({ length: 2000 }, (_, i) => `word${i}`);
    const text = words.join(' ');
    const chunks = slices(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(CHUNK_CHARS);
      // Whole words only: every token is one of the input words.
      for (const token of chunk.split(' ')) expect(words).toContain(token);
    }
    // Consecutive chunks share text (the overlap), and together cover every word.
    chunks.slice(1).forEach((chunk, i) => {
      const previousTail = (chunks[i] ?? '').split(' ').slice(-3).join(' ');
      expect(chunk).toContain(previousTail);
    });
    expect(new Set(chunks.join(' ').split(' '))).toEqual(new Set(words));
  });

  it('cuts Arabic text at word boundaries too', () => {
    const sentence =
      'قضت المحكمة بإلزام المدعى عليه بدفع الأجرة المستحقة عن المدة المتفق عليها في العقد';
    const text = Array.from({ length: 200 }, () => sentence).join(' ');
    const chunks = slices(text, 500, 60);
    const words = new Set(sentence.split(' '));
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(500);
      for (const token of chunk.split(' ')) expect(words).toContain(token);
    }
  });

  it('prefers a paragraph break in the second half of the window', () => {
    const first = 'a'.repeat(70) + ' ' + 'b'.repeat(20);
    const text = `${first}\n\n${'c '.repeat(60)}`;
    const [chunk] = slices(text, 100, 10);
    expect(chunk).toBe(first);
  });

  it('cuts inside a word only when the window has no whitespace, and always advances', () => {
    const text = 'x'.repeat(250);
    const spans = chunkText(text, 100, 20);
    expect(spans[0]).toEqual({ start: 0, end: 100 });
    expect(spans.at(-1)?.end).toBe(250);
    const starts = spans.map((span) => span.start);
    expect(starts).toEqual([...new Set(starts)].sort((x, y) => x - y));
  });
});
