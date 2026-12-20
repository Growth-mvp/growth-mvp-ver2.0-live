import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parsePdf } from './pdfImporter';

type TestPdfDocument = {
  on(event: 'data', listener: (chunk: Buffer) => void): void;
  on(event: 'end', listener: () => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  registerFont(name: string, filePath: string): TestPdfDocument;
  addPage(options: { size: string }): TestPdfDocument;
  font(name: string): TestPdfDocument;
  fontSize(size: number): TestPdfDocument;
  text(value: string): TestPdfDocument;
  end(): void;
};
const PDFDocument = require('pdfkit') as new (options: { autoFirstPage: boolean; compress: boolean }) => TestPdfDocument;

async function makeJapanesePolicyPdf(): Promise<Buffer> {
  const document = new PDFDocument({ autoFirstPage: false, compress: false });
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
  });
  document.registerFont('NotoSansJP', path.join(process.cwd(), 'public/fonts/NotoSansJP-Regular.ttf'));
  for (let page = 1; page <= 31; page += 1) {
    document.addPage({ size: 'A4' }).font('NotoSansJP').fontSize(12)
      .text(page === 26 ? '第26頁 経営方針 受注前に施工条件と採算を確認する。' : `第${page}頁 架空の方針説明です。`);
  }
  document.end();
  return completed;
}

describe('PDF importer using generated Japanese binary PDF', () => {
  it('extracts Japanese text on page 26 of a 31-page PDF when the company knowledge cap is 40', async () => {
    const buffer = await makeJapanesePolicyPdf();
    const result = await parsePdf(buffer, { maxPages: 40 });
    expect(result.totalPages).toBe(31);
    expect(result.processedPages).toBe(31);
    expect(result.pages[25].text).toContain('受注前に施工条件と採算を確認する');
    expect(result.warnings).toHaveLength(0);
  });

  it('uses the packaged Japanese fixture as a real parser input', async () => {
    const fixture = await readFile(path.join(process.cwd(), 'lib/companyKnowledge/fixtures/japanese-policy.pdf'));
    const result = await parsePdf(fixture, { maxPages: 40 });
    expect(result.totalPages).toBeGreaterThan(0);
    expect(result.pages.some((page) => page.text.length > 0)).toBe(true);
  });
});
