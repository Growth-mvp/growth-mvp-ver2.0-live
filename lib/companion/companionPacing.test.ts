import { DISMISS_COOLDOWN_MS, factsFingerprint, isExceptionalChange, mayShow, readPacing, recordDismissed, recordShown } from './companionPacing';
import type { CompanionStores } from './companionPolicy';

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

const NOW = Date.parse('2026-12-01T03:00:00+09:00');
const TOMORROW = NOW + 24 * 60 * 60 * 1000;

function stores(): CompanionStores {
  return { local: memoryStorage(), session: memoryStorage() };
}

const progress = (step: string, key = `${step}:c:s`) => ({ key, kind: 'progress' as const, state: step });
const advice = (key: string) => ({ key, kind: 'advice' as const, state: null });
const risk = (fp: string, serious = false) => ({ key: `RISKFACTS:c:${fp}`, kind: 'risk' as const, state: fp, serious });

describe('初回と状況の変化（通常の働きかけは1日1件、変化の時だけ合計3件まで）', () => {
  it('初回の進行案内は、例外ではなく通常の1件として扱う', () => {
    expect(isExceptionalChange(readPacing(stores(), 'u', 'c'), progress('STAGE1_ISSUE'))).toBe(false);
  });

  it('通常の1件を出した後は、別の通常の働きかけを出さない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE'), NOW);
    recordShown(st, 'u', 'c', risk('abc'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), NOW)).toBe(false);
  });

  it('進行の段階が前回から変わった時は、通常の枠を越えて出せる（合計3件まで）', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), progress('STAGE2_CONFIRM', 'STAGE2_CONFIRM:c:s'), NOW)).toBe(true);
    recordShown(st, 'u', 'c', progress('STAGE2_CONFIRM', 'STAGE2_CONFIRM:c:s'), NOW);
    recordShown(st, 'u', 'c', progress('STAGE3_ADD_DEPARTMENT', 'STAGE3_ADD_DEPARTMENT:c:s'), NOW);
    expect(readPacing(st, 'u', 'c').count).toBe(3);
    expect(mayShow(readPacing(st, 'u', 'c'), progress('STAGE3_PROJECT', 'STAGE3_PROJECT:c:s'), NOW)).toBe(false);
  });

  it('節目の助言は状況の変化として扱い、合計3件の枠に入る', () => {
    const st = stores();
    recordShown(st, 'u', 'c', advice('MILESTONE:ANALYSIS:c:s:x'), NOW);
    recordShown(st, 'u', 'c', advice('MILESTONE:CONFIRM:c:s:x'), NOW);
    recordShown(st, 'u', 'c', advice('MILESTONE:GENERATED:c:s:x'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), advice('MILESTONE:X:c:s:x'), NOW)).toBe(false);
  });

  it('同じ内容は、閉じた後も表示した後も、状況が変わるまで出さない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE2_GENERATE'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), progress('STAGE2_GENERATE'), TOMORROW)).toBe(false);
  });

  it('翌日になれば、通常の働きかけをまた1件出せる', () => {
    const st = stores();
    recordShown(st, 'u', 'c', risk('abc'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), NOW)).toBe(false);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), TOMORROW)).toBe(true);
  });
});

describe('閉じた直後と重大リスク', () => {
  it('閉じた直後は、重大でない働きかけを出さない（一定時間の後に再開する）', () => {
    const st = stores();
    recordDismissed(st, 'u', 'c', NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), NOW + 60_000)).toBe(false);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), NOW + DISMISS_COOLDOWN_MS + 1)).toBe(true);
  });

  it('閉じた直後でも、進行の段階が変わった時は出せる（明確な変化）', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE'), NOW);
    recordDismissed(st, 'u', 'c', NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), progress('STAGE2_GENERATE', 'STAGE2_GENERATE:c:s'), NOW + 60_000)).toBe(true);
  });

  it('閉じた直後でも、新たな重大リスクは出せる', () => {
    const st = stores();
    recordDismissed(st, 'u', 'c', NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('new', true), NOW + 60_000)).toBe(true);
  });

  it('重大リスクは、事実が新しく変わった時だけ出し、件数には数えない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', risk('abc', true), NOW);
    expect(readPacing(st, 'u', 'c').count).toBe(0);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('abc', true), NOW)).toBe(false);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('def', true), NOW)).toBe(true);
  });

  it('会社・利用者が違えば、別々に数える', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE'), NOW);
    recordShown(st, 'u', 'c', risk('abc'), NOW);
    expect(mayShow(readPacing(st, 'u', 'other'), risk('zz'), NOW)).toBe(true);
    expect(mayShow(readPacing(st, 'v', 'c'), risk('zz'), NOW)).toBe(true);
  });

  it('事実の指紋は、同じ事実なら同じ、違えば違う値になる', () => {
    expect(factsFingerprint(['a', 'b'])).toBe(factsFingerprint(['a', 'b']));
    expect(factsFingerprint(['a', 'b'])).not.toBe(factsFingerprint(['a', 'c']));
  });
});
