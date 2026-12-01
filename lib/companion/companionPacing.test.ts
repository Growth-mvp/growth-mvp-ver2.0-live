import { factsFingerprint, isExceptionalChange, mayShow, readPacing, recordShown } from './companionPacing';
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
const risk = (fp: string, serious: boolean) => ({ key: `RISKFACTS:c:${fp}`, kind: 'risk' as const, state: fp, serious });

describe('積極支援の頻度（通常は1日1件、同じ内容は繰り返さない、明確な変化だけ例外）', () => {
  it('何も表示していない時は、通常の提案を1件出せる', () => {
    const s = readPacing(stores(), 'u', 'c');
    expect(mayShow(s, progress('STAGE2_GENERATE'), NOW)).toBe(true);
  });

  it('同じ日に通常の提案を1件出した後は、別の通常の提案を出さない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE'), NOW);
    recordShown(st, 'u', 'c', risk('abc', false), NOW);
    const s = readPacing(st, 'u', 'c');
    expect(mayShow(s, risk('zz', false), NOW)).toBe(false);
  });

  it('状況の変化による案内は、通常の1日1件の枠を消費しない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', advice('MILESTONE:ANALYSIS:c:s:x'), NOW);
    recordShown(st, 'u', 'c', progress('STAGE2_CONFIRM'), NOW);
    expect(readPacing(st, 'u', 'c').count).toBe(0);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz', false), NOW)).toBe(true);
  });

  it('節目の助言は状態の変化として扱い、通常の上限の対象にしない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE'), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), advice('MILESTONE:CONFIRM:c:s:x'), NOW)).toBe(true);
  });

  it('翌日になれば、通常の提案を1件出せる（ただし閉じた内容は出さない）', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE2_GENERATE'), NOW);
    const s = readPacing(st, 'u', 'c');
    expect(mayShow(s, progress('STAGE2_CONFIRM'), TOMORROW)).toBe(true);
  });

  it('閉じた・表示した内容は、状況が変わるまで出さない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE2_GENERATE'), NOW);
    const s = readPacing(st, 'u', 'c');
    expect(mayShow(s, progress('STAGE2_GENERATE'), TOMORROW)).toBe(false);
  });

  it('進行の段階が変わった時は、1日の上限を越えて出せる（明確な変化）', () => {
    const st = stores();
    recordShown(st, 'u', 'c', advice('MILESTONE:ANALYSIS:c:s:x'), NOW);
    const s = readPacing(st, 'u', 'c');
    expect(isExceptionalChange(s, progress('STAGE2_CONFIRM'))).toBe(true);
    expect(mayShow(s, progress('STAGE2_CONFIRM'), NOW)).toBe(true);
  });

  it('新たな重大リスクは例外として出せる。同じ事実の重大リスクは出さない', () => {
    const st = stores();
    recordShown(st, 'u', 'c', advice('MILESTONE:ANALYSIS:c:s:x'), NOW);
    const s = readPacing(st, 'u', 'c');
    expect(mayShow(s, risk('abc', true), NOW)).toBe(true);
    recordShown(st, 'u', 'c', risk('abc', true), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('abc', true), NOW)).toBe(false);
  });

  it('重大でない点検は、例外にならず、1日の上限に従う', () => {
    const st = stores();
    recordShown(st, 'u', 'c', progress('STAGE1_ISSUE'), NOW);
    recordShown(st, 'u', 'c', risk('abc', false), NOW);
    expect(mayShow(readPacing(st, 'u', 'c'), risk('zz', false), NOW)).toBe(false);
  });

  it('会社・利用者が違えば、別々に数える', () => {
    const st = stores();
    recordShown(st, 'u', 'c', advice('A'), NOW);
    expect(mayShow(readPacing(st, 'u', 'other'), progress('STAGE2_GENERATE'), NOW)).toBe(true);
    expect(mayShow(readPacing(st, 'v', 'c'), progress('STAGE2_GENERATE'), NOW)).toBe(true);
  });

  it('事実の指紋は、同じ事実なら同じ、違えば違う値になる', () => {
    expect(factsFingerprint(['a', 'b'])).toBe(factsFingerprint(['a', 'b']));
    expect(factsFingerprint(['a', 'b'])).not.toBe(factsFingerprint(['a', 'c']));
  });
});
