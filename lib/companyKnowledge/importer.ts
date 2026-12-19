import 'server-only';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import Papa from 'papaparse';
import { parsePdf } from '@/utils/stage1/importers/pdfImporter';

export type ImportSourceRef = { label: string; text: string };
export type ParsedCompanyKnowledgeSource = {
  content: string;
  sourceRefs: ImportSourceRef[];
  warnings: string[];
  detectedRows?: number;
  blockedReason?: string;
};

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 24 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2500;
const MAX_TEXT_CHARS = 100_000;
const MAX_ROWS = 2000;
const MAX_CELLS = 50_000;
const PERSONAL_HEADERS = /氏名|名前|社員番号|従業員番号|社員id|user.?id|email|メール|電話|携帯|所属部署|所属|部署|部門|役職|回答者|記入者|評価対象者|評価結果|個人評価|評価コメント|個人コメント|査定結果|給与|賞与|年収|月給|住所|生年月日/iu;
const PERSONAL_CONTENT = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?81[-( ]?)?0\d{1,4}[-) ]?\d{1,4}[- ]?\d{3,4}|\b\d{8,12}\b)/iu;
const HIGH_RISK_CONTENT = /個人別査定|個人の査定|社員別評価|個人別給与|個人別賞与|人事考課の個人コメント|病歴|診断名|家庭事情/iu;

function plainXml(xml: string): string {
  return xml
    .replace(/<w:tab\b[^>]*\/?\s*>|<a:tab\b[^>]*\/?\s*>/gu, '\t')
    .replace(/<w:br\b[^>]*\/?\s*>|<a:br\b[^>]*\/?\s*>|<\/w:p>|<\/a:p>|<\/a:tr>|<\/a:tbl>/gu, '\n')
    .replace(/<[^>]+>/gu, '')
    .replace(/&amp;/gu, '&').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"').replace(/&apos;/gu, "'")
    .replace(/&#(\d+);/gu, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/giu, (_all, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/[ \t]+\n/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim();
}

function scrub(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, '[連絡先を除外]')
    .replace(/(?:\+?81[-( ]?)?0\d{1,4}[-) ]?\d{1,4}[- ]?\d{3,4}/gu, '[電話番号を除外]')
    .replace(/\b\d{8,12}\b/gu, '[識別番号を除外]')
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,6}(?:さん|氏|様)/gu, '[個人名を除外]')
    .replace(/<|>/gu, (char) => char === '<' ? '＜' : '＞');
}

async function loadZip(buffer: Buffer): Promise<JSZip> {
  if (buffer.length > MAX_FILE_BYTES || buffer.subarray(0, 4).toString('hex') !== '504b0304') throw new Error('ZIP形式のファイル実体を確認できません。');
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: true, createFolders: false });
  const entries = Object.values(zip.files).filter((file) => !file.dir);
  if (entries.length > MAX_ZIP_ENTRIES) throw new Error('ファイル内の項目数が上限を超えています。');
  const expanded = entries.reduce((sum, file) => sum + (Number((file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize) || 0), 0);
  if (expanded > MAX_UNCOMPRESSED_BYTES) throw new Error('展開後サイズが上限を超えています。');
  if (entries.some((file) => file.name.startsWith('/') || file.name.split('/').includes('..'))) throw new Error('不正なファイルパスを含む資料は読み込めません。');
  return zip;
}

function tabularText(rows: unknown[][], ref: string): { text: string; rowCount: number; warnings: string[]; numeric: Array<{ column: string; count: number; mean: number; distribution: Record<string, number> }> } {
  if (!rows.length) throw new Error('表の内容を読み取れませんでした。');
  if (rows.length > MAX_ROWS || rows.reduce((sum, row) => sum + row.length, 0) > MAX_CELLS) throw new Error('行数またはセル数が上限を超えています。');
  const headers = rows[0].map((value, index) => String(value ?? '').trim() || `項目${index + 1}`);
  const kept = headers.map((_header, index) => index).filter((index) => !PERSONAL_HEADERS.test(headers[index]));
  const freeTextColumns = headers.map((header, index) => ({ header, index })).filter(({ header }) => /自由記述|コメント|意見|回答|感想|理由|課題|改善/iu.test(header) && !PERSONAL_HEADERS.test(header));
  const hasFreeText = freeTextColumns.length > 0;
  const hasSurveyData = headers.some((header) => /アンケート|設問|質問|Q\s*\d|満足|意識|エンゲージメント|自由記述/iu.test(header));
  const dataRows = rows.slice(1).filter((row) => row.some((value) => String(value ?? '').trim()));
  const warnings: string[] = [];
  if (kept.length < headers.length) warnings.push('氏名・所属・個人評価など識別性の高い列をAI送信前に除外しました。');
  if (hasSurveyData && dataRows.length < 10) warnings.push('調査回答が10件未満のため、少数集団からの推測リスクがありAI解析を保留しました。');

  const lines = hasSurveyData
    ? [headers.filter((_header, index) => kept.includes(index) && !freeTextColumns.some((column) => column.index === index)).join(' | '),
      ...(hasFreeText ? dataRows.map((row) => freeTextColumns.map(({ index }) => scrub(String(row[index] ?? '').replace(/\s+/gu, ' ').trim())).filter(Boolean).join(' | ')).filter(Boolean) : [])]
    : rows.map((row) => kept.map((index) => scrub(String(row[index] ?? '').replace(/\s+/gu, ' ').trim())).filter(Boolean).join(' | ')).filter(Boolean);
  const numeric = kept.map((index) => {
    const values = dataRows.map((row) => String(row[index] ?? '').trim()).filter(Boolean).map((value) => Number(value.replace(/,/gu, ''))).filter(Number.isFinite);
    if (values.length < 2 || values.length / Math.max(dataRows.length, 1) < 0.7) return null;
    const distribution: Record<string, number> = {};
    for (const value of values) distribution[String(value)] = (distribution[String(value)] ?? 0) + 1;
    return { column: headers[index], count: values.length, mean: Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)), distribution };
  }).filter((value): value is NonNullable<typeof value> => Boolean(value));

  const displayedNumeric = numeric.map((value) => ({ 項目: value.column, 件数: value.count, 平均値: value.mean, 分布: value.distribution }));
  const content = `${ref}\n回答行数（空行除く・回答者数とは別概念）: ${dataRows.length}\n数値集計（プログラム計算）: ${JSON.stringify(displayedNumeric)}\n${lines.join('\n')}`;
  return { text: content.slice(0, MAX_TEXT_CHARS), rowCount: dataRows.length, warnings, numeric };
}

export async function parseCompanyKnowledgeSource(input: { filename: string; mimeType: string; buffer: Buffer }): Promise<ParsedCompanyKnowledgeSource> {
  const { filename, buffer } = input;
  if (buffer.length === 0 || buffer.length > MAX_FILE_BYTES) throw new Error('ファイルは1件あたり4 MiB以下にしてください。');
  const extension = filename.toLowerCase().split('.').pop() ?? '';
  const allowedMime: Record<string, string[]> = {
    pdf: ['application/pdf'], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    csv: ['text/csv', 'application/csv', 'text/plain'], txt: ['text/plain'],
  };
  if (!allowedMime[extension]) throw new Error('対応していないファイル形式です。');
  if (input.mimeType && input.mimeType !== 'application/octet-stream' && !allowedMime[extension].includes(input.mimeType)) {
    throw new Error('ファイル名とMIMEタイプが一致しません。');
  }
  let content = '';
  const sourceRefs: ImportSourceRef[] = [];
  const warnings: string[] = [];
  let detectedRows: number | undefined;

  if (extension === 'pdf') {
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('PDFのファイル実体を確認できません。');
    const pdf = await parsePdf(buffer);
    if (!pdf.pages.length || pdf.pages.every((page) => !page.text.trim())) throw new Error('テキストを抽出できませんでした。画像のみのPDFはOCR未対応のため、テキスト付き資料またはOCR済みPDFをご用意ください。');
    if (pdf.totalPages > pdf.processedPages) warnings.push(`PDFは${pdf.processedPages}ページまで解析しました（全${pdf.totalPages}ページ）。未解析ページを確認してください。`);
    for (const page of pdf.pages) if (page.text.trim()) sourceRefs.push({ label: `p.${page.pageNumber}`, text: scrub(page.text) });
  } else if (['docx', 'pptx', 'xlsx'].includes(extension)) {
    const zip = await loadZip(buffer);
    if (extension === 'docx') {
      const xml = await zip.file('word/document.xml')?.async('string');
      if (!xml) throw new Error('Word本文を読み取れませんでした。');
      sourceRefs.push({ label: 'Word本文', text: scrub(plainXml(xml)) });
    } else if (extension === 'pptx') {
      const slides = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name)).sort((a, b) => Number(a.match(/slide(\d+)/)?.[1]) - Number(b.match(/slide(\d+)/)?.[1]));
      if (!slides.length) throw new Error('PowerPointのスライドを読み取れませんでした。');
      for (const [index, path] of slides.slice(0, 100).entries()) {
        const xml = await zip.file(path)?.async('string');
        if (xml) sourceRefs.push({ label: `slide.${index + 1}`, text: scrub(plainXml(xml)) });
      }
      if (slides.length > 100) warnings.push('PowerPointは先頭100スライドまで解析しました。');
    } else {
      const workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, bookVBA: false, sheetRows: MAX_ROWS + 1 });
      if (workbook.SheetNames.length > 30) throw new Error('シート数が上限を超えています。');
      for (const [sheetIndex, name] of workbook.SheetNames.entries()) {
        const sheet = workbook.Sheets[name];
        if (sheet['!ref']) {
          const range = XLSX.utils.decode_range(sheet['!ref']);
          if (range.e.r + 1 > MAX_ROWS || (range.e.r + 1) * (range.e.c + 1) > MAX_CELLS) throw new Error('行数またはセル数が上限を超えています。');
        }
        const sheetLabel = `シート${sheetIndex + 1}`;
        const parsed = tabularText(XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' }), sheetLabel);
        sourceRefs.push({ label: `sheet.${sheetIndex + 1}`, text: parsed.text });
        detectedRows = (detectedRows ?? 0) + parsed.rowCount;
        warnings.push(...parsed.warnings);
      }
    }
  } else if (extension === 'csv') {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    const parsed = Papa.parse<string[]>(decoded, { skipEmptyLines: 'greedy' });
    if (parsed.errors.some((error) => error.code !== 'UndetectableDelimiter')) throw new Error('CSVの形式を解析できませんでした。');
    const table = tabularText(parsed.data, 'CSV');
    sourceRefs.push({ label: 'CSV', text: table.text });
    detectedRows = table.rowCount;
    warnings.push(...table.warnings);
  } else if (extension === 'txt') {
    if (/\0/u.test(buffer.toString('utf8'))) throw new Error('テキストファイルの実体を確認できません。');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (!text.trim()) throw new Error('テキストが空です。');
    sourceRefs.push({ label: 'テキスト資料', text: scrub(text.slice(0, MAX_TEXT_CHARS)) });
    if (text.length > MAX_TEXT_CHARS) warnings.push('テキスト資料は先頭100,000文字まで解析しました。');
  } else {
    throw new Error('PDF・DOCX・XLSX・CSV・TXTのみ読み込めます。マクロ付き・旧形式・画像専用の資料には対応していません。');
  }

  content = sourceRefs.map((ref) => `【${ref.label}】\n${ref.text}`).join('\n\n');
  if (content.length > MAX_TEXT_CHARS) warnings.push('解析用テキストは先頭100,000文字までです。未解析部分がないか管理者が確認してください。');
  content = content.slice(0, MAX_TEXT_CHARS);
  if (!content.trim()) throw new Error('読み取り可能な本文がありません。');
  let blockedReason: string | undefined;
  if (HIGH_RISK_CONTENT.test(content)) {
    warnings.push('個人査定・給与・機微情報に関する記載が検出されたため、AI解析を保留しました。');
    blockedReason = '個人査定・給与・機微情報を含む可能性があるため、該当箇所を除去してから再度取り込んでください。';
  }
  if (warnings.some((warning) => warning.includes('少数集団'))) blockedReason = '自由記述の回答件数が10件未満です。集団を特定しにくい集計資料に置き換えてください。';
  if (PERSONAL_CONTENT.test(content)) warnings.push('識別情報らしい記載を除去しました。管理者が再確認してください。');
  return { content, sourceRefs, warnings: [...new Set(warnings)], detectedRows, blockedReason };
}

export function buildKnowledgeChunks(sections: Array<{ heading: string; text: string; sourceRef: string }>, maxChars = 1200) {
  const chunks: Array<{ heading: string; content: string; sourceRef: string }> = [];
  for (const section of sections) {
    const paragraphs = section.text.split(/\n{1,}/u).map((line) => line.trim()).filter(Boolean);
    let current = '';
    for (const paragraph of paragraphs) {
      if (current && current.length + paragraph.length + 1 > maxChars) {
        chunks.push({ heading: section.heading, content: current, sourceRef: section.sourceRef });
        current = '';
      }
      if (paragraph.length > maxChars) {
        if (current) chunks.push({ heading: section.heading, content: current, sourceRef: section.sourceRef });
        for (let offset = 0; offset < paragraph.length; offset += maxChars) chunks.push({ heading: section.heading, content: paragraph.slice(offset, offset + maxChars), sourceRef: section.sourceRef });
        current = '';
      } else current = current ? `${current}\n${paragraph}` : paragraph;
    }
    if (current) chunks.push({ heading: section.heading, content: current, sourceRef: section.sourceRef });
  }
  return chunks;
}
