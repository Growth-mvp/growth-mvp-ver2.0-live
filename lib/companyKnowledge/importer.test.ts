import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { buildKnowledgeChunks, parseCompanyKnowledgeSource } from './importer';

const mockParsePdf = jest.fn();
jest.mock('@/utils/stage1/importers/pdfImporter', () => ({
  parsePdf: (...args: unknown[]) => mockParsePdf(...args),
}));

describe('company knowledge document importer', () => {
  beforeEach(() => mockParsePdf.mockResolvedValue({ totalPages: 1, processedPages: 1, pages: [{ pageNumber: 1, text: '人事評価基準: 顧客課題の把握を評価する。', isPriority: false }], warnings: [] }));
  it('parses supported formats in memory and produces source references for review', async () => {
    const pdf = await parseCompanyKnowledgeSource({ filename: 'policy.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-fixture') });
    expect(pdf.sourceRefs[0]).toMatchObject({ label: 'p.1' });

    const docx = new JSZip();
    docx.file('word/document.xml', '<w:document><w:p><w:r><w:t>社内方針 人を特定しない</w:t></w:r></w:p></w:document>');
    const word = await parseCompanyKnowledgeSource({ filename: 'policy.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: await docx.generateAsync({ type: 'nodebuffer' }) });
    expect(word.content).toContain('社内方針');

    const pptx = new JSZip();
    pptx.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>中期経営方針</a:t></a:r></a:p></p:sld>');
    const slides = await parseCompanyKnowledgeSource({ filename: 'plan.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: await pptx.generateAsync({ type: 'nodebuffer' }) });
    expect(slides.sourceRefs[0]).toMatchObject({ label: 'slide.1' });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['設問','評価（1〜5）'], ['連携','4'], ['連携','3']]), '集計');
    const sheet = await parseCompanyKnowledgeSource({ filename: 'survey.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Uint8Array) });
    expect(sheet.content).toContain('平均値');
  });

  it('removes identity columns, calculates labeled-scale metrics, and never forwards free-text originals', async () => {
    const records = [['氏名', '部署', '設問', '自由記述', '満足度（1〜5）'], ...Array.from({ length: 10 }, (_, index) => [`架空社員${index}`, '営業部', '部門連携', index === 0 ? '田中さんの連携課題です。 example@example.test' : '情報共有の改善が必要です。', String(index % 5 + 1)])];
    const csvText = records.map((row) => row.map((value) => `"${value.replace(/"/gu, '""')}"`).join(',')).join('\n');
    const csv = await parseCompanyKnowledgeSource({ filename: 'survey.csv', mimeType: 'text/csv', buffer: Buffer.from(csvText) });
    expect(csv.content).not.toContain('架空社員');
    expect(csv.content).not.toContain('営業部');
    expect(csv.content).not.toContain('example@example.test');
    expect(csv.content).not.toContain('田中さん');
    expect(csv.content).not.toContain('情報共有の改善が必要です');
    expect(csv.content).toContain('数値集計（プログラム計算・確認できる尺度/分母の項目のみ）');
    expect(csv.surveyMetrics?.freeTextQuestions).toMatchObject([{ question: '部門連携', validAnswers: 10, withheld: false }]);
    expect(csv.surveyMetrics?.numericQuestions[0]).toMatchObject({ count: 10, scale: '1〜5', mean: 3, favorablePercentage: 40, unfavorablePercentage: 40 });

    const small = await parseCompanyKnowledgeSource({ filename: 'small.csv', mimeType: 'text/csv', buffer: Buffer.from('設問,自由回答欄,満足度（1〜5）\n連携,架空の自由回答です,4\n連携,別の架空の回答です,5') });
    expect(small.blockedReason).toBeUndefined(); // safe quantitative aggregates remain importable
    expect(small.content).not.toContain('架空の自由回答です');
    expect(small.surveyMetrics?.freeTextQuestions).toMatchObject([{ validAnswers: 2, withheld: true, themes: [] }]);
  });

  it('withholds individual free-text answers when 100 data rows contain only three valid comments', async () => {
    const rows = [['設問', '自由記述', '満足度（1〜5）'], ...Array.from({ length: 100 }, (_value, index) => ['部門間連携', index < 3 ? `架空コメント${index} 部門間連携の改善を希望` : '', String(index % 5 + 1)])];
    const csvText = rows.map((row) => row.map((value) => `"${value}"`).join(',')).join('\n');
    const parsed = await parseCompanyKnowledgeSource({ filename: 'survey.csv', mimeType: 'text/csv', buffer: Buffer.from(csvText) });
    expect(parsed.surveyMetrics?.dataRowCount).toBe(100);
    expect(parsed.surveyMetrics?.freeTextQuestions[0]).toMatchObject({ validAnswers: 3, withheld: true, themes: [] });
    expect(parsed.content).not.toContain('架空コメント');
    expect(parsed.content).not.toContain('部門間連携の改善を希望');
    expect(parsed.content).toContain('平均値'); // numeric survey data is retained separately
  });

  it('does not read unsupported formats or image-only PDFs as successful imports', async () => {
    await expect(parseCompanyKnowledgeSource({ filename: 'macro.xlsm', mimeType: 'application/vnd.ms-excel.sheet.macroEnabled.12', buffer: Buffer.from('x') })).rejects.toThrow('対応していない');
    mockParsePdf.mockResolvedValueOnce({ totalPages: 1, processedPages: 1, pages: [{ pageNumber: 1, text: '', isPriority: false }], warnings: [] });
    await expect(parseCompanyKnowledgeSource({ filename: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-fixture') })).rejects.toThrow('OCR未対応');
    const chunks = buildKnowledgeChunks([{ heading: '評価項目', text: `${'評価基準です。\n'.repeat(120)}`, sourceRef: 'p.3' }], 100);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.content.length <= 100 && chunk.sourceRef === 'p.3')).toBe(true);
  });
});
