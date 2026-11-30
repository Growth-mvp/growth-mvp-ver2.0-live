import { planDocumentPlainText, type PlanBlock, type PlanExportDocument } from './planExportDocument';
import { buildPlanPdfDefinition } from './toPdf';
import { buildPlanWordDocument } from './toWord';

const doc = (over: Partial<PlanExportDocument> = {}): PlanExportDocument => ({ title: '計画', subtitle: ['架空'], blocks: [], ...over });
const para = (text: string): PlanBlock => ({ type: 'paragraph', runs: [{ text }] });
const head = (text: string): PlanBlock => ({ type: 'heading', level: 2, runs: [{ text }] });

type Node = Record<string, unknown>;
const contentOf = (d: PlanExportDocument): Node[] => (buildPlanPdfDefinition(d).content as Node[]);

describe('PDFの見た目：既定の書式は変えず、STAGE4だけ切り替える', () => {
  it('既定の書式は、章見出しと表の罫線を従来のままにする（他の計画書に影響させない）', () => {
    const def = buildPlanPdfDefinition(doc()) as { styles: Record<string, { color?: string }> };
    expect(def.styles.h2.color).toBe('#0f172a');
  });

  it('STAGE4の書式は、章見出しを共通のブルーにする', () => {
    const def = buildPlanPdfDefinition(doc({ theme: 'stage4' })) as { styles: Record<string, { color?: string }> };
    expect(def.styles.h2.color).toBe('#0071e3');
  });

  it('STAGE4の表は縦の罫線を付けず、横線だけにする', () => {
    const table: PlanBlock = {
      type: 'table',
      align: ['left', 'left'],
      header: [[{ text: '項目' }], [{ text: '内容' }]],
      rows: [[[{ text: 'a' }], [{ text: 'b' }]]],
    };
    const node = contentOf(doc({ theme: 'stage4', blocks: [table] })).find((n) => 'table' in n) as { layout: { vLineWidth: () => number } };
    expect(node.layout.vLineWidth()).toBe(0);
  });

  it('既定の表は、従来どおり縦の罫線を付ける', () => {
    const table: PlanBlock = { type: 'table', align: ['left'], header: [[{ text: '項目' }]], rows: [[[{ text: 'a' }]]] };
    const node = contentOf(doc({ blocks: [table] })).find((n) => 'table' in n) as { layout: { vLineWidth: () => number } };
    expect(node.layout.vLineWidth()).toBe(0.5);
  });
});

describe('まとめのブロック（改ページで途中から分けない）', () => {
  it('keep が true のまとまりは、分けないように unbreakable にする', () => {
    const group: PlanBlock = { type: 'group', keep: true, blocks: [head('見出し'), para('本文')] };
    const node = contentOf(doc({ blocks: [group] })).at(-1) as Node;
    expect(node.unbreakable).toBe(true);
  });

  it('keep が false のまとまりは、長いので分けてよい（unbreakable を付けない）', () => {
    const group: PlanBlock = { type: 'group', keep: false, blocks: [para('長い本文')] };
    const node = contentOf(doc({ blocks: [group] })).at(-1) as Node;
    expect(node.unbreakable).toBeUndefined();
  });

  it('見出しの直後のまとまりは、見出しと一緒に送る（章見出しだけがページ末尾に残らない）', () => {
    const group: PlanBlock = { type: 'group', keep: true, blocks: [para('本文')] };
    const node = contentOf(doc({ blocks: [head('章'), group] })).at(-1) as { stack: Node[]; unbreakable: boolean };
    expect(node.unbreakable).toBe(true);
    expect(node.stack).toHaveLength(2);
  });

  it('平文の取り出しは、まとまりの中の文章も含める', () => {
    const group: PlanBlock = { type: 'group', keep: true, blocks: [para('中の文章')] };
    expect(planDocumentPlainText(doc({ blocks: [group] }))).toContain('中の文章');
  });

  it('Word出力もまとまりの中身を出し、例外にならない', () => {
    const group: PlanBlock = { type: 'group', keep: true, blocks: [head('章'), para('本文')] };
    expect(() => buildPlanWordDocument(doc({ blocks: [group] }))).not.toThrow();
  });
});
