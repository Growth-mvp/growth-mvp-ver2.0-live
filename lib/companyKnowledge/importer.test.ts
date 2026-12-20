import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { buildKnowledgeChunks, parseCompanyKnowledgeSource } from './importer';
import { buildSurveyAggregateChunk, withSurveyDirection } from './surveyAnalytics';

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

    const evaluationBook = XLSX.utils.book_new();
    const sales = XLSX.utils.aoa_to_sheet([
      ['評価項目', '営業職', '', '設計職', ''],
      ['職種', '成果', '業務遂行', '成果', '業務遂行'],
      ['営業', '50点', '30点', '対象外', '対象外'],
      ['設計', '対象外', '対象外', '60点', '25点'],
    ]);
    sales['!merges'] = [
      { s: { r: 0, c: 1 }, e: { r: 0, c: 2 } },
      { s: { r: 0, c: 3 }, e: { r: 0, c: 4 } },
    ];
    XLSX.utils.book_append_sheet(evaluationBook, sales, '職種別評価基準');
    XLSX.utils.book_append_sheet(evaluationBook, XLSX.utils.aoa_to_sheet([
      ['等級', '共通貢献'], ['G3', '20点'], ['G4', '25点'],
    ]), '等級別評価');
    const evaluation = await parseCompanyKnowledgeSource({
      filename: '職種等級別評価.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(XLSX.write(evaluationBook, { type: 'buffer', bookType: 'xlsx' }) as Uint8Array),
    });
    expect(evaluation.sourceRefs.map((ref) => ref.label)).toEqual(['sheet.1 職種別評価基準', 'sheet.2 等級別評価']);
    expect(evaluation.content).toContain('営業職 / 成果: 50点');
    expect(evaluation.content).toContain('設計職 / 業務遂行: 25点');
    expect(evaluation.content).toContain('共通貢献: 20点');
  });

  it('retains content after page 25 when the shared parser has successfully extracted it', async () => {
    mockParsePdf.mockResolvedValueOnce({
      totalPages: 31, processedPages: 31,
      pages: Array.from({ length: 31 }, (_value, index) => ({ pageNumber: index + 1, text: index === 25 ? '26ページ目の重要施策。' : `架空ページ${index + 1}`, isPriority: index === 25 })),
      warnings: [],
    });
    const pdf = await parseCompanyKnowledgeSource({ filename: '架空方針.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-fixture') });
    expect(pdf.content).toContain('26ページ目の重要施策');
    expect(pdf.sourceRefs).toHaveLength(31);
    expect(pdf.warnings).toHaveLength(0);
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
    expect(csv.surveyMetrics?.numericQuestions[0]).toMatchObject({ count: 10, scale: '1〜5', mean: 3, favorablePercentage: null, unfavorablePercentage: null, directionConfirmed: false });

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

  it('aggregates 30 fictional Journal-company comments by safe themes without forwarding raw comments', async () => {
    const comments = Array.from({ length: 36 }, (_value, index) => `宅配事業${index + 1}番の挑戦が評価されず、新しい収益の柱を育てにくいと感じる`);
    const rows = [['設問', '自由記述回答', '評価満足度（1〜5）'], ...comments.map((comment, index) => ['宅配事業への挑戦は評価されるか', comment, String(index % 5 + 1)])];
    const csv = rows.map((row) => row.map((value) => `"${value}"`).join(',')).join('\n');
    const parsed = await parseCompanyKnowledgeSource({ filename: 'journal-survey.csv', mimeType: 'text/csv', buffer: Buffer.from(csv), sourceKind: 'survey_summary' });
    expect(parsed.blockedReason).toBeUndefined();
    expect(parsed.surveyMetrics?.freeTextQuestions[0]).toMatchObject({ validAnswers: 36, withheld: false, themes: expect.arrayContaining([expect.objectContaining({ theme: '人事評価制度への不満', count: 36, percentage: 100 })]) });
    expect(parsed.content).not.toContain(comments[0]);
    expect(parsed.content).not.toContain('宅配事業1番');
  });

  it('requires administrator confirmation and handles reverse-coded numeric scales', () => {
    const metric = { question: '仕事の負担が大きい（1〜5）', count: 10, mean: 3.5, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 1, '2': 1, '3': 2, '4': 3, '5': 3 }, suggestedDirection: 'higher_negative' as const };
    expect(withSurveyDirection(metric, 'higher_negative', false)).toMatchObject({ favorablePercentage: null, unfavorablePercentage: null });
    expect(withSurveyDirection(metric, 'higher_negative', true)).toMatchObject({ favorablePercentage: 20, unfavorablePercentage: 60, directionConfirmed: true });
    expect(withSurveyDirection(metric, 'unknown', true).favorablePercentage).toBeNull();
  });

  it('builds semantically grouped RAG chunks with metadata, denominators, and no raw answers', () => {
    const chunks = buildSurveyAggregateChunk({ surveyName: '株式会社ジャーナル 社員アンケート', periodFrom: '2026-01-01', periodUntil: '2026-01-31', sourceLabel: '架空資料 p.4',
      surveyQuestions: ['宅配事業への挑戦は評価されるか'], targetPopulation: '全社員', populationCount: 60, responseCount: 36, usageScope: '経営改善',
      metrics: { dataRowCount: 36, freeTextQuestions: [{ question: '宅配事業への挑戦は評価されるか', validAnswers: 36, withheld: false, themes: [{ theme: '人事評価制度への不満', count: 36, percentage: 100 }], unclassifiedCount: 0 }], numericQuestions: [] },
      generalizedTopics: '新規事業への挑戦と既存事業の評価の関係を確認する。' });
    expect(chunks).toHaveLength(3);
    expect(chunks.map((chunk) => chunk.sourceRef)).toEqual(['survey:overview', 'survey:free:0', 'survey:admin-topics']);
    for (const chunk of chunks) {
      expect(Array.from(chunk.content).length).toBeLessThanOrEqual(4000);
      expect(chunk.content).toContain('株式会社ジャーナル 社員アンケート');
      expect(chunk.content).toContain('2026-01-01〜2026-01-31');
      expect(chunk.content).toContain('全社員');
      expect(chunk.content).toContain('出所: 架空資料 p.4');
    }
    const freeText = chunks.find((chunk) => chunk.sourceRef === 'survey:free:0')!;
    const overview = chunks.find((chunk) => chunk.sourceRef === 'survey:overview')!;
    expect(freeText.content).toContain('36/36件');
    expect(freeText.content).toContain('分母=36件');
    expect(freeText.content).toContain('有効回答数: 36');
    expect(freeText.content).toContain('プログラム計算済み集計（事実）');
    expect(overview.content).toContain('AI解釈は事実集計ではなく未確認仮説');
    expect(freeText.content).not.toContain('回答原文');
  });

  it('keeps 40 question-level aggregates intact across chunks and clearly rejects overlong or over-limit payloads', () => {
    const metrics = {
      dataRowCount: 200,
      numericQuestions: Array.from({ length: 20 }, (_, index) => ({ question: `数値設問${index + 1}`, count: 200, mean: 3, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 20, '2': 30, '3': 50, '4': 50, '5': 50 }, suggestedDirection: 'unknown' as const, direction: 'unknown' as const, directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null })),
      freeTextQuestions: Array.from({ length: 20 }, (_, index) => ({ question: `自由記述設問${index + 21}`, validAnswers: 200, withheld: false, themes: [{ theme: '業務改善', count: 30, percentage: 15 }], unclassifiedCount: 10 })),
    };
    const questions = [...metrics.numericQuestions, ...metrics.freeTextQuestions].map((metric) => metric.question);
    const chunks = buildSurveyAggregateChunk({ surveyName: '架空調査', periodFrom: '2026-01-01', periodUntil: '2026-01-31', sourceLabel: '架空資料', surveyQuestions: questions, targetPopulation: '全社員', populationCount: 250, responseCount: 200, usageScope: '検証', metrics });
    expect(chunks).toHaveLength(41);
    expect(chunks.every((chunk) => Array.from(chunk.content).length <= 4000)).toBe(true);
    expect(new Set(chunks.map((chunk) => chunk.sourceRef)).size).toBe(41);
    expect(chunks.find((chunk) => chunk.sourceRef === 'survey:numeric:19')?.content).toContain('数値設問20');
    expect(chunks.find((chunk) => chunk.sourceRef === 'survey:free:19')?.content).toContain('自由記述設問40');
    expect(() => buildSurveyAggregateChunk({ surveyName: '架空調査', periodFrom: '2026-01-01', periodUntil: null, surveyQuestions: [], targetPopulation: '全社員', populationCount: 250, responseCount: 200, usageScope: '検証', generalizedTopics: '課題'.repeat(5000) })).toThrow('4,000文字');
    const tooManyMetrics = { ...metrics, numericQuestions: Array.from({ length: 101 }, (_, index) => ({ ...metrics.numericQuestions[0], question: `設問${index}` })) } as unknown as typeof metrics;
    expect(() => buildSurveyAggregateChunk({ surveyName: '架空調査', periodFrom: null, periodUntil: null, surveyQuestions: [], targetPopulation: null, populationCount: null, responseCount: null, usageScope: null, metrics: tooManyMetrics })).toThrow('上限100件');
  });

  it('holds likely raw survey answers in PDF, Word, PowerPoint, TXT and pasted text before model analysis', async () => {
    const raw = '社員アンケート回答一覧\n回答1: 宅配事業に挑戦したが評価されず、納得できないと感じました。\n回答2: 新規事業に時間を使うと既存業務の評価が下がります。';
    mockParsePdf.mockResolvedValueOnce({ totalPages: 1, processedPages: 1, pages: [{ pageNumber: 1, text: raw, isPriority: false }], warnings: [] });
    const pdf = await parseCompanyKnowledgeSource({ filename: 'survey.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-fixture'), sourceKind: 'survey_summary' });
    expect(pdf.blockedReason).toBeTruthy();
    const docx = new JSZip(); docx.file('word/document.xml', `<w:document><w:p><w:r><w:t>${raw}</w:t></w:r></w:p></w:document>`);
    const word = await parseCompanyKnowledgeSource({ filename: 'survey.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: await docx.generateAsync({ type: 'nodebuffer' }), sourceKind: 'survey_summary' });
    expect(word.blockedReason).toBeTruthy();
    const pptx = new JSZip(); pptx.file('ppt/slides/slide1.xml', `<p:sld><a:p><a:r><a:t>${raw}</a:t></a:r></a:p></p:sld>`);
    const slides = await parseCompanyKnowledgeSource({ filename: 'survey.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: await pptx.generateAsync({ type: 'nodebuffer' }), sourceKind: 'survey_summary' });
    expect(slides.blockedReason).toBeTruthy();
    const txt = await parseCompanyKnowledgeSource({ filename: 'survey.txt', mimeType: 'text/plain', buffer: Buffer.from(raw), sourceKind: 'survey_summary' });
    expect(txt.blockedReason).toBeTruthy();
    const pasted = await parseCompanyKnowledgeSource({ filename: 'pasted.txt', mimeType: 'text/plain', buffer: Buffer.from(raw), sourceKind: 'survey_summary' });
    expect(pasted.blockedReason).toBeTruthy();
  });

  it('holds long narrative columns in an unclassified CSV or XLSX even when no survey header is present', async () => {
    const rows = [['item', 'note'], ...Array.from({ length: 12 }, (_value, index) => [`id-${index}`, `This is a personal response with enough narrative content to require a manual safety review ${index}`])];
    const csv = rows.map((row) => row.join(',')).join('\n');
    expect((await parseCompanyKnowledgeSource({ filename: 'unknown.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })).blockedReason).toBeTruthy();
    const workbook = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Data');
    const xlsx = await parseCompanyKnowledgeSource({ filename: 'unknown.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Uint8Array) });
    expect(xlsx.blockedReason).toBeTruthy();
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
