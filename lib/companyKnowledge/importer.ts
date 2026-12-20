import 'server-only';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import Papa from 'papaparse';
import { parsePdf } from '@/utils/stage1/importers/pdfImporter';
import { suggestSurveyDirection, withSurveyDirection, type SurveyNumericQuestion } from './surveyAnalytics';

export type ImportSourceRef = { label: string; text: string };
export type ParsedCompanyKnowledgeSource = {
  content: string;
  sourceRefs: ImportSourceRef[];
  warnings: string[];
  coverageStatus: 'complete' | 'partial';
  coverageWarnings: string[];
  detectedRows?: number;
  surveyMetrics?: {
    dataRowCount: number;
    freeTextQuestions: Array<{ question: string; validAnswers: number; withheld: boolean; themes: Array<{ theme: string; count: number; percentage: number }>; unclassifiedCount: number }>;
    numericQuestions: SurveyNumericQuestion[];
  };
  blockedReason?: string;
};

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 24 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2500;
const MAX_TEXT_CHARS = 100_000;
const MAX_ROWS = 5000;
const MAX_CELLS = 100_000;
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

function expandMergedCells(rows: unknown[][], merges: XLSX.Range[] = []): unknown[][] {
  const copy = rows.map((row) => [...row]);
  for (const merge of merges) {
    const anchor = copy[merge.s.r]?.[merge.s.c];
    if (anchor == null || String(anchor).trim() === '') continue;
    for (let row = merge.s.r; row <= merge.e.r; row += 1) {
      copy[row] ??= [];
      for (let column = merge.s.c; column <= merge.e.c; column += 1) {
        if (copy[row][column] == null || String(copy[row][column]).trim() === '') copy[row][column] = anchor;
      }
    }
  }
  return copy;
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

const FREE_TEXT_HEADER = /自由\s*(?:記述|回答|入力|欄)|コメント|ご意見|意見|感想|理由|課題|改善|要望|提案|どのような|どう思う|何かありますか|回答内容|回答|記入内容|feedback|free.?text|open.?ended|response|answer|remark/iu;
const SURVEY_HEADER = /アンケート|設問|質問|Q\s*\d|満足|意識|エンゲージメント|調査|回答|score|survey|question|rating/iu;
const SMALL_GROUP_SIGNAL = /(?:特定の部署|特定のチーム|少人数|一人だけ|ひとりだけ|唯一の|わずか\s*\d+\s*人|\d+人だけ|[0-9０-９]{1,2}月[0-9０-９]{1,2}日|プロジェクト名|案件名)/u;
const RAW_SURVEY_CONTEXT = /アンケート|意識調査|社員調査|自由記述|回答一覧|回答者|survey|poll/iu;
const RAW_SURVEY_MARKER = /(?:回答|自由記述|コメント|社員の声|記入例|回答例)\s*[0-9０-９A-Za-z一二三四五六七八九十]*\s*[：:]\s*\S.{8,}|(?:回答|意見|コメント)\s*[（(][^）)]{1,20}[）)]\s*[：:]\s*\S.{8,}|[「“"]([^」”"]{20,})[」”"]/u;
const AGGREGATE_REPORT_MARKER = /集計|回答率|有効回答数|平均値|割合|構成比|分布|件数|スコア/u;
const THEME_RULES: Array<[string, RegExp]> = [
  ['経営と現場の認識のズレ', /経営|現場|方針|戦略|実態|認識|優先順位|方向性/u],
  ['部門間連携の問題', /部門|部署|連携|共有|引き継ぎ|協力|連絡|営業|製造|生産/u],
  ['人事評価制度への不満', /評価|査定|昇進|昇格|公平|公正|目標設定|評価基準/u],
  ['改善提案', /改善|提案|見直し|仕組み|手順|会議|研修|制度を/u],
];

function tabularText(rows: unknown[][], ref: string, forceSurvey = false, headerDepth = 1): { text: string; rowCount: number; warnings: string[]; numeric: Array<{ column: string; count: number; mean: number; distribution: Record<string, number> }>; surveyMetrics: ParsedCompanyKnowledgeSource['surveyMetrics']; blockedReason?: string } {
  if (!rows.length) throw new Error('表の内容を読み取れませんでした。');
  if (rows.length > MAX_ROWS || rows.reduce((sum, row) => sum + row.length, 0) > MAX_CELLS) throw new Error('行数またはセル数が上限を超えています。');
  const width = Math.max(...rows.slice(0, Math.max(1, headerDepth)).map((row) => row.length));
  const headers = Array.from({ length: width }, (_value, index) => {
    const labels = rows.slice(0, Math.max(1, headerDepth)).map((row) => String(row[index] ?? '').trim()).filter(Boolean);
    return [...new Set(labels)].join(' / ') || `項目${index + 1}`;
  });
  const kept = headers.map((_header, index) => index).filter((index) => !PERSONAL_HEADERS.test(headers[index]));
  const freeTextColumns = headers.map((header, index) => ({ header, index })).filter(({ header }) => FREE_TEXT_HEADER.test(header) && !PERSONAL_HEADERS.test(header));
  const hasFreeText = freeTextColumns.length > 0;
  const dataRows = rows.slice(Math.max(1, headerDepth)).filter((row) => row.some((value) => String(value ?? '').trim()));
  const unknownNarrative = dataRows.some((row) => row.some((value, index) => {
    if (freeTextColumns.some((column) => column.index === index) || PERSONAL_HEADERS.test(headers[index])) return false;
    const text = String(value ?? '').trim();
    return text.length >= 36 && Number.isNaN(Number(text.replace(/,/gu, '')));
  }));
  const hasSurveyData = forceSurvey || hasFreeText || headers.some((header) => SURVEY_HEADER.test(header));
  const needsManualReview = unknownNarrative && (!hasFreeText || !hasSurveyData);
  const warnings: string[] = [];
  if (kept.length < headers.length) warnings.push('氏名・所属・個人評価など識別性の高い列をAI送信前に除外しました。');
  const questionColumn = headers.findIndex((header) => /^(?:設問|質問|question)$/iu.test(header.trim()));
  const freeTextQuestions: NonNullable<ParsedCompanyKnowledgeSource['surveyMetrics']>['freeTextQuestions'] = [];
  for (const { header, index } of freeTextColumns) {
    const groups = new Map<string, string[]>();
    for (const row of dataRows) {
      const answer = scrub(String(row[index] ?? '').replace(/\s+/gu, ' ').trim());
      const question = questionColumn >= 0 && questionColumn !== index
        ? scrub(String(row[questionColumn] ?? '').trim()).slice(0, 120) || header
        : scrub(header).slice(0, 120);
      const answersForQuestion = groups.get(question) ?? [];
      if (answer) answersForQuestion.push(answer);
      groups.set(question, answersForQuestion);
    }
    for (const [question, answers] of groups) {
      const validAnswers = answers.length;
      const smallGroupRisk = answers.some((answer) => SMALL_GROUP_SIGNAL.test(answer));
      const withheld = validAnswers < 10 || smallGroupRisk;
      if (validAnswers < 10) warnings.push(`自由記述「${question}」は有効回答${validAnswers}件のため、原文を外部AIへ送信せず、テーマ集計も保留しました。`);
      if (smallGroupRisk) warnings.push(`自由記述「${question}」に少人数集団を推測させる表現の兆候があるため、テーマ集計を保留しました。`);
      const themes = withheld ? [] : THEME_RULES.flatMap(([theme, rule]) => {
        const count = answers.filter((answer) => rule.test(answer)).length;
        return count > 0 ? [{ theme, count, percentage: Number((count / validAnswers * 100).toFixed(1)) }] : [];
      });
      const classifiedRows = withheld ? 0 : answers.filter((answer) => THEME_RULES.some(([, rule]) => rule.test(answer))).length;
      freeTextQuestions.push({ question, validAnswers, withheld, themes, unclassifiedCount: validAnswers - classifiedRows });
    }
  }
  if (hasSurveyData && dataRows.length < 10) warnings.push('調査データ行が10件未満です。自由記述は設問ごとの有効回答数で別途判定します。');

  const numericQuestions: NonNullable<ParsedCompanyKnowledgeSource['surveyMetrics']>['numericQuestions'] = [];
  const lines = hasSurveyData
    ? [headers.map((header, index) => kept.includes(index) && !freeTextColumns.some((column) => column.index === index) ? scrub(header) : '').filter(Boolean).join(' | ')]
    : dataRows.map((row) => kept.map((index) => {
      const value = scrub(String(row[index] ?? '').replace(/\s+/gu, ' ').trim());
      return value ? `${headers[index]}: ${value}` : '';
    }).filter(Boolean).join(' | ')).filter(Boolean);
  const numeric = kept.map((index) => {
    const values = dataRows.map((row) => String(row[index] ?? '').trim()).filter(Boolean).map((value) => Number(value.replace(/,/gu, ''))).filter(Number.isFinite);
    if (values.length < 2 || values.length / Math.max(dataRows.length, 1) < 0.7) return null;
    const scaleMatch = headers[index].match(/(?:^|[（(\s])\s*(\d+)\s*(?:〜|～|~|-)\s*(\d+)\s*(?:段階)?/u);
    const minScale = scaleMatch ? Number(scaleMatch[1]) : null;
    const maxScale = scaleMatch ? Number(scaleMatch[2]) : null;
    const isQuestion = /満足|評価|尺度|スコア|設問|質問|^Q\s*\d/iu.test(headers[index]);
    if (hasSurveyData && isQuestion && (!minScale || !maxScale || values.some((value) => value < minScale || value > maxScale))) {
      warnings.push(`数値項目「${scrub(headers[index])}」は評価尺度が資料から確認できないため、平均・肯定率・否定率を算出しませんでした。`);
      return null;
    }
    const distribution: Record<string, number> = {};
    for (const value of values) distribution[String(value)] = (distribution[String(value)] ?? 0) + 1;
    const mean = Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));
    if (hasSurveyData && isQuestion && minScale != null && maxScale != null) {
      const question = scrub(headers[index]);
      const suggestedDirection = suggestSurveyDirection(question);
      numericQuestions.push(withSurveyDirection({
        question, count: values.length, mean, scale: `${minScale}〜${maxScale}`, scaleMin: minScale, scaleMax: maxScale,
        distribution: { ...distribution }, suggestedDirection,
      }, suggestedDirection, false));
    }
    return { column: headers[index], count: values.length, mean, distribution };
  }).filter((value): value is NonNullable<typeof value> => Boolean(value));

  const displayedNumeric = numeric.map((value) => ({ 項目: value.column, 件数: value.count, 平均値: value.mean, 分布: value.distribution }));
  const freeTextCounts = freeTextQuestions.map(({ question, validAnswers, withheld, themes, unclassifiedCount }) => ({ question, validAnswers, withheld, themes, unclassifiedCount }));
  const content = `${ref}\nデータ行数（回答人数とは別概念）: ${dataRows.length}\n数値集計（プログラム計算・確認できる尺度/分母の項目のみ）: ${JSON.stringify(displayedNumeric)}\n自由記述の安全な集計（原文は外部AIへ送信しない。10件未満・少人数リスクの設問は保留）: ${JSON.stringify(freeTextCounts)}\n${lines.join('\n')}`;
  return {
    text: content.slice(0, MAX_TEXT_CHARS), rowCount: dataRows.length, warnings, numeric,
    surveyMetrics: hasSurveyData ? { dataRowCount: dataRows.length, freeTextQuestions, numericQuestions } : undefined,
    blockedReason: needsManualReview ? '自由記述または個人別回答の可能性がある長文列を検出しました。管理者が集計済み・非識別の内容に置き換えてから取り込んでください。' : undefined,
  };
}

export async function parseCompanyKnowledgeSource(input: { filename: string; mimeType: string; buffer: Buffer; sourceKind?: string }): Promise<ParsedCompanyKnowledgeSource> {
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
  const coverageWarnings: string[] = [];
  let detectedRows: number | undefined;
  let blockedReason: string | undefined;
  const declaredSurvey = input.sourceKind === 'survey_summary' || input.sourceKind === 'organization_assessment_summary';
  const surveyMetrics: Array<NonNullable<ParsedCompanyKnowledgeSource['surveyMetrics']>> = [];

  if (extension === 'pdf') {
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('PDFのファイル実体を確認できません。');
    const pdf = await parsePdf(buffer, { maxPages: 40 });
    if (!pdf.pages.length || pdf.pages.every((page) => !page.text.trim())) throw new Error('テキストを抽出できませんでした。画像のみのPDFはOCR未対応のため、テキスト付き資料またはOCR済みPDFをご用意ください。');
    if (pdf.totalPages > pdf.processedPages) {
      const warning = `PDFは${pdf.processedPages}ページまで解析しました（全${pdf.totalPages}ページ）。未解析ページを確認してください。`;
      warnings.push(warning); coverageWarnings.push(warning);
    }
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
      if (slides.length > 100) { const warning = 'PowerPointは先頭100スライドまで解析しました。'; warnings.push(warning); coverageWarnings.push(warning); }
    } else {
      const workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, bookVBA: false, sheetRows: MAX_ROWS + 1 });
      if (workbook.SheetNames.length > 30) throw new Error('シート数が上限を超えています。');
      for (const [sheetIndex, name] of workbook.SheetNames.entries()) {
        const sheet = workbook.Sheets[name];
        if (sheet['!ref']) {
          const range = XLSX.utils.decode_range(sheet['!ref']);
          if (range.e.r + 1 > MAX_ROWS || (range.e.r + 1) * (range.e.c + 1) > MAX_CELLS) throw new Error('行数またはセル数が上限を超えています。');
        }
        const sheetLabel = scrub(name.replace(/[\\/]/gu, ' ').replace(/\p{Cc}/gu, ' ').trim()).slice(0, 80) || `シート${sheetIndex + 1}`;
        const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' });
        const merges = (sheet['!merges'] ?? []) as XLSX.Range[];
        const rows = expandMergedCells(rawRows, merges);
        // Preserve multi-row grouped headings only when the first row explicitly spans
        // multiple rows (a common layout for職種・等級 tables).
        const hasSecondHeaderRow = merges.some((merge) => merge.s.r === 0 && merge.e.c > merge.s.c) &&
          Boolean(rows[1]?.some((value) => String(value ?? '').trim()));
        const headerDepth = Math.max(1, hasSecondHeaderRow ? 2 : 1, ...merges.filter((merge) => merge.s.r === 0 && merge.e.r < 3).map((merge) => merge.e.r + 1));
        const parsed = tabularText(rows, sheetLabel, declaredSurvey, headerDepth);
        sourceRefs.push({ label: `sheet.${sheetIndex + 1} ${sheetLabel}`, text: parsed.text });
        detectedRows = (detectedRows ?? 0) + parsed.rowCount;
        if (parsed.surveyMetrics) surveyMetrics.push(parsed.surveyMetrics);
        warnings.push(...parsed.warnings);
        if (parsed.blockedReason) { warnings.push(parsed.blockedReason); blockedReason = parsed.blockedReason; }
      }
    }
  } else if (extension === 'csv') {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    const parsed = Papa.parse<string[]>(decoded, { skipEmptyLines: 'greedy' });
    if (parsed.errors.some((error) => error.code !== 'UndetectableDelimiter')) throw new Error('CSVの形式を解析できませんでした。');
    const table = tabularText(parsed.data, 'CSV', declaredSurvey);
    sourceRefs.push({ label: 'CSV', text: table.text });
    detectedRows = table.rowCount;
    if (table.surveyMetrics) surveyMetrics.push(table.surveyMetrics);
    warnings.push(...table.warnings);
    if (table.blockedReason) { warnings.push(table.blockedReason); blockedReason = table.blockedReason; }
  } else if (extension === 'txt') {
    if (/\0/u.test(buffer.toString('utf8'))) throw new Error('テキストファイルの実体を確認できません。');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (!text.trim()) throw new Error('テキストが空です。');
    sourceRefs.push({ label: 'テキスト資料', text: scrub(text.slice(0, MAX_TEXT_CHARS)) });
    if (text.length > MAX_TEXT_CHARS) { const warning = 'テキスト資料は先頭100,000文字まで解析しました。'; warnings.push(warning); coverageWarnings.push(warning); }
  } else {
    throw new Error('PDF・DOCX・XLSX・CSV・TXTのみ読み込めます。マクロ付き・旧形式・画像専用の資料には対応していません。');
  }

  content = sourceRefs.map((ref) => `【${ref.label}】\n${ref.text}`).join('\n\n');
  if (content.length > MAX_TEXT_CHARS) {
    const warning = '解析用テキストは先頭100,000文字までです。未解析部分がないか管理者が確認してください。';
    warnings.push(warning); coverageWarnings.push(warning);
  }
  content = content.slice(0, MAX_TEXT_CHARS);
  if (!content.trim()) throw new Error('読み取り可能な本文がありません。');
  if (HIGH_RISK_CONTENT.test(content)) {
    warnings.push('個人査定・給与・機微情報に関する記載が検出されたため、AI解析を保留しました。');
    blockedReason = '個人査定・給与・機微情報を含む可能性があるため、該当箇所を除去してから再度取り込んでください。';
  }
  const tabularSource = extension === 'xlsx' || extension === 'csv';
  if (!tabularSource && (RAW_SURVEY_CONTEXT.test(content) && RAW_SURVEY_MARKER.test(content) || declaredSurvey && RAW_SURVEY_MARKER.test(content))) {
    warnings.push('アンケートの個別回答らしい記述を検出しました。原文を外部AIへ送らず、集計済み・一般化済みの報告に置き換えてください。');
    blockedReason = '個別回答の可能性がある記述を検出したため、AI送信を保留しました。';
  }
  if (declaredSurvey && !tabularSource && !AGGREGATE_REPORT_MARKER.test(content) && content.split(/[。！？\n]/u).filter((line) => line.trim().length >= 20).length >= 3) {
    warnings.push('アンケート資料に個別回答が含まれていないか確認できません。集計済みの内容を用意してください。');
    blockedReason = 'アンケートの個別回答と集計済み情報を区別できないため、AI送信を保留しました。';
  }
  if (PERSONAL_CONTENT.test(content)) warnings.push('識別情報らしい記載を除去しました。管理者が再確認してください。');
  const combinedSurveyMetrics = surveyMetrics.length ? {
    dataRowCount: surveyMetrics.reduce((sum, sheet) => sum + sheet.dataRowCount, 0),
    freeTextQuestions: surveyMetrics.flatMap((sheet) => sheet.freeTextQuestions),
    numericQuestions: surveyMetrics.flatMap((sheet) => sheet.numericQuestions),
  } : undefined;
  return { content, sourceRefs, warnings: [...new Set(warnings)], coverageStatus: coverageWarnings.length ? 'partial' : 'complete', coverageWarnings: [...new Set(coverageWarnings)], detectedRows, surveyMetrics: combinedSurveyMetrics, blockedReason };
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
