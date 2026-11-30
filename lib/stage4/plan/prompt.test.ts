import { COMMERCIAL_INPUT } from '@/eval/plan/fixtures/commercial';
import { buildPlanContext } from './context';
import { buildExecutionPlanPrompt } from './prompt';
import { buildPlanSource } from './source';

const { source, scope } = buildPlanSource(COMMERCIAL_INPUT);
const prompt = buildExecutionPlanPrompt(buildPlanContext(source, scope));

describe('プロンプト（KPI・財務・実施事項・部門間連携）', () => {
  it('目標が未設定のSTAGE3 KPIは、単位を付けず「未設定」と書く（未設定%にしない）', () => {
    const raw = JSON.parse(JSON.stringify(COMMERCIAL_INPUT));
    raw.strategy.departments[0].projects[0].okrsV2[0].target = null;
    const s = buildPlanSource(raw);
    const p = buildExecutionPlanPrompt(buildPlanContext(s.source, s.scope));
    expect(p).toContain('改装提案を出した商業施設数／目標 未設定／期限');
    expect(p).not.toContain('未設定件');
  });

  it('出力例は未設定の目標を 0 ではなく null で示す', () => {
    expect(prompt).not.toContain('"target": 0');
    expect(prompt).toContain('"target": null');
  });

  it('効果の型は事業内容で選び、売上の前提を仮置きしない（コスト削減・生産性改善型を扱う）', () => {
    expect(prompt).toContain('コスト削減・生産性改善型');
    expect(prompt).toContain('kind COST_REDUCTION');
    expect(prompt).not.toContain('仮の算定条件（MEETINGS');
  });

  it('実施事項は「集める・試す・測る」だけの抽象表現にせず、部門間の連携を役割か実施事項に反映する', () => {
    expect(prompt).toContain('「集める」「試す」「測る」だけの抽象的な行動にしない');
    expect(prompt).toContain('部門間の連携事項（S3-COLLAB）は、役割（section5.roles）か実施事項に反映する');
  });
});

describe('プロンプト v2（活動と成果・契約・簡潔さ）', () => {
  it('活動と成果を混同しない原則を、例とともに含む', () => {
    expect(prompt).toContain('活動を実施することは目的ではない');
    expect(prompt).toContain('会議を行うことは目的ではない');
    expect(prompt).toContain('記録すること自体は改善ではない');
    expect(prompt).toContain('提案件数を増やすだけでは受注は増えない');
    expect(prompt).toContain('研修を実施するだけでは社員の成果は高まらない');
  });

  it('行動ごとに、障害・検証・変化・測る指標・価値への接続の5点を求める', () => {
    for (const k of ['何が成果を妨げているか', 'その原因を、どう検証するか', 'どの行動によって、状況を変えるか', '何を測れば改善したと判断できるか', 'なぜその改善が、顧客価値や業績につながるか']) {
      expect(prompt).toContain(k);
    }
    expect(prompt).toContain('"mechanism"');
    expect(prompt).toContain('"obstacles"');
  });

  it('根拠のない原因は仮説とし、検証の行動を添えるよう求める', () => {
    expect(prompt).toContain('根拠がない原因は、basis を HYPOTHESIS として示し、検証の行動（verifyBy）を必ず添える');
  });

  it('活動の指標を成果のKPIにしないよう求める', () => {
    expect(prompt).toContain('活動の指標（会議の開催回数、研修の受講数、記録件数など）を、成果のKPI');
  });

  it('確認事項は実行前の重要事項を最大3件に絞り、行動は原則3〜5件とする', () => {
    expect(prompt).toContain('BEFORE_START のものは、実行前に確認する重要事項で、最大3件');
    expect(prompt).toContain('原則3〜5件');
    expect(prompt).toContain('省くのは重複だけ');
  });

  it('財務の入力は配列（role・unit・basis・confirmState）で、算定式に入らない項目は FREE にする', () => {
    expect(prompt).toContain('inputs は配列');
    expect(prompt).toContain('method を "FREE"');
    expect(prompt).toContain('CONVERSION_RATE');
    expect(prompt).toContain('金額（円）そのものは書かない');
  });

  it('利用者の確認済み（USER_CONFIRMED）は、AIが書かないことを明記する', () => {
    expect(prompt).toContain('USER_CONFIRMED は書かない（確認は利用者だけが行う）');
  });

  it('参照IDは角括弧なしで一覧され、説明文では角括弧を付けないよう求める', () => {
    expect(prompt).toContain('- S2-CORE｜');
    expect(prompt).not.toMatch(/- \[S\d/);
    expect(prompt).toContain('角括弧や説明は付けない');
  });

  it('活動と成果の例（作業時間の削減率は成果、記録件数は活動）をプロンプトに含む', () => {
    expect(prompt).toContain('計測・記録に必要な作業時間の削減率');
  });
});

describe('プロンプト v3（文章表現：章ごとの役割と、社員が動ける文）', () => {
  it('「〜された状態に変える」「〜できる状態にする」を使わず、「〜する」で書くよう求める', () => {
    expect(prompt).toContain('「〜された状態に変える」「〜できる状態にする」は使わない');
    expect(prompt).toContain('誰が何をするかを「〜する」で書き');
  });

  it('1文を長くしない（目安60文字）と、文字数の目安で生成を失敗させないことを明記する', () => {
    expect(prompt).toContain('1文を長くしない（目安は1文60文字程度）');
    expect(prompt).toContain('文字数は目安であり、超えても生成が失敗する扱いにはしない');
  });

  it('第1章の項目ごとの役割（取り組む理由・現状・目指す状態・戦略上の位置づけ）を示す', () => {
    expect(prompt).toContain('problemCause（取り組む理由）：なぜ今取り組むのか');
    expect(prompt).toContain('customerProblem（現状・解決する顧客の課題）');
    expect(prompt).toContain('goalState（目指す状態）');
    expect(prompt).toContain('ourValue（戦略上の位置づけ）');
  });

  it('第3章は、実施事項名を短く、実施内容を「〜する」の行動文、完了条件を確認できる事実で書くよう求める', () => {
    expect(prompt).toContain('title：何を行うかを端的に示す名称（目安40文字程度）');
    expect(prompt).toContain('stateChange（主な実施内容）：具体的に何をするかを「〜する」の行動文で書く');
    expect(prompt).toContain('exitCondition（完了条件）：何を確認できれば完了かを、確認できる事実で「〜していること」の形に書く');
    expect(prompt).toContain('deliverable（成果物）');
  });

  it('KPI名称は短くし、単位・期間・条件は unit と measurement に分ける（STAGE3入力KPIは言い換えない）', () => {
    expect(prompt).toContain('追加KPIの label は、指標の意味が分かる短い名称にする（目安25文字程度）');
    expect(prompt).toContain('単位・期間・条件は unit と measurement に書き');
    expect(prompt).toContain('STAGE3入力KPIの名称・目標・期限・担当は、短くしても言い換えない');
  });

  it('客観的な成果と自社の業績を区別し、リスクと対策を分けて書くよう求める', () => {
    expect(prompt).toContain('誰にとっての成果かが分かるように分けて書く');
    expect(prompt).toContain('risk は「起きると困ること」（事象）、countermeasure は「取る対策」（行動文）');
    expect(prompt).toContain('規制・法令・安全上の確認事項と重要なリスクは、文章を短くしても削らない');
  });

  it('財務の説明は簡潔にしても、計算条件・数値・根拠・不確実性を省かないよう求める', () => {
    expect(prompt).toContain('計算条件・数値・根拠・不確実性（仮説か、未確認か）は省略しない');
  });

  it('title に厳格な文字数上限（80文字以内）を残さない', () => {
    expect(prompt).not.toContain('80文字以内');
  });
});
