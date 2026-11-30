import { COMMERCIAL_INPUT } from '@/eval/plan/fixtures/commercial';
import { COMMERCIAL_GOLDEN_DRAFT } from '@/eval/plan/fixtures/commercial.golden';
import { runExecutionPlanEngine } from './generate';

/* 参照IDの誤りの自動修正（1回だけ）。モデルの応答は模擬で、呼び出しの回数と内容を確かめる */

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const golden = () => clone(COMMERCIAL_GOLDEN_DRAFT) as Record<string, any>;
const text = (d: unknown) => JSON.stringify(d);

/* 存在しない参照ID（S3-STORY-4）を、現状の主張に付けた出力 */
const broken = () => {
  const d = golden();
  d.section1.customerProblem.basis = 'STAGE_DATA';
  d.section1.customerProblem.sourceRefs = ['S3-STORY-4'];
  return d;
};

const errorCodes = (r: { issues: Array<{ severity: string; code: string }> }) =>
  r.issues.filter((i) => i.severity === 'error').map((i) => i.code);
const infoCodes = (r: { issues: Array<{ severity: string; code: string }> }) =>
  r.issues.filter((i) => i.severity === 'info').map((i) => i.code);

/* 応答を順番に返す模擬のモデル。足りなくなったら呼び出しを失敗させる（余計な呼び出しは、回数で検出する） */
function scripted(replies: Array<string | Error>) {
  const queue = [...replies];
  return jest.fn(async (_prompt: string) => {
    const next = queue.shift();
    if (next === undefined) throw new Error('unexpected model call');
    if (next instanceof Error) throw next;
    return next;
  });
}

const run = (callModel: (prompt: string) => Promise<string>, clock?: () => number) =>
  runExecutionPlanEngine({ raw: COMMERCIAL_INPUT, callModel, clock });

describe('参照IDの誤り：自動修正（最大1回）', () => {
  it('①正常な生成では、AIを1回だけ呼び、修正の依頼はしない', async () => {
    const callModel = scripted([text(golden())]);
    const r = await run(callModel);
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    expect(infoCodes(r)).not.toContain('REF_REPAIRED');
  });

  it('②存在しない参照IDを含む生成は、1回の修正で直り、修正後の出力を検証して通す', async () => {
    const callModel = scripted([text(broken()), text(golden())]);
    const r = await run(callModel);
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(r.ok).toBe(true);
    expect(errorCodes(r)).toEqual([]);
    expect(infoCodes(r)).toContain('REF_REPAIRED');
  });

  it('修正の依頼には、指摘された箇所・使ってよい参照IDの一覧・元の出力を含める（修正は指摘された箇所だけ）', async () => {
    const callModel = scripted([text(broken()), text(golden())]);
    await run(callModel);
    const repairPrompt = callModel.mock.calls[1][0];
    expect(repairPrompt).toContain('指摘された箇所');
    expect(repairPrompt).toContain('入力にない参照: S3-STORY-4');
    expect(repairPrompt).toContain('使ってよい参照ID');
    expect(repairPrompt).toContain('- S2-CORE｜');
    expect(repairPrompt).toContain('存在しないIDを、別のIDに機械的に置き換えない');
    expect(repairPrompt).toContain('"S3-STORY-4"');
  });

  it('③修正後も存在しない参照IDがあれば拒否する', async () => {
    const second = golden();
    second.section1.customerProblem.basis = 'STAGE_DATA';
    second.section1.customerProblem.sourceRefs = ['S9-NEW'];
    const callModel = scripted([text(broken()), text(second)]);
    const r = await run(callModel);
    expect(r.ok).toBe(false);
    expect(errorCodes(r)).toContain('SOURCE_REF_UNKNOWN');
    expect(infoCodes(r)).toContain('REF_REPAIR_FAILED');
  });

  it('④修正で参照IDを消し、根拠の無いまま STAGE_DATA を残した主張は通さない', async () => {
    const second = golden();
    second.section1.customerProblem.basis = 'STAGE_DATA';
    second.section1.customerProblem.sourceRefs = [];
    const callModel = scripted([text(broken()), text(second)]);
    const r = await run(callModel);
    expect(r.ok).toBe(false);
    expect(errorCodes(r)).toContain('CLAIM_UNSOURCED');
  });

  it('④（対照）根拠を装わず HYPOTHESIS にした主張は、仮説として通す', async () => {
    const second = golden();
    second.section1.customerProblem.basis = 'HYPOTHESIS';
    second.section1.customerProblem.sourceRefs = [];
    const callModel = scripted([text(broken()), text(second)]);
    const r = await run(callModel);
    expect(errorCodes(r)).not.toContain('CLAIM_UNSOURCED');
    expect(errorCodes(r)).not.toContain('SOURCE_REF_UNKNOWN');
  });

  it('⑥自動修正は最大1回。修正後も不正なら、それ以上はAIを呼ばない', async () => {
    const callModel = scripted([text(broken()), text(broken()), text(golden())]);
    const r = await run(callModel);
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(r.ok).toBe(false);
    expect(errorCodes(r)).toContain('SOURCE_REF_UNKNOWN');
  });

  it('修正の呼び出しが失敗しても、例外にせず、元の検証の理由を返す', async () => {
    const callModel = scripted([text(broken()), new Error('timeout')]);
    const r = await run(callModel);
    expect(r.ok).toBe(false);
    expect(errorCodes(r)).toContain('SOURCE_REF_UNKNOWN');
    expect(infoCodes(r)).toContain('REF_REPAIR_FAILED');
  });

  it('残り時間が足りなければ、修正の呼び出しはしない', async () => {
    // 1回目の呼び出しに200秒かかった（修正を加えると上限を超える）
    const times = [0, 0, 200_000, 200_000];
    let i = 0;
    const clock = () => times[Math.min(i++, times.length - 1)];
    const callModel = scripted([text(broken()), text(golden())]);
    const r = await run(callModel, clock);
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(false);
    expect(infoCodes(r)).toContain('REF_REPAIR_SKIPPED');
  });

  it('参照以外の誤り（JSONが無い）では、修正を依頼しない', async () => {
    const callModel = scripted(['not json']);
    const r = await run(callModel);
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(errorCodes(r)).toContain('JSON_NOT_FOUND');
  });
});
