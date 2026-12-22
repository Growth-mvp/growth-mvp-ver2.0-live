import type { ProjectPlanFinance } from './projectPlanFinance';
import { projectPlanFinanceLines } from './projectPlanPdf';

const base = { source: 'MANUAL', confirmed: false, kind: 'COST_REDUCTION', amountBasis: 'ANNUAL' };

describe('画面の計画書の財務効果の行', () => {
  it('金額が算定できない効果は「未算定」とし、金額を補わない', () => {
    const finance = {
      effects: [{
        effect: { ...base, sourceNote: '根拠の記録' },
        result: { status: 'INCOMPLETE', missing: ['削減額'] },
        stage6: { status: 'INCOMPLETE', reason: null },
      }],
      investments: [],
    } as unknown as ProjectPlanFinance;
    const [line] = projectPlanFinanceLines(finance);
    expect(line.status).toBe('NOT_CALCULATED');
    expect(line.text).toContain('未算定');
    expect(line.text).toContain('削減額が未入力');
    expect(line.text).not.toMatch(/円|万円|百万円|年額/);
    expect(line.basis).toBe('根拠の記録');
  });

  it('金額が算定でき、STAGE6に反映済みの効果は確認済みとして扱う', () => {
    const finance = {
      effects: [{
        effect: { ...base, confirmed: true },
        result: { status: 'READY', annualYen: 12_000_000, annualOperatingEffectYen: 3_000_000 },
        stage6: { status: 'REFLECTED', reason: null },
      }],
      investments: [],
    } as unknown as ProjectPlanFinance;
    const [line] = projectPlanFinanceLines(finance);
    expect(line.status).toBe('CONFIRMED');
    expect(line.text).toContain('（年額）');
    expect(line.text).toContain('STAGE6反映済み');
  });

  it('金額が算定できても、STAGE6に未反映なら確定値とは扱わない', () => {
    const finance = {
      effects: [{
        effect: { ...base, confirmed: false },
        result: { status: 'DRAFT', annualYen: 12_000_000, annualOperatingEffectYen: 3_000_000 },
        stage6: { status: 'DRAFT', reason: null },
      }],
      investments: [],
    } as unknown as ProjectPlanFinance;
    const [line] = projectPlanFinanceLines(finance);
    expect(line.status).toBe('AI_ESTIMATE');
    expect(line.text).toContain('未確認の入力');
  });
});
