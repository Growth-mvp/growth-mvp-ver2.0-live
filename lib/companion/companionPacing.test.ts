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

describe('表示しただけの案内（当日は繰り返さず、翌日以降は同じ状況なら再提案できる）', () => {
  it('表示した内容は、同じ日には出さない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE2_GENERATE'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), progress('STAGE2_GENERATE'), NOW + 60_000)).toBe(false);
  });

  it('表示しただけの内容は、翌日以降、同じ状況が残っていれば再提案できる', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE2_GENERATE'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), progress('STAGE2_GENERATE'), TOMORROW)).toBe(true);
  });

  it('翌日になれば、通常の働きかけをまた1件出せる（件数は日ごとに数える）', () => {
    const st = stores();
    recordShown(st, 'u', 'c', risk('abc'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), NOW)).toBe(false);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), TOMORROW)).toBe(true);
  });
});

describe('明示的に閉じた案内（状況が変わるまで出さない）', () => {
  it('閉じた内容は、翌日になっても出さない', () => {
    const st = stores();
    recordDismissed(st, 'u', 'c', 'STAGE2_GENERATE:c:s', NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), progress('STAGE2_GENERATE', 'STAGE2_GENERATE:c:s'), TOMORROW)).toBe(false);
  });

  it('閉じた内容でも、状況（段階）が変われば出せる', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE', 'STAGE1_ISSUE:c:s'), NOW);
    recordDismissed(st, 'u', 'c', 'STAGE1_ISSUE:c:s', NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), progress('STAGE2_GENERATE', 'STAGE2_GENERATE:c:s'), NOW + 60 * 60_000)).toBe(true);
  });

  it('閉じた記録は、会社・利用者ごとに分かれる', () => {
    const st = stores();
    recordDismissed(st, 'u', 'c', 'X:c:s', NOW);
    expect(mayShow(readPacing(st, 'u', 'other'), progress('X', 'X:c:s'), TOMORROW)).toBe(true);
  });

  it('閉じた直後は、通常の働きかけを一定時間出さない（連続表示の防止）', () => {
    const st = stores();
    recordDismissed(st, 'u', 'c', 'K:c:s', NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), NOW + 60_000)).toBe(false);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz'), NOW + DISMISS_COOLDOWN_MS + 1)).toBe(true);
  });
});

describe('通常の件数（全種類合算で1日1件。状況の変化は合計3件まで）', () => {
  it('初回の進行案内は例外ではなく、通常の1件として扱う', () => {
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

  it('節目の助言は状況の変化として扱い、通常の上限の対象にしない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), advice('MILESTONE:CONFIRM:c:s:x'), NOW)).toBe(true);
  });
});

describe('重大リスク', () => {
  it('重大リスクは、事実が新しく変わった時だけ出し、件数には数えない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', risk('abc', true), NOW);
    expect(readPacing(st, 'u', 'c').count).toBe(0);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('abc', true), NOW)).toBe(false);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('def', true), NOW)).toBe(true);
  });

  it('閉じた直後でも、新たな重大リスクは出せる', () => {
    const st = stores();
    recordDismissed(st, 'u', 'c', 'K:c:s', NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('new', true), NOW + 60_000)).toBe(true);
  });

  it('会社・利用者が違えば、件数と表示の記録を別々に数える', () => {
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
