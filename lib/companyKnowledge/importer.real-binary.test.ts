import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { parseCompanyKnowledgeSource } from './importer';

const realPdfEnabled = process.env.COMPANY_KNOWLEDGE_REAL_PDF_TEST === '1';
const describeRealPdf = realPdfEnabled ? describe : describe.skip;
describeRealPdf('company knowledge real binary fixtures', () => {
  it('extracts Japanese policy text from the embedded-font PDF and parses DOCX, XLSX, and CSV bytes', async () => {
    const pdfBuffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'japanese-policy.pdf'));
    expect(pdfBuffer.subarray(0, 5).toString()).toBe('%PDF-');
    const pdf = await parseCompanyKnowledgeSource({ filename: '経営方針.pdf', mimeType: 'application/pdf', buffer: pdfBuffer });
    expect(pdf.content).toContain('中期経営計画');
    expect(pdf.content).toContain('売上目標');

    const docx = new JSZip();
    docx.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
    docx.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>人事評価基準: 顧客課題の把握と連携を評価する</w:t></w:r></w:p></w:body></w:document>');
    const docxBytes = await docx.generateAsync({ type: 'nodebuffer' });
    const word = await parseCompanyKnowledgeSource({ filename: '人事評価基準.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: docxBytes });
    expect(word.content).toContain('顧客課題の把握');

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['設問', '満足度（1〜5）', '自由記述'], ...Array.from({ length: 12 }, (_v, i) => ['部門連携', String(1 + i % 5), '情報共有の改善が必要'] )]), '社員アンケート集計');
    const xlsxBytes = Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Uint8Array);
    const sheet = await parseCompanyKnowledgeSource({ filename: '社員アンケート.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsxBytes, sourceKind: 'survey_summary' });
    expect(sheet.content).toContain('平均値');
    expect(sheet.content).toContain('設問');
    expect(sheet.content).not.toContain('情報共有の改善が必要');
    expect(sheet.surveyMetrics?.numericQuestions).toHaveLength(1);

    const csvBytes = Buffer.from('設問,満足度（1〜5）,自由記述\n連携,4,情報共有の改善が必要\n連携,5,連携を強化する\n', 'utf8');
    const csv = await parseCompanyKnowledgeSource({ filename: '社員アンケート.csv', mimeType: 'text/csv', buffer: csvBytes, sourceKind: 'survey_summary' });
    expect(csv.content).toContain('平均値');
    expect(csv.content).not.toContain('情報共有の改善が必要');
  }, 30_000);
});
