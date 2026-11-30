import {
  buildListTree,
  tableColumnWeights,
  type PlanBlock,
  type PlanExportDocument,
  type PlanInline,
  type PlanListNode,
} from '@/lib/plans/export/planExportDocument';

export const PDF_FONT_FAMILY = 'NotoSansJP';
export const PDF_FONT_FILES = {
  regular: 'NotoSansJP-Regular.ttf',
  bold: 'NotoSansJP-Bold.ttf',
} as const;
export const PDF_FONTS = {
  [PDF_FONT_FAMILY]: {
    normal: PDF_FONT_FILES.regular,
    bold: PDF_FONT_FILES.bold,
    italics: PDF_FONT_FILES.regular,
    bolditalics: PDF_FONT_FILES.bold,
  },
};

export type PlanPdfDefinition = Record<string, unknown>;

const A4_WIDTH = 595.28;
const MARGIN_X = 57;
const MARGIN_TOP = 57;
const MARGIN_BOTTOM = 64;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2;
const KEEP_WITH_HEADING_LIMIT = 300;

const TABLE_LAYOUT = {
  hLineWidth: () => 0.5,
  vLineWidth: () => 0.5,
  hLineColor: () => '#94a3b8',
  vLineColor: () => '#94a3b8',
  paddingLeft: () => 5,
  paddingRight: () => 5,
  paddingTop: () => 4,
  paddingBottom: () => 4,
};

const NOTE_LAYOUT = {
  hLineWidth: () => 0,
  vLineWidth: (index: number) => (index === 0 ? 2.5 : 0),
  vLineColor: () => '#94a3b8',
  paddingLeft: () => 10,
  paddingRight: () => 8,
  paddingTop: () => 6,
  paddingBottom: () => 6,
  fillColor: () => '#f1f5f9',
};

const STYLES = {
  title: { fontSize: 17, bold: true, color: '#0f172a', margin: [0, 0, 0, 6] },
  subtitle: { fontSize: 9.5, color: '#475569', margin: [0, 0, 0, 2] },
  h1: { fontSize: 15, bold: true, color: '#0f172a', margin: [0, 14, 0, 8] },
  h2: { fontSize: 12.5, bold: true, color: '#0f172a', margin: [0, 12, 0, 6] },
  h3: { fontSize: 11, bold: true, color: '#1e293b', margin: [0, 10, 0, 4] },
  h4: { fontSize: 10.5, bold: true, color: '#334155', margin: [0, 8, 0, 3] },
  body: { fontSize: 10, lineHeight: 1.55, margin: [0, 0, 0, 6] },
  listItem: { fontSize: 10, lineHeight: 1.5, margin: [0, 0, 0, 3] },
  th: { fontSize: 9, bold: true, color: '#0f172a' },
  td: { fontSize: 9, lineHeight: 1.4 },
  note: { fontSize: 9.5, lineHeight: 1.5, color: '#334155' },
};

/* STAGE4（実行計画書）の見た目：GROWTH SHIFTの共通色。章見出しはブルー、表は横線だけの最小限の罫線 */
const STAGE4_STYLES = {
  title: { fontSize: 18, bold: true, color: '#1f2a44', margin: [0, 0, 0, 6] },
  subtitle: { fontSize: 9.5, color: '#4b5563', margin: [0, 0, 0, 2] },
  h1: { fontSize: 15, bold: true, color: '#0071e3', margin: [0, 16, 0, 8] },
  h2: { fontSize: 14, bold: true, color: '#0071e3', margin: [0, 18, 0, 8] },
  h3: { fontSize: 11.5, bold: true, color: '#1f2a44', margin: [0, 10, 0, 4] },
  h4: { fontSize: 10.5, bold: true, color: '#1f2a44', margin: [0, 8, 0, 3] },
  body: { fontSize: 10, lineHeight: 1.6, color: '#1f2a44', margin: [0, 0, 0, 4] },
  listItem: { fontSize: 10, lineHeight: 1.55, color: '#1f2a44', margin: [0, 0, 0, 3] },
  th: { fontSize: 9.5, bold: true, color: '#1f2a44' },
  td: { fontSize: 9.5, lineHeight: 1.45, color: '#1f2a44' },
  note: { fontSize: 9.5, lineHeight: 1.55, color: '#374151' },
};

const STAGE4_TABLE_LAYOUT = {
  hLineWidth: (index: number, node: { table: { body: unknown[] } }) => (index === 0 || index === node.table.body.length ? 0.8 : 0.4),
  vLineWidth: () => 0,
  hLineColor: () => '#b8c9d9',
  paddingLeft: () => 6,
  paddingRight: () => 6,
  paddingTop: () => 5,
  paddingBottom: () => 5,
};

const STAGE4_NOTE_LAYOUT = {
  hLineWidth: () => 0,
  vLineWidth: (index: number) => (index === 0 ? 2.5 : 0),
  vLineColor: () => '#5b82a3',
  paddingLeft: () => 10,
  paddingRight: () => 8,
  paddingTop: () => 6,
  paddingBottom: () => 6,
  fillColor: () => '#f2f5f8',
};

/* 見た目の一式。共通の書式（既定）と、STAGE4の書式を切り替える。既定の値は変えない（他の計画書に影響させない） */
type Look = {
  styles: Record<string, unknown>;
  table: Record<string, unknown>;
  note: Record<string, unknown>;
  headerFill: string;
  titleRule: string;
};

const DEFAULT_LOOK: Look = { styles: STYLES, table: TABLE_LAYOUT, note: NOTE_LAYOUT, headerFill: '#e2e8f0', titleRule: '#0f172a' };
const STAGE4_LOOK: Look = {
  styles: STAGE4_STYLES,
  table: STAGE4_TABLE_LAYOUT,
  note: STAGE4_NOTE_LAYOUT,
  headerFill: '#f2f5f8',
  titleRule: '#0071e3',
};

const lookOf = (doc: PlanExportDocument): Look => (doc.theme === 'stage4' ? STAGE4_LOOK : DEFAULT_LOOK);

export function buildPlanPdfDefinition(doc: PlanExportDocument): PlanPdfDefinition {
  const look = lookOf(doc);
  const content: unknown[] = [
    { text: doc.title, style: 'title' },
    ...doc.subtitle.map((text) => ({ text, style: 'subtitle' })),
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT_WIDTH, y2: 0, lineWidth: 0.8, lineColor: look.titleRule }], margin: [0, 4, 0, 10] },
  ];

  const blocks = doc.blocks;
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i];
    if (block.type !== 'heading') {
      content.push(blockNode(block, look));
      i++;
      continue;
    }
    const group: unknown[] = [];
    while (i < blocks.length && blocks[i].type === 'heading') {
      group.push(blockNode(blocks[i], look));
      i++;
    }
    if (i < blocks.length && isKeepTogetherBlock(blocks[i])) {
      group.push(blockNode(blocks[i], look));
      i++;
    }
    content.push({ stack: group, unbreakable: true });
  }

  return {
    info: { title: doc.title, creator: 'GROWTH SHIFT' },
    pageSize: 'A4',
    pageOrientation: 'portrait',
    pageMargins: [MARGIN_X, MARGIN_TOP, MARGIN_X, MARGIN_BOTTOM],
    defaultStyle: { font: PDF_FONT_FAMILY, fontSize: 10, lineHeight: 1.5 },
    styles: look.styles,
    footer: (currentPage: number, pageCount: number) => ({
      text: `${currentPage} / ${pageCount}`,
      alignment: 'center',
      fontSize: 8,
      color: '#64748b',
      margin: [0, 16, 0, 0],
    }),
    content,
  };
}

function headingNode(block: Extract<PlanBlock, { type: 'heading' }>): Record<string, unknown> {
  return { text: toPdfText(block.runs), style: `h${block.level}`, headlineLevel: block.level - 1 };
}

function blockNode(block: PlanBlock, look: Look): Record<string, unknown> {
  switch (block.type) {
    case 'heading':
      return headingNode(block);
    case 'paragraph':
      return { text: toPdfText(block.runs), style: 'body' };
    case 'list':
      return { stack: listNodes(buildListTree(block.items)), margin: [0, 0, 0, 6] };
    case 'table':
      return tableNode(block, look);
    case 'note':
      return {
        table: {
          widths: [CONTENT_WIDTH - 10 - 8],
          body: [[{ text: toPdfText(block.runs), style: 'note' }]],
          dontBreakRows: true,
        },
        layout: look.note,
        margin: [0, 4, 0, 10],
      };
    case 'rule':
      return {
        canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT_WIDTH, y2: 0, lineWidth: 0.6, lineColor: '#cbd5e1' }],
        margin: [0, 6, 0, 8],
      };
    case 'pageBreak':
      return { text: '', pageBreak: 'before', fontSize: 1, margin: [0, 0, 0, 0] };
    case 'group': {
      const stack = block.blocks.map((child) => blockNode(child, look));
      return block.keep ? { stack, unbreakable: true } : { stack };
    }
  }
}

function listNodes(nodes: PlanListNode[]): unknown[] {
  return nodes.map((node) => {
    const children = node.children.map((child) =>
      child.kind === 'item'
        ? { text: toPdfText(child.item.runs), style: 'listItem' }
        : listNodes([child.list])[0]
    );
    return node.ordered ? { ol: children } : { ul: children };
  });
}

const AMOUNT_CELL = /^[-−▲△]?\d[\d,]*(\.\d+)?\s?(百万円|億円|円|%|倍)?$/;

/** 金額・比率だけのセルは途中で折り返さない（「120百万円」が「120百万」と「円」に分かれないようにする） */
function isAmountCell(runs: PlanInline[]): boolean {
  return AMOUNT_CELL.test(runs.map((run) => run.text).join('').trim());
}

function tableNode(block: Extract<PlanBlock, { type: 'table' }>, look: Look): Record<string, unknown> {
  const weights = block.weights ?? tableColumnWeights(block);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const cellPadding = (look.table.paddingLeft as () => number)() + (look.table.paddingRight as () => number)();
  const available = CONTENT_WIDTH - weights.length * cellPadding;
  const widths = weights.map((weight) => (available * weight) / total);

  const header = block.header.map((runs, i) => ({
    text: toPdfText(runs),
    style: 'th',
    alignment: block.align[i] ?? 'left',
    fillColor: look.headerFill,
  }));
  const body = block.rows.map((row) =>
    row.map((runs, i) => ({
      text: toPdfText(runs),
      style: 'td',
      alignment: block.align[i] ?? 'left',
      ...(isAmountCell(runs) ? { noWrap: true } : {}),
    }))
  );

  return {
    table: { headerRows: 1, keepWithHeaderRows: 1, widths, body: [header, ...body], dontBreakRows: true },
    layout: look.table,
    margin: [0, 4, 0, 10],
  };
}

function toPdfText(runs: PlanInline[]): string | Array<Record<string, unknown>> {
  if (runs.length === 0) return '';
  return runs.map((run) => {
    const piece: Record<string, unknown> = { text: run.text };
    if (run.bold) piece.bold = true;
    if (run.italic) piece.italics = true;
    return piece;
  });
}

/* 見出しの直後に置き、見出しと一緒に次のページへ送るブロック（短い本文・短い一覧・まとめたブロック） */
function isKeepTogetherBlock(block: PlanBlock): boolean {
  if (block.type === 'group') return block.keep;
  return isShortTextBlock(block);
}

function isShortTextBlock(block: PlanBlock): boolean {
  if (block.type === 'paragraph' || block.type === 'note') {
    return block.runs.reduce((sum, run) => sum + run.text.length, 0) <= KEEP_WITH_HEADING_LIMIT;
  }
  if (block.type === 'list') {
    return block.items.length <= 5;
  }
  return false;
}
