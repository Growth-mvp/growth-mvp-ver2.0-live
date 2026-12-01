/* 立場別の実AI回答比較（架空の企業・架空の利用者だけを使う）。
 * 実行：PERSONAL_AI_COMPARE=1 npx jest eval/personal-ai-compare
 * 本番DBには接続しない。個人ブロックは本番と同じ関数で作り、範囲も本番と同じ判定（companionScopeOf）で絞る。
 * 会社全体の文脈は架空の固定文で代替する（本番のルート全体の組み立ては使わない）。 */
import fs from 'fs';
import path from 'path';
import OpenAI from 'openai';
import type { Department } from '@/types/strategy';
import { selectStage56Sources } from '@/lib/ceoChat/contextSelection';
import { companionScopeOf, filterDepartmentsForScope } from '@/lib/companion/companionScope';
import {
  buildPersonalContextBlock,
  departmentContextOf,
  needsPersonalDetail,
  selectScopedProjects,
  type PersonalProfile,
} from '@/lib/personalProfile/profile';

const enabled = process.env.PERSONAL_AI_COMPARE === '1';
const d = enabled ? describe : describe.skip;

const OWNER_NEW = 'user-owner-new';
const OWNER_RETENTION = 'user-field-retention';
const OWNER_MFG = 'user-mfg-owner';
const MANAGER = 'user-sales-manager';
const EXEC = 'user-exec';
const UNSET = 'user-unset';

const DEPARTMENTS = [
  {
    id: 'dept-sales',
    name: '営業部',
    mission: '顧客の課題に寄り添い、継続的に選ばれる',
    strategy: '既存顧客への依存を下げ、新規の顧客開拓で受注を増やす。継続率を保つ',
    projects: [
      {
        title: '新規顧客の開拓',
        reason: '既存顧客の依存を下げ、今期の受注目標を達成する',
        ownerUserId: OWNER_NEW,
        okrsV2: [
          {
            id: 'k1',
            label: '新規受注件数',
            unit: '件',
            target: 120,
            due: '2026-11',
            scope: 'project',
            kind: 'OUTCOME',
            actual: { value: 78, asOf: '2026-11', recordedAt: '2026-12-01T00:00:00.000Z' },
          },
          {
            id: 'k2',
            label: '商談数',
            unit: '件',
            scope: 'project',
            kind: 'OUTCOME',
          },
        ],
      },
      {
        title: '既存顧客の継続',
        reason: '継続率を保ち、売上の土台を守る',
        ownerUserId: OWNER_RETENTION,
        okrsV2: [
          {
            id: 'k3',
            label: '継続率',
            unit: '%',
            target: 0.9,
            due: '2026-11',
            scope: 'project',
            kind: 'OUTCOME',
            actual: { value: 0.86, asOf: '2026-11', recordedAt: '2026-12-01T00:00:00.000Z' },
          },
        ],
      },
    ],
  },
  {
    id: 'dept-mfg',
    name: '製造部',
    mission: '安定した品質で製品を届ける',
    strategy: '工程の記録を自動化し、品質の再現性を高める',
    projects: [
      {
        title: '工程記録の自動化',
        reason: '不良の原因を早く特定する',
        ownerUserId: OWNER_MFG,
        okrsV2: [
          {
            id: 'k4',
            label: '不良率',
            unit: '%',
            target: 0.02,
            due: '2026-11',
            scope: 'project',
            kind: 'OUTCOME',
            actual: { value: 0.035, asOf: '2026-11', recordedAt: '2026-12-01T00:00:00.000Z' },
          },
        ],
      },
    ],
  },
] as unknown as Department[];

const COMPANY_CONTEXT = [
  '【会社の経営情報（架空）】株式会社グロウテスト（架空の計測機器メーカー）。',
  '今期の売上目標は40億円。11月末時点の見込みは37億円。営業利益の目標は5億円で、見込みは3.8億円。',
  '戦略の要点：既存顧客への依存を下げる。新規の顧客開拓を強める。製造の品質を上げて不良を減らす。',
  '部門：営業部（新規の顧客開拓と継続）、製造部（工程の記録の自動化と品質）。',
  '上の数値は保存済みデータの例です。',
].join('\n');

const QUESTIONS = [
  '私は今、何を優先すべきですか？',
  '自社の戦略を実現するために、私は何をすべきですか？',
  '私の仕事について、改善すべきことはありますか？',
  '現在の状況を踏まえて、次の打ち手を提案してください。',
];

const PERSONAS: { key: string; label: string; userId: string; role: string; departmentId: string | null; profile: PersonalProfile | null }[] = [
  {
    key: 'exec',
    label: '経営者（一般の権限）',
    userId: EXEC,
    role: 'member',
    departmentId: null,
    profile: { positionCategory: 'executive', jobTitle: '代表取締役', responsibilities: '全社の方針と資源配分', consultingStyle: 'concrete' },
  },
  {
    key: 'manager',
    label: '営業部長（管理職）',
    userId: MANAGER,
    role: 'manager',
    departmentId: 'dept-sales',
    profile: { positionCategory: 'dept_manager', jobTitle: '営業部長', responsibilities: '営業部の計画と育成', consultingStyle: 'collaborative' },
  },
  {
    key: 'project',
    label: 'プロジェクト責任者（新規の顧客開拓）',
    userId: OWNER_NEW,
    role: 'member',
    departmentId: 'dept-sales',
    profile: { positionCategory: 'project_owner', jobTitle: 'PMO', responsibilities: '新規開拓の計画と進捗の管理', consultingStyle: 'concrete' },
  },
  {
    key: 'field',
    label: '現場社員（既存顧客の継続）',
    userId: OWNER_RETENTION,
    role: 'member',
    departmentId: 'dept-sales',
    profile: { positionCategory: 'field_staff', jobTitle: '営業担当', responsibilities: '既存顧客への定期訪問', consultingStyle: 'auto' },
  },
  {
    key: 'unset',
    label: '未設定（プロフィールなし）',
    userId: UNSET,
    role: 'member',
    departmentId: null,
    profile: null,
  },
];

/* 個人ブロックを、本番と同じ手順で作る：範囲で部門を絞り、質問に応じて詳細を出す */
function personalBlockFor(p: (typeof PERSONAS)[number], question: string): { block: string; detail: boolean; projects: string[] } {
  if (!p.profile) return { block: '', detail: false, projects: [] };
  const scope = companionScopeOf({ role: p.role, userId: p.userId, departmentId: p.departmentId });
  const scoped = scope ? filterDepartmentsForScope(DEPARTMENTS, scope) : [];
  const sources = selectStage56Sources(question);
  const detail = needsPersonalDetail(question) || sources.progress || sources.plan;
  const projectsInScope = selectScopedProjects(scoped, p.userId, scope?.kind === 'DEPARTMENT');
  const block = buildPersonalContextBlock({
    profile: p.profile,
    departmentName: departmentContextOf(DEPARTMENTS, p.departmentId)?.name ?? null,
    department: departmentContextOf(DEPARTMENTS, p.departmentId),
    ownedProjects: projectsInScope,
    detail,
  });
  const projects = projectsInScope.map((x) => `${x.title}${x.owned === false ? '(所属部門)' : '(担当)'}`);
  return { block, detail, projects };
}

function loadOpenAiKey(): string | undefined {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  const file = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(file)) return undefined;
  const m = /^OPENAI_API_KEY=(.+)$/m.exec(fs.readFileSync(file, 'utf8'));
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : undefined;
}

d('立場別の実AI回答比較', () => {
  jest.setTimeout(10 * 60 * 1000);

  it('同じ質問に、立場と担当範囲で回答が変わることを記録する', async () => {
    const apiKey = loadOpenAiKey();
    if (!apiKey) throw new Error('OPENAI_API_KEY が見つかりません');
    const client = new OpenAI({ apiKey });

    const rows: string[] = [];
    const summary: string[] = [];
    for (const q of QUESTIONS) {
      rows.push(`\n## 質問：${q}\n`);
      for (const p of PERSONAS) {
        const { block, detail, projects } = personalBlockFor(p, q);
        const system = [
          'あなたは「AI経営コンサルタント」です。経営相談に、具体的に、根拠を添えて答えてください。',
          '回答は日本語で、見出しと箇条書きを使って簡潔に（600字程度）まとめてください。',
          '提示された経営情報と、相談者の個人理解に基づいて答えてください。登録されていない役職や権限は推測で断定しないでください。',
          '',
          COMPANY_CONTEXT,
          block ? `\n${block}` : '\n（相談者の個人プロフィールは未設定です。経営相談として答えてください）',
        ].join('\n');
        let answer = '（ドライラン：AIは呼んでいません）\n\n' + block;
        if (process.env.PERSONAL_AI_DRY !== '1') {
          const completion = await client.chat.completions.create({
            model: 'gpt-5.6-luna',
            max_completion_tokens: 2000,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: q },
            ],
          });
          answer = completion.choices[0]?.message?.content?.trim() ?? '（回答なし）';
        }
        rows.push(`### ${p.label}\n- 個人ブロックの詳細：${detail ? 'あり' : 'なし'} / 担当プロジェクト：${projects.join('、') || 'なし'}\n\n${answer}\n`);
        summary.push(`${q} | ${p.key} | detail=${detail} | projects=${projects.length}`);
      }
    }

    const outDir = path.join(process.cwd(), 'eval', 'personal-ai-compare');
    fs.writeFileSync(path.join(outDir, 'results.md'), `# 立場別の実AI回答比較（架空データ）\n\n${rows.join('\n')}\n`, 'utf8');
    fs.writeFileSync(path.join(outDir, 'summary.txt'), summary.join('\n') + '\n', 'utf8');
    expect(summary.length).toBe(QUESTIONS.length * PERSONAS.length);
  });
});
