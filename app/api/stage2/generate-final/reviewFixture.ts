import { rubric } from '@/lib/stage2/strategyReview';

export const passingReview = {
  items: Object.values(rubric).map(score => ({
    score, reason: '入力と整合', problem: 'なし', fix: 'なし', chapters: [],
  })),
  critical: [],
};
