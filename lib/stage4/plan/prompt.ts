import { PLAN_ENGINE_PRINCIPLES, renderPrinciples } from '@/lib/judgmentPrinciples';
import { protectedKpisOf } from './assemble';
import type { PlanContext } from './context';
import { addMonths, PROVISIONAL_MAX_MONTHS, PROVISIONAL_MIN_MONTHS } from './period';
import type { PlanIssue } from './types';

/** 活動と成果を区別するための判断原則（プロンプトの先頭に置く） */
export const ACTIVITY_VS_OUTCOME_RULES = `## 活動と成果を混同しない（最重要）
- 活動を実施することは目的ではない。会議・研修・記録・提案件数・訪問件数などは、それ自体では成果ではない。
- 次の例のように、活動が成果につながるメカニズムを説明できない行動は書かない：
  - 会議を行うことは目的ではない → 会議で何の判断を変え、どの障害を取り除くかを書く
  - 記録すること自体は改善ではない → 記録した情報で、どの判断・作業がどう変わるかを書く
  - 提案件数を増やすだけでは受注は増えない → 提案の質（顧客の課題との一致、決裁者への到達）と受注率の関係を書く
  - 研修を実施するだけでは社員の成果は高まらない → 研修後に、どの業務のどの行動が変わるかを書く
- 各行動について、次の5点を分かるように書く（mechanism）：
  1. 何が成果を妨げているか（section1.obstacles のどれに対応するか）
  2. その原因を、どう検証するか（obstacles の verifyBy）
  3. どの行動によって、状況を変えるか（actions の title と stateChange）
  4. 何を測れば改善したと判断できるか（supportsKpiKeys で結びつく KPI）
  5. なぜその改善が、顧客価値や業績につながるか（whyItMatters）
  mechanism に入れるのは obstacleRefs・stateChange・whyItMatters の3項目だけ。verifyBy は mechanism に書かない（原因の検証方法は section1.obstacles の verifyBy に書く）。
- 根拠がない原因は、basis を HYPOTHESIS として示し、検証の行動（verifyBy）を必ず添える。
- 活動の指標（会議の開催回数、研修の受講数、記録件数など）を、成果のKPI（COMPANY_RESULT・CUSTOMER_OUTCOME）として書かない。使うなら LEADING（先行指標）として、成果への道筋を mechanism で示す。
- 成果の指標の例：「計測・記録に必要な作業時間の削減率」「試験導入先の負担軽減を確認できた医療機関数」。活動の語（記録・会議など）が含まれていても、状態の変化を測っていれば成果である。`;

/** 制約の取り込み、KPIと行動の時系列・因果、重複の防止、根拠のある提案 */
export const CONSTRAINT_AND_LINK_RULES = `## 重要な制約（規制・安全・資金）を落とさない
- 入力の脅威（S2-SWOT-T）・弱み（S2-SWOT-W）・すり合わせ論点（S3-RISK-*）に、規制・法令・安全・資金・投資回収の制約があれば、必ず1か所以上に反映する。反映先は、障害（section1.obstacles）、リスク（section5.risks）、確認事項（verificationItems）のいずれか。
- 規制や法令の適用有無は、AIが決めつけない。「適用の有無と必要な手続きを確認する」という事実確認として書く。根拠がなければ basis を HYPOTHESIS にし、検証の行動（verifyBy）を添える。
- 資金の制約（投資余力、回収期間）は、財務項目の前提（freeNote・sourceNote）か確認事項に書く。

## KPIと行動の時系列・因果
- 「合意」「決定」「承認」「採用」を測るKPIは、その前提になる行動（条件整理・提案・設計など）で支える。「実施」「導入」「完了」の行動は、その結果を測るKPI（成果）にのみ紐づける。
- 行動がKPIを支えるなら、KPIの期限はその行動の期限以降にする。行動より前の期限のKPIを書かない。
- 他部門のKPI（入力の「他部門の施策」・S3-OTHER-*）は、この計画の追加KPIに入れない。確定KPIを含め、他部門の指標を変更・追加しない。関連がある場合は、verificationItems に「○○部の指標と連携する」として書き、その根拠（S3-OTHER-*）を sourceRefs に入れる。
- 記録・算出・分類・会議・研修の実施や完了は、成果のKPIにしない。途中の確認に使うなら LEADING とし、どの成果（不良率、廃棄量など）を動かすかを mechanism に書く。
- 顧客に選ばれる理由（whyChosen）は、それを試す行動の変化（mechanism.stateChange）と対応させる。

## 重複を作らない
- 同じ内容を測るKPIは作らない。確定KPI、または他の追加KPIと、測るものと目標値が同じなら重複。
- 同じ内容の確認事項を2回書かない。特に、責任者の決定は section5.responsible の確認として1回だけ書き、verificationItems には別の内容（費用、期間、評価方法、データの定義など）を書く。

## 根拠がある場合の提案（根拠が無ければ書かない）
- 追加KPIの目標値：入力の数値や既存KPIから推定できる場合のみ、targetBasis を AI_PROVISIONAL にして仮の目標値を書く。根拠が無ければ target を null にする。
- 責任者：入力の担当候補（次の一覧）から、プロジェクトの担当・確定KPIの担当に当たる人を responsible.name に入れ、basis を PROPOSAL、note を「候補（仮）。実行前に確定が必要」にする。候補が無ければ null。`;

export const ACTION_AND_VALUE_CHAIN_RULES = `## 実施事項の書き方（具体性）
- title は、実施事項名として端的に書く（何を行うかが分かる短い名称。目安40文字程度）。対象と作業が分かればよく、条件や理由は主な実施内容（stateChange）に書く。「整理する」「検討する」「確認する」の語だけで終わらせない（例：「改装事例3件の売上比較表の作成」）。
- title は目安40文字程度にする（長くなる場合は、対象と作業を残して短くする）。
- 行動は、入力のプロジェクトと部門の業務（対象の作業・件数・時間・費用・誤りなどの指標）に即して書く。「集める」「試す」「測る」だけの抽象的な行動にしない（例：「配達ルートごとの件数と作業時間を一覧にし、区分別に比べる」）。業務の数値（目標・実績）が入力に無い場合は創作せず、集める項目を verificationItems に書く。
- 部門間の連携事項（S3-COLLAB）は、役割（section5.roles）か実施事項に反映する。誰と何を共通化・実施するかを、相手部門の名前と内容で書く。
- deliverable は、この行動で残る成果物を書く（文書・試作仕様書・見積書・評価結果表など）。成果物が無い行動は書かない。
- exitCondition は、次の工程へ進む判断条件を数値・状態で書く（例：「試作の評価で、基準の不良率を下回った件数が3件以上」）。判断条件が書けない行動は、行動を分けるか、確認事項にする。

## 収益化までの段階（valueStage）
- 有償用途開発の場合、収益化は次の順に進む：ORDER_INTENT（発注意思の確認）→ PAID_CONTRACT（有償契約）→ VALIDATION（試作・検証）→ MASS_PRODUCTION_DECISION（量産移行判断）→ MASS_ORDER（量産受注）。
- 各行動に、その行動が進める段階を1つ書く。行動の order の順で段階が前に戻らないようにする（例：有償契約の後に発注意思の確認を置かない）。
- 段階をつなぐ中間成果（例：発注意思の確認書、有償契約の締結、試作評価の結果）は、実施事項の deliverable または確認事項（verificationItems）として示す。
- valueStage が PAID_CONTRACT（有償契約）の行動は、exitCondition に、発注書・契約書・注文書など正式な有償契約の成立を確認できる根拠を書く。顧客の意思確認、条件の確認、合意の記録だけでは、有償契約に到達したとはしない。
- 中間成果を新しいKPIとして増やさない。STAGE3入力KPIは変えず、必要な中間成果は実施事項と確認事項で扱う。`;

/** 文章表現：章ごとに役割を分け、社員が読んでそのまま動ける文にする（データ構造は変えない） */
export const WRITING_STYLE_RULES = `## 文章の書き方（社員が読んで、そのまま動ける文にする）
- 結論を先に書く。1項目は1〜2文にし、1文を長くしない（目安は1文60文字程度）。文字数は目安であり、超えても生成が失敗する扱いにはしない。
- 「〜された状態に変える」「〜できる状態にする」は使わない。誰が何をするかを「〜する」で書き、変化は結果として短く添える。
- 「推進する」「強化する」「最適化する」などの抽象語は、対象と作業の言葉に置き換える。
- 同じ内容を複数の項目に書かない（目的・背景・実施内容・完了条件で繰り返さない）。
- 担当者や役割は、部門名と役割だけの短い言葉で書く（例：「営業部・提案担当」）。

### 第1章（目的・背景）：項目ごとに役割を分ける
- problemCause（取り組む理由）：なぜ今取り組むのか。原因と、放置した場合の影響を1〜2文で書く。
- customerProblem（現状・解決する顧客の課題）：今の状況と、解決すべき顧客の課題を1〜2文で書く。
- goalState（目指す状態）：実現したい成果を1〜2文で書く。
- ourValue（戦略上の位置づけ）：自社が提供する価値と、全社・部門戦略の中でこのプロジェクトが担う役割を1〜2文で書く。
- 他の項目と同じ説明を繰り返さない。

### 第2章（目標・期待成果）
- customerOutcome（顧客にとっての成果）と companyResult（自社にとっての成果）は、誰にとっての成果かが分かるように分けて書く。
- 追加KPIの label は、指標の意味が分かる短い名称にする（目安25文字程度）。単位・期間・条件は unit と measurement に書き、名称に詰め込まない。
- STAGE3入力KPIの名称・目標・期限・担当は、短くしても言い換えない（上の入力どおり）。

### 第3章（具体的な実施事項）：最も重視する
- title：何を行うかを端的に示す名称（目安40文字程度）。例：「取引先との成果条件の合意」「配送ルート別の作業時間の集計」。
- stateChange（主な実施内容）：具体的に何をするかを「〜する」の行動文で書く。その行動で何がどう変わるかは、文末に短く添える。例：「受注前に、対象範囲、比較条件、成果指標、測定期間、データの定義と取得方法を取引先と合意する。」
- ownerRole（担当者）：必須の文字列。1〜40文字で、部門名と役割だけを書く（例：「営業部・提案担当」）。空文字、null、省略は不可。
- deliverable（成果物）：作成・取得する文書やデータの名称を書く（例：「成果条件合意書」）。
- exitCondition（完了条件）：何を確認できれば完了かを、確認できる事実で「〜していること」の形に書く（例：「上記の条件について、取引先との文書による合意が完了していること」）。
- 1つの行動の中で、title・stateChange・exitCondition の内容を繰り返さない（title は名称、stateChange は行動、exitCondition は完了の確認）。

### 第4章（推進体制）
- roles の role は、その部門が担う役割を短く具体的に書く（例：「配送データの取得と提供」）。第3章の実施内容の文章をそのまま写さない。

### 第5章（財務効果・必要投資額）
- 説明は簡潔にする。ただし、計算条件・数値・根拠・不確実性（仮説か、未確認か）は省略しない。freeNote・sourceNote は、何を・どの数値で・どう計算し・何が未確認かの順に書く。

### 第6章（実行前の確認・リスク）
- risk は「起きると困ること」（事象）、countermeasure は「取る対策」（行動文）として分けて書く。同じ文を両方に使わない。
- 規制・法令・安全上の確認事項と重要なリスクは、文章を短くしても削らない。`;

export const OUTPUT_SHAPE = `{
  "provisionalPeriod": null,
  "section1": {
    "customerProblem": { "text": "顧客が解決したい課題", "basis": "STAGE_DATA", "sourceRefs": [] },
    "problemCause": { "text": "課題が起きる理由", "basis": "DERIVED", "sourceRefs": [] },
    "ourValue": { "text": "自社が提供する価値", "basis": "STAGE_DATA", "sourceRefs": [] },
    "whyChosen": { "text": "この戦略を選ぶ理由", "basis": "PROPOSAL", "sourceRefs": [] },
    "customerOutcome": { "text": "顧客に起きる成果", "basis": "PROPOSAL", "sourceRefs": [] },
    "companyResult": { "text": "自社に起きる成果", "basis": "PROPOSAL", "sourceRefs": [] },
    "goalState": { "text": "目指す成果", "basis": "PROPOSAL", "sourceRefs": [] },
    "obstacles": [
      { "text": "成果を妨げる要因", "basis": "HYPOTHESIS", "verifyBy": "要因を確かめる方法", "sourceRefs": [] }
    ]
  },
  "section2": { "actions": [
    {
      "order": 1, "title": "顧客課題と提案条件を確認する", "ownerRole": "営業部・提案担当", "dueYm": "2027-01", "dependsOn": [], "basis": "PROPOSAL", "sourceRefs": [],
      "supportsKpiKeys": [],
      "mechanism": { "obstacleRefs": [1], "stateChange": "課題の原因を確認できる", "whyItMatters": "原因に合う対応を選べる" },
      "deliverable": "顧客課題の確認記録",
      "exitCondition": "記録に課題と原因が整理されていること",
      "valueStage": "VALIDATION"
    }
  ] },
  "section3": {
    "kpis": [
      { "key": "A1", "kind": "LEADING", "label": "顧客課題の確認件数", "target": null, "unit": "件", "targetBasis": null, "due": "2027-01", "owner": null, "measurement": "確認記録の件数を数える", "supportsActionOrders": [1] }
    ],
    "stage3Review": []
  },
  "section4": { "financeItems": [
    {
      "key": "F1", "label": "試験費用の確認", "kind": "COST_INCREASE",
      "method": "FREE",
      "inputs": [
        { "role": "OTHER", "label": "試験費用", "value": null, "unit": "円", "basis": "UNCONFIRMED", "confirmState": "UNCONFIRMED", "sourceRefs": [] }
      ],
      "amountBasis": "TOTAL", "startYm": "2027-01", "endYm": null,
      "sourceNote": "実額は見積後に確認する", "basedOnKpiKeys": [], "freeNote": "見積が未確認のため金額を算定しない"
    }
  ] },
  "section5": {
    "responsible": { "name": null, "basis": "UNCONFIRMED", "note": null },
    "roles": [ { "unit": "営業部", "role": "顧客課題の確認", "actionOrders": [1] } ],
    "budget": null,
    "risks": [ { "risk": "費用が想定を超える", "countermeasure": "実施前に見積を確認する", "confirmBy": "2027-01", "basis": "HYPOTHESIS", "sourceRefs": [] } ],
    "preconditions": []
  },
  "verificationItems": [
    { "item": "試験費用の見積を確認する", "priority": "DETAIL", "confirmBy": "2027-01", "sourceRefs": [] }
  ]
}`;

const FINANCE_RULES = `## 財務入力（section4）
- inputs は配列。各入力は role・label・value・unit・basis・confirmState・sourceRefs を持つ。
- role は次のいずれか：MEETINGS, WIN_RATE, AVG_DEAL, QUANTITY, UNIT_PRICE, DIRECT_AMOUNT, YIELD_RATE, COST_RATE, CONVERSION_RATE, RETENTION_RATE, OTHER。
- 方式（method）と役割の対応：
  - FUNNEL：MEETINGS・WIN_RATE・AVG_DEAL（売上増加のみ）
  - QUANTITY_UNIT_PRICE：QUANTITY・UNIT_PRICE
  - DIRECT_AMOUNT：DIRECT_AMOUNT
- 上の方式に当てはまらない項目（歩留まり、原価率、回収期間、投資額など）は method を "FREE" にし、freeNote に算定の考え方と、金額を作れない理由（不足している入力）を書く。FREE の項目は金額を作らず、入力を保持する。
- 数量と単価で表せる効果（例：導入件数 × 有償化の割合 × 単価）は、方式 QUANTITY_UNIT_PRICE を選び、根拠のある仮定の値（単価・数量）は basis HYPOTHESIS で value に入れる。仮定は仮説であり、確定値ではない。
- 効果の型は、入力の事業内容で選ぶ（kind と method の組で表す）。
  - 新規売上・顧客獲得型：売上の前提（対象の顧客数・受注率・平均受注額）が入力にある場合だけ、kind REVENUE_UP、方式 FUNNEL を使う。入力に無い売上の前提は仮置きしない。
  - コスト削減・生産性改善型（作業時間・人件費・車両費・追加費用など）：kind COST_REDUCTION とし、方式 QUANTITY_UNIT_PRICE（数量 × 単価）か DIRECT_AMOUNT を使う。削減量や単価は、入力にあれば STAGE_DATA、無ければ basis HYPOTHESIS か UNCONFIRMED にする。
  - 既存事業の採算改善型：売上と原価のどちらを改善するかを freeNote に書き、その効果を表せる式を選ぶ。式に入らない項目は method を FREE にする。
  - 数値効果がまだ算定できない型：金額を作らず、kind を NOT_FINANCIAL、方式を FREE にし、freeNote に不足しているデータを書く。
- 業務の作業量や費用を下げる改善（例：配達や作業の効率化）は、新規売上型にせず、コスト削減・生産性改善型か算定できない型にする。
- 方式が FREE の項目も、算定式に必要なデータ（数量・単価・原価・受注率・利益率など）を inputs に label 付きで列挙する。値が不明なら value を null、basis と confirmState を UNCONFIRMED にする。freeNote には、算定式（例：利益 = 売上 − 原価）と、不足しているデータを分けて書く。
- 役割は、1つの項目の中で同じ役割を2回使わない（OTHER は除く）。DIRECT_AMOUNT は金額の入力を1つだけ使い、それ以外の金額（直接原価・試作費など）は OTHER にして label に具体名を書く。
- 役割の選び方：利益率・原価率は COST_RATE、受注率は CONVERSION_RATE（または WIN_RATE）、歩留まりは YIELD_RATE、それ以外（投資額、回収期間、固定費など）は OTHER とし、label と unit に具体名と単位を書く（例：label「案件別の直接原価」、unit「円/件」）。
- 限界利益・粗利は、売上増加でも費用増加でもない。投資回収・回収期間・回収見込みも、売上増加・費用増加ではない。これらの項目の kind は NOT_FINANCIAL にし、method は FREE にする。freeNote に、算定に必要な入力（売上・直接原価・投資額・回収期間など）と、確認が必要な点を書く。これらは財務効果として反映せず、確認事項として残す。
- kind が NOT_FINANCIAL の項目は、金額を作らない（value は null のままにする）。
- 算定に使う入力の value は、入力情報から確認できる場合だけ数値。推定しかできないものは basis を HYPOTHESIS にして数値を書いてよい。根拠が無い場合は value を null、basis を UNCONFIRMED、confirmState を UNCONFIRMED にする。
- STAGE2の全社業績目標（S2-TARGET）は、プロジェクトの目的・寄与を考える文脈として使う。全社目標との差額を個別プロジェクトへ機械的に割り振らず、このプロジェクト自身の因果関係と根拠がある場合だけ、寄与の仮説を section4 に記載する。仮説値は必ず HYPOTHESIS / AI_PROPOSED とし、確定効果として扱わない。
- プロジェクトの因果関係に沿う数値入力を作れない場合も、財務効果を空欄扱いにせず NOT_FINANCIAL または FREE の項目にし、不足データ・次に確認する項目を明示する。
- 金額（円）そのものは書かない。エンジンが入力から計算する。
- confirmState は UNCONFIRMED（根拠なし）か AI_PROPOSED（AIの提案）だけを書く。USER_CONFIRMED は書かない（確認は利用者だけが行う）。
- 顧客の売上増加と、自社の売上増加を混同しない。顧客の売上の変化は CUSTOMER_OUTCOME の KPI で示し、財務項目の根拠にしない。`;

const START_ORDER_RULE = (ctx: PlanContext) =>
  `- 開始前の確認事項（verificationItems の priority が BEFORE_START）の confirmBy は、開始月 ${ctx.startYm} 以前にする。開始月より後に必要な確認は priority を DETAIL にする。
- 最初の行動（order 1）の期限は、開始月 ${ctx.startYm} 以降にする。`;

function periodSection(ctx: PlanContext): string {
  if (ctx.endYm !== null) {
    return `- 計画期間：${ctx.startYm} 〜 ${ctx.endYm}（根拠：入力情報の期限）
- すべての dueYm・due・confirmBy・startYm・endYm はこの範囲内。
- provisionalPeriod は必ず null（期間の根拠があるため、仮期間を書かない）。
${START_ORDER_RULE(ctx)}`;
  }
  const lo = addMonths(ctx.startYm, PROVISIONAL_MIN_MONTHS - 1);
  const hi = addMonths(ctx.startYm, PROVISIONAL_MAX_MONTHS - 1);
  return `- 入力情報に計画期間の根拠が無い。provisionalPeriod に { "endYm": "YYYY-MM", "reason": "理由" } を書く（endYm は ${lo} 〜 ${hi} の範囲）。
- 開始は ${ctx.startYm}。すべての dueYm・due・confirmBy・startYm・endYm は、開始から仮の終了までの範囲内。
${START_ORDER_RULE(ctx)}`;
}

export function buildExecutionPlanPrompt(ctx: PlanContext): string {
  const sourceLines = ctx.sources.map((s) => `- ${s.ref}｜${s.stage}・${s.role}・${s.label}：${s.text}`);
  const protectedLines = protectedKpisOf(ctx).map(
    (k) => `- ${k.key}（stage3KpiId: ${k.stage3KpiId}）：${k.label}／目標 ${k.target == null ? '未設定' : `${k.target}${k.unit}`}／期限 ${k.due ?? '未設定'}／担当 ${k.owner ?? '未設定'}`
  );
  const ownerLine = ctx.ownerCandidates.length
    ? ctx.ownerCandidates.join('、')
    : '（候補なし。responsible.name と担当欄は必ず null）';

  return `あなたは経営の実行計画を作る補助役です。以下の【入力情報】にある内容だけを根拠にしてください。入力にない事実・数値・人名を書いてはいけません。

${ACTIVITY_VS_OUTCOME_RULES}

${CONSTRAINT_AND_LINK_RULES}

${ACTION_AND_VALUE_CHAIN_RULES}

${WRITING_STYLE_RULES}

## 判断原則
${renderPrinciples(PLAN_ENGINE_PRINCIPLES)}

- 既存の戦略を無批判に肯定せず、実行可能性に疑問があれば verificationItems に確認事項として書く。ただし計画全体を警告だらけにせず、具体的な行動を優先する。
- ユーザーへの質問は書かない。確認が必要なことは verificationItems にまとめる。

## 確認事項と行動の量（現場社員が読むことを前提とする）
- verificationItems の priority が BEFORE_START のものは、実行前に確認する重要事項で、最大3件。残りは DETAIL。
- 主要な行動（actions）は原則3〜5件。必要な場合のみ増やす（8件まで）。
- 障害（obstacles）は、成果を妨げる重要なものを漏らさず書く（8件まで）。件数を減らすために、規制・安全・資金の制約や重大な事業上の制約を省かない。
- 簡潔にするために、戦略との関係や重要な実行条件を省略しない。省くのは重複だけ。

## 入力情報（sourceRefs には、この表の ID だけを書く。例：S2-CORE。角括弧や説明は付けない）
${sourceLines.join('\n')}
- 利用可能な参照IDは、上の一覧の ID だけ（${ctx.sources.map((s) => s.ref).join('、')}）。一覧にないIDは、似た形のIDでも推測・生成して書かない。
- 一覧のどのIDも主張を支えない場合は、basis を HYPOTHESIS か PROPOSAL にし、sourceRefs を空にする（根拠のある形を装わない）。

## STAGE3入力KPI（S キー・プログラムが保持。出力しない）
正式な承認の記録がないKPIは「確定」とは扱わない。内容・目標値・期限・担当は変えられない。
${protectedLines.length ? protectedLines.join('\n') : '（なし）'}
- STAGE3入力KPIは出力に含めない。行動や財務の根拠として参照するときは S キーを使う（supportsKpiKeys・basedOnKpiKeys）。
- STAGE3入力KPIの内容・目標値・期限・担当は変えられない。戦略との矛盾に気づいた場合は、section3.stage3Review に stage3KpiId と concern を書く（変更はしない）。
- 追加KPI（kpis）は A1, A2 … のキーで書く。AI提案・未確認として書き、「確定」「確認済み」とは書かない（targetBasis は AI_PROVISIONAL か null）。STAGE3入力KPIと同じ内容や名前にしない。他部門のKPIと同じものも作らない。
- 追加KPIの目標値は targetBasis を "AI_PROVISIONAL" にする（確認済みとして扱わない）。
- 必要な先行KPI（LEADING）のみ追加する。活動の回数を成果KPIの代わりにしない。

## 計画の期間
${periodSection(ctx)}
- 行動は order を 1 から連番にし、dependsOn には先行する order のみを書く。先行行動の期限は後続以前にする。
- 追加KPIの期限は、supportsActionOrders に挙げたすべての行動のうち、最も遅い期限と同じ月か、それ以降の月にする。

## 担当者・予算
- 担当者名は次の候補からのみ選ぶ、または null：${ownerLine}
- 候補にない人名を書かない。候補を選んだ場合は basis を PROPOSAL にし、note に「候補（仮）。実行前に確定が必要」と書く。確認できない担当は name を null、basis を UNCONFIRMED にし、note に確認の内容を書く。
- budget は必ず null（予算は入力にない）。

## 顧客成果と自社の業績
- 顧客の成果（customerOutcome・CUSTOMER_OUTCOME の KPI）と自社の業績（companyResult・COMPANY_RESULT の KPI）を分けて書く。
- CUSTOMER_OUTCOME の KPI は、財務項目の basedOnKpiKeys に含めない。

${FINANCE_RULES}

## basis（根拠区分）
- STAGE_DATA：入力情報の内容をそのまま使った（sourceRefs 必須）
- DERIVED：入力情報の数値から計算した（sourceRefs 必須）
- HYPOTHESIS：AIの仮説（確認が必要）
- PROPOSAL：AIの提案（行動や目標の案）
- UNCONFIRMED：根拠が無く、値は null

## 出力
JSON だけを出力する。説明やコメントは書かない。次の形に従う（値は例示）。形にないキーは、どの階層にも追加しない。
${OUTPUT_SHAPE}`;
}
/** 参照IDの誤りだけを直す依頼（1回だけ使う）。指摘された箇所・使ってよいIDと根拠・守ることを明示する */
export function buildReferenceRepairPrompt(args: { original: string; issues: PlanIssue[]; sources: PlanContext['sources'] }): string {
  const sourceLines = args.sources.map((s) => `- ${s.ref}｜${s.stage}・${s.role}・${s.label}：${s.text}`);
  const issueLines = args.issues.map((i) => `- ${i.path}：${i.message}`);
  return `先ほどの実行計画の出力に、入力にない参照ID（sourceRefs）が含まれていたため、検証で不合格になりました。以下の【元の出力】のうち、指摘された箇所だけを直してください。

## 指摘された箇所
${issueLines.join('\n')}

## 使ってよい参照ID（この一覧にあるIDだけを sourceRefs に書く）
${sourceLines.join('\n')}

## 直し方（厳守）
- 指摘された箇所以外（文章・KPI・数値・実施事項・担当）は変えない。
- 存在しないIDを、別のIDに機械的に置き換えない。一覧のIDを使うときは、その内容が主張を実際に支えるかを確かめてから使う。
- どの一覧のIDも主張を支えないなら、その主張を入力に基づかない表現に直す（basis を HYPOTHESIS か UNCONFIRMED にする）。sourceRefs を消すだけで、STAGE_DATA や DERIVED のまま残さない。
- 元の出力の JSON の形（キー・階層）は変えない。
- 出力は JSON だけにする。説明やコメントは書かない。

## 元の出力
${args.original}`;
}
