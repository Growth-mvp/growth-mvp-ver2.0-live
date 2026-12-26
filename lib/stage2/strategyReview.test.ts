import { assessReview, rubric } from './strategyReview';

const grade = (scores: number[]) => assessReview({
  items: scores.map(score => ({ score, reason: '根拠', problem: '箇所', fix: '方針', chapters: [2] })),
  critical: [],
});

test('80点の境界、主要項目の最低点、配点と欠落を検査する', () => {
  expect(grade([16,12,12,12,8,8,8,4])?.passed).toBe(true);
  expect(grade([16,12,12,12,8,8,8,3])?.passed).toBe(false);
  expect(grade([11,...Object.values(rubric).slice(1)])?.passed).toBe(false);
  expect(grade([21,...Object.values(rubric).slice(1)])).toBeNull();
  expect(grade([])).toBeNull();
});
