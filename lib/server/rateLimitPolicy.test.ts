import { classifyApiPath } from './rateLimitPolicy';

// AI を呼び出す API ルート（import グラフで確認した 37 件）。生成系と、それ以外の AI 到達系に分ける
const AI_GENERATION_ROUTES = [
  '/api/generate',
  '/api/generate-advice',
  '/api/generate-cascade',
  '/api/generate-department-draft',
  '/api/generate-department-question',
  '/api/generate-example',
  '/api/generate-hint',
  '/api/generate-ot',
  '/api/generate-strategy',
  '/api/org-alignment/admin/insights/generate',
  '/api/org-alignment/admin/topic-publications',
  '/api/org-alignment/generate',
  '/api/org-alignment/intake',
  '/api/plans/x/generate',
  '/api/stage1/autofill/web',
  '/api/stage2/consult-intent',
  '/api/stage2/deep-dive',
  '/api/stage2/generate-conclusion',
  '/api/stage2/generate-draft',
  '/api/stage2/generate-final',
  '/api/stage3/adjustment/analyze',
  '/api/stage3/adjustment/propose',
  '/api/stage3/adjustment/regenerate',
  '/api/stage3/adjustment/verify',
  '/api/stage3/generate-strategy-bridge',
  '/api/stage4/generate-execution-draft',
  '/api/stage4/plan-documents/generate',
  '/api/stage5/assist-execution',
  '/api/stage5/consult-draft',
];

const AI_API_ROUTES = [
  '/api/stage4/plan-documents',
  '/api/stage4/plan-documents/list',
  '/api/stage4/plan-documents/preview',
  '/api/stage4/plan-documents/transition',
  '/api/stage4/plan-documents/use-draft',
  '/api/stage4/project-identity',
];

describe('classifyApiPath（API の分類）', () => {
  it('相談は相談用の枠で数える（他の生成系と分ける）', () => {
    expect(classifyApiPath('/api/ask-ceo-agent')).toEqual({ kind: 'ai-consult' });
  });

  it('経営点検は背景で呼ばれるため、相談とは別の枠で数える', () => {
    expect(classifyApiPath('/api/companion/risk-review')).toEqual({ kind: 'ai-companion' });
  });

  it.each(AI_GENERATION_ROUTES)('生成系（費用あり）: %s', (path) => {
    expect(classifyApiPath(path)).toEqual({ kind: 'ai-generation' });
  });

  it.each(AI_API_ROUTES)('AI 到達系（一覧・表示など）: %s', (path) => {
    expect(classifyApiPath(path)).toEqual({ kind: 'ai-api' });
  });

  it('管理系は scope を返す', () => {
    expect(classifyApiPath('/api/invites/create')).toEqual({ kind: 'management', scope: 'invite' });
    expect(classifyApiPath('/api/members/abc')).toEqual({ kind: 'management', scope: 'member' });
    expect(classifyApiPath('/api/companies/provision')).toEqual({ kind: 'management', scope: 'member' });
  });

  it('対象外の API は null（制限しない）', () => {
    expect(classifyApiPath('/api/companies')).toBeNull();
    expect(classifyApiPath('/api/stage2/answers')).toBeNull();
    expect(classifyApiPath('/api/generated-things')).toBeNull();
    expect(classifyApiPath('/api/generate/extra/segments')).toBeNull();
  });
});
