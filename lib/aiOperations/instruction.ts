/* 音声・文字の指示から、既存の入力欄への「入力案」を作る（AIは呼ばない。保存もしない）。
 * 対象はSTAGE2の経営者の思い、STAGE1全社売上高、STAGE3の6問回答と作業版文章項目。
 * STAGE3 の戦略書の再生成は入力案ではなく、既存の生成処理を呼ぶ指示として扱う。 */
import { ISSUE_DESCRIPTION_MAX, ISSUE_TITLE_MAX, isDeicticTitle, isNegatedOrDeferred } from './consultOperation';
import type { StageOp } from './stage1Input';
import type { Stage2Op } from '@/lib/stage2/stage2Input';
import type { SavedStage2Op, Stage2InputPreview } from '@/lib/stage2/stage2InputChange';
import type { Stage6InputField } from './stage6Input';
import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';

export type OperationProposal =
  | {
      kind: 'stage2.input';
      pathname: string;
      companyId: string;
      strategyId: string;
      userId: string;
      revision: number;
      op: SavedStage2Op;
      preview: Stage2InputPreview;
    }
  | {
      kind: 'stage2.remove';
      pathname: '/stage2';
      companyId: string;
      strategyId: string;
      op: Extract<Stage2Op, { kind: 'target.remove' }>;
      impact: string;
    }
  | {
      kind: 'stage2.commit';
      pathname: '/stage2';
      companyId: string;
      strategyId: string;
      impact: string;
    }
  | {
      kind: 'stage1.op';
      pathname: '/stage1';
      companyId: string;
      strategyId: string;
      op: Extract<StageOp, { kind: 'finance' | 'profile' }>;
    }
  | {
      kind: 'stage1.remove';
      pathname: '/stage1';
      companyId: string;
      strategyId: string;
      op: Extract<StageOp, { kind: 'segment.remove' | 'issue.remove' }>;
      impact: string;
    }
  | {
      kind: 'stage2.ceoIntent';
      pathname: '/stage2';
      companyId: string;
      strategyId: string;
      before: string;
      addition: string;
    }
  | {
      kind: 'stage1.revenue';
      pathname: '/stage1';
      companyId: string;
      strategyId: string;
      year: number;
      beforeYen: number | null;
      afterYen: number;
    }
  | {
      kind: 'stage1.issue';
      pathname: '/stage1';
      companyId: string;
      strategyId: string;
      beforeTitles: string[];
      title: string;
      description: string;
    }
  | {
      kind: 'stage3.question';
      pathname: '/cascade';
      companyId: string;
      strategyId: string;
      departmentName: string;
      stepNumber: number;
      question: string;
      before: string;
      answer: string;
    }
  | {
      kind: 'stage3.mission';
      pathname: '/cascade';
      companyId: string;
      strategyId: string;
      expectedRevision: number;
      departmentName: string;
      departmentKey: string;
      before: string;
      after: string;
    }
  | {
      kind: 'stage3.workField';
      pathname: '/cascade';
      companyId: string;
      strategyId: string;
      expectedRevision: number;
      departmentName: string;
      departmentKey: string;
      item: 'strategicRole' | 'missionDescription' | 'currentPosition';
      itemLabel: string;
      before: string;
      after: string;
    }
  | {
      kind: 'stage3.keyIssueAdd';
      pathname: '/cascade';
      companyId: string;
      strategyId: string;
      expectedRevision: number;
      departmentName: string;
      departmentKey: string;
      before: string[];
      addition: string;
    }
  | {
      kind: 'stage3.projectField';
      candidateVersion?: number;
      pathname: '/cascade';
      companyId: string;
      strategyId: string;
      expectedRevision: number;
      departmentName: string;
      departmentKey: string;
      projectId: string;
      projectTitle: string;
      field: 'title' | 'reason' | 'hypothesis' | 'description';
      fieldLabel: string;
      before: string;
      after: string;
    }
  | {
      kind: 'stage4.plan';
      pathname: '/okr';
      companyId: string;
      strategyId: string;
      projectId: string;
      departmentName: string;
      projectTitle: string;
      /** 表示中の施策を参照して作成した提案。適用時に現在選択との一致を必須にする */
      viewedProjectId?: string;
      expectedVersion: number;
      changes: Array<{ itemId: string; label: string; before: string; after: string }>;
      edits: Record<string, string | number>;
    }
  | {
      kind: 'stage4.adopt';
      pathname: '/okr';
      companyId: string;
      strategyId: string;
      projectId: string;
      departmentName: string;
      projectTitle: string;
      viewedProjectId?: string;
      expectedVersion: number;
    }
  | {
      kind: 'stage5.kr';
      pathname: '/execution';
      companyId: string;
      strategyId: string;
      projectId: string;
      departmentName: string;
      projectTitle: string;
      krId: string;
      krLabel: string;
      unit: string;
      asOf: string;
      value: number;
      beforeKey: string;
      beforeValue: number | null;
      beforeAsOf: string | null;
    }
  | {
      kind: 'stage5.financeActual';
      pathname: '/execution';
      companyId: string;
      strategyId: string;
      projectId: string;
      projectTitle: string;
      departmentName: string;
      itemKey: string;
      itemLabel: string;
      ym: string;
      amountYen: number;
      beforeKey: string;
      beforeAmountYen: number | null;
      grossMarginPct?: number;
      beforeGrossMarginPct?: number | null;
      additionalSgaYen?: number;
      beforeAdditionalSgaYen?: number | null;
      additionalCost?: { amountYen: number; beforeAmountYen: number | null; beforeKey: string; note?: string };
      note?: string;
    }
  | {
      kind: 'stage5.progressComment';
      pathname: '/execution';
      companyId: string;
      strategyId: string;
      projectId: string;
      projectTitle: string;
      departmentName: string;
      actionKey: string;
      actionNo: number;
      actionTitle: string;
      beforeComment: string;
      afterComment: string;
    }
  | {
      kind: 'stage6.input';
      pathname: '/stage6';
      companyId: string;
      strategyId: string;
      field: Stage6InputField;
      label: string;
      savedBeforeValue?: number | null;
      beforeValue: number | null;
      value: number;
      year?: number;
    };

export type OperationContext = {
  candidateVersion?: number;
  companyId: string;
  strategyId: string;
  ceoIntent: string;
  revenueYenByYear: Record<number, number | null | undefined>;
  revision?: number;
  stage1IssueTitles?: string[];
  departments?: ReadonlyArray<{
    id?: string | number;
    name: string;
    mission?: string;
    missionDescription?: string;
    strategicRole?: string;
    currentPosition?: string;
    keyIssues?: ReadonlyArray<string>;
    projects?: ReadonlyArray<{ id?: string | number; title: string; reason?: string | null; hypothesis?: string | null; description?: string | null }>;
    steps: ReadonlyArray<{ stepNumber: number; question?: string; answer?: string }>;
  }>;
};

export type OperationInstruction =
  | { kind: 'proposal'; proposal: OperationProposal }
  | { kind: 'clarify'; message: string }
  | { kind: 'command'; departmentName: string };

const QUESTION_CUE = /[?？]|ですか|でしょうか|か？/;
const CEO_INTENT_CUE = /経営者の思い/;
const ADD_CUE = /追加|加え|入れ|足し/;
const CEO_INTENT_PATTERN = /経営者の思い[にへの][、,]?\s*(.+?)\s*(?:と|を)?\s*(?:追加|加え|入れ|足し)(?:て|ておいて|してください|して)?\s*$/;
const REVENUE_CUE = /売上/;
const COMPANY_SCOPE_CUE = /全社|会社全体/;
const YEAR_PATTERN = /(19|20)\d{2}\s*年(?:度)?/g;
const AMOUNT_PATTERN = /(\d[\d,]*(?:\.\d+)?)\s*(億|百万円|百万|万円|万|千円|千|円)/g;
const UNIT_YEN: Record<string, number> = {
  億: 1e8,
  百万円: 1e6,
  百万: 1e6,
  万円: 1e4,
  万: 1e4,
  千円: 1e3,
  千: 1e3,
  円: 1,
};
const STEP_NUMBER_WORDS: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const STAGE3_QUESTION_CUE = /6つの問い|6問|六問|問い/;
const STAGE3_ANSWER_PATTERN = /(?:番目|問目|つ目|番|問)に(.+?)(?:と|を)?\s*(?:入力|記入|書い|追加|入れ|答え)(?:て|ておいて|してください|して)?\s*$/;
const STAGE3_STEP_PATTERN = /(?:6つの問い|6問|問い)の?\s*([1-6一二三四五六])\s*(?:番目|問目|つ目|番|問)/;
const STAGE3_UNNUMBERED_PATTERN = /(?:6つの問い|6問|問い)に(.+?)(?:と|を)?\s*(?:入力|記入|書い|追加|入れ|答え)(?:て|ておいて|してください|して)?\s*$/;
const REGENERATE_CUE = /再生成/;
const STRATEGY_BOOK_CUE = /戦略書|部門戦略/;

function normalizeDigits(text: string): string {
  return text
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/，/g, ',');
}

/** 文中の金額を円に換算する。「1億6,000万円」のように続けて書かれた金額は1つにまとめる。別々の金額は別の要素になる */
export function parseYenAmounts(text: string): number[] {
  const source = normalizeDigits(text).replace(YEAR_PATTERN, ' ');
  const groups: Array<{ value: number; end: number }> = [];
  for (const m of source.matchAll(AMOUNT_PATTERN)) {
    const start = m.index ?? 0;
    const value = Number(m[1].replace(/,/g, '')) * UNIT_YEN[m[2]];
    if (!Number.isFinite(value)) continue;
    const last = groups[groups.length - 1];
    if (last && /^\s*$/.test(source.slice(last.end, start))) {
      last.value += value;
      last.end = start + m[0].length;
    } else {
      groups.push({ value, end: start + m[0].length });
    }
  }
  return groups.map((g) => Math.round(g.value));
}

function parseRevenueYear(text: string): number | null {
  const m = normalizeDigits(text).match(/((?:19|20)\d{2})\s*年/);
  return m ? Number(m[1]) : null;
}

function resolveCeoIntent(text: string, ctx: OperationContext): OperationInstruction | null {
  if (QUESTION_CUE.test(text) || !ADD_CUE.test(text)) return null;
  const m = text.trim().replace(/[。.]$/, '').match(CEO_INTENT_PATTERN);
  const addition = m?.[1]?.trim() ?? '';
  if (!addition) {
    return { kind: 'clarify', message: '追加する内容を、「〜と追加して」の形で教えてください。' };
  }
  if (ctx.ceoIntent.includes(addition)) {
    return { kind: 'clarify', message: '同じ内容がすでに「経営者の思い」にあるため、入力案は作りませんでした。' };
  }
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage2.ceoIntent',
      pathname: '/stage2',
      companyId: ctx.companyId,
      strategyId: ctx.strategyId,
      before: ctx.ceoIntent,
      addition,
    },
  };
}

function resolveRevenue(text: string, ctx: OperationContext): OperationInstruction | null {
  if (QUESTION_CUE.test(text) || !REVENUE_CUE.test(text)) return null;
  const amounts = parseYenAmounts(text);
  if (amounts.length === 0) return null;
  if (amounts.length > 1) {
    return { kind: 'clarify', message: '金額が複数あるため、入力案は作りませんでした。売上高は1つの金額で指示してください。' };
  }
  const year = parseRevenueYear(text);
  if (year === null) {
    return { kind: 'clarify', message: '対象の年度を教えてください（例：2025年度の全社売上高は1億6,000万円です）。' };
  }
  if (!COMPANY_SCOPE_CUE.test(text)) {
    return { kind: 'clarify', message: '全社の売上高ですか、事業別の売上高ですか。全社の場合は「全社売上高」と言ってください。' };
  }
  const afterYen = amounts[0];
  const beforeYen = ctx.revenueYenByYear[year] ?? null;
  if (beforeYen === afterYen) {
    return { kind: 'clarify', message: `${year}年度の全社売上高は、すでに同じ金額で登録されています。` };
  }
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage1.revenue',
      pathname: '/stage1',
      companyId: ctx.companyId,
      strategyId: ctx.strategyId,
      year,
      beforeYen,
      afterYen,
    },
  };
}

const ISSUE_CUE = /経営課題|論点/;
const ISSUE_PREFIX_PATTERN = /(?:経営課題|論点)(?:として|に|へ)[、,]?\s*[「『]?(.+?)[」』]?\s*(?:を|と)?\s*(?:追加|登録|加え|足し)(?:して|しておいて|しておいてください|してください|して下さい|ておいて)?\s*$/;
const ISSUE_SUFFIX_PATTERN = /^[「『]?(.+?)[」』]?\s*(?:を|と)?\s*(?:経営課題|論点)(?:に|へ|として)?\s*(?:追加|登録|加え|足し)(?:して|しておいて|しておいてください|してください|して下さい|ておいて)?\s*$/;
const ISSUE_HYPOTHETICAL = /もし|かも|べき|たら|ではないか|どうか|いいか|よいか|でいい|したい|してほしい|検討|考え|迷/;
const ISSUE_LIMIT = 5;

function squashed(text: string): string {
  return text.replace(/[\s　]+/g, '');
}

/** 経営課題（論点）の追加。命令の形だけを入力案にし、相談・仮定・希望は通常の相談に任せる（null） */
function resolveStage1Issue(text: string, ctx: OperationContext): OperationInstruction | null {
  if (!ISSUE_CUE.test(text) || QUESTION_CUE.test(text) || ISSUE_HYPOTHETICAL.test(text)) return null;
  if (isNegatedOrDeferred(text)) return null;
  if (parseYenAmounts(text).length > 0) return null;
  const normalized = text.trim().replace(/[。.]$/, '');
  const match = normalized.match(ISSUE_PREFIX_PATTERN) ?? normalized.match(ISSUE_SUFFIX_PATTERN);
  if (!match) return null;

  const title = (match[1] ?? '').replace(/^[\sをとにへ、,]+/, '').trim();
  // 「それを経営課題に追加して」の「それ」は、直前の文脈が無いと何を指すか決まらない。入力案にせず、相談の流れに任せる
  if (isDeicticTitle(title)) return null;
  if (!title) {
    return { kind: 'clarify', message: '追加する経営課題の内容を、「経営課題として〇〇を追加して」の形で教えてください。' };
  }
  if (title.length > ISSUE_TITLE_MAX) {
    return { kind: 'clarify', message: `経営課題は${ISSUE_TITLE_MAX}字以内で指示してください。` };
  }
  return issueProposalOf(title, '', ctx);
}

/** 経営課題の入力案を作る（題名・説明文・上限・重複を確かめる。保存はしない）。承認カードでの編集後にも使う */
export function issueProposalOf(
  title: string,
  description: string,
  ctx: OperationContext,
): Extract<OperationInstruction, { kind: 'proposal' | 'clarify' }> {
  const name = title.trim();
  const body = description.trim();
  if (!name) {
    return { kind: 'clarify', message: '追加する経営課題の内容を、「経営課題として〇〇を追加して」の形で教えてください。' };
  }
  if (name.length > ISSUE_TITLE_MAX) {
    return { kind: 'clarify', message: `経営課題は${ISSUE_TITLE_MAX}字以内で指示してください。` };
  }
  if (body.length > ISSUE_DESCRIPTION_MAX) {
    return { kind: 'clarify', message: `説明文は${ISSUE_DESCRIPTION_MAX}字以内にしてください。` };
  }
  const titles = ctx.stage1IssueTitles ?? [];
  if (titles.length >= ISSUE_LIMIT) {
    return { kind: 'clarify', message: `経営課題は${ISSUE_LIMIT}件までです。追加する場合は、STAGE1の論点を1件減らしてから指示してください。` };
  }
  if (titles.some((t) => squashed(t) === squashed(name))) {
    return { kind: 'clarify', message: '同じ経営課題がすでにあるため、入力案は作りませんでした。' };
  }
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage1.issue',
      pathname: '/stage1',
      companyId: ctx.companyId,
      strategyId: ctx.strategyId,
      beforeTitles: [...titles],
      title: name,
      description: body,
    },
  };
}

function mentionedDepartments(text: string, departments: NonNullable<OperationContext['departments']>) {
  const squashed = text.replace(/[\s　]+/g, '');
  return departments.filter((d) => d.name && squashed.includes(d.name.replace(/[\s　]+/g, '')));
}

function stepNumberOf(token: string): number {
  return /^[1-6]$/.test(token) ? Number(token) : STEP_NUMBER_WORDS[token];
}

function bigrams(text: string): Set<string> {
  const s = text.replace(/[\s、。,.?？]/g, '');
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function resolveStage3(text: string, ctx: OperationContext): OperationInstruction | null {
  const departments = ctx.departments ?? [];
  if (QUESTION_CUE.test(text) || !STAGE3_QUESTION_CUE.test(text)) return null;
  if (REGENERATE_CUE.test(text)) return null;

  const numbered = text.match(STAGE3_ANSWER_PATTERN);
  const unnumbered = numbered ? null : text.match(STAGE3_UNNUMBERED_PATTERN);
  const content = (numbered?.[1] ?? unnumbered?.[1] ?? '').replace(/^[、,，\s]+/, '').trim();
  if (!content) return null;

  const named = mentionedDepartments(text, departments);
  if (named.length > 1) {
    return { kind: 'clarify', message: `対象の部門が複数あります。どの部門の6問か指定してください：${named.map((d) => `「${d.name}」`).join('、')}` };
  }
  const dept = named[0] ?? (departments.length === 1 ? departments[0] : undefined);
  if (!dept) {
    return { kind: 'clarify', message: 'どの部門の6問か教えてください（例：宅配事業の6問の1番目に〇〇と入力して）。' };
  }

  const stepToken = text.match(STAGE3_STEP_PATTERN)?.[1];
  const withQuestion = dept.steps.filter((s) => (s.question ?? '').trim() !== '');
  let stepNumber: number | undefined = stepToken ? stepNumberOf(stepToken) : undefined;
  if (stepNumber === undefined) {
    const scored = withQuestion
      .map((s) => {
        const a = bigrams(content);
        const b = bigrams(s.question ?? '');
        let shared = 0;
        for (const g of a) if (b.has(g)) shared++;
        return { step: s, score: shared };
      })
      .sort((x, y) => y.score - x.score);
    const best = scored[0];
    const tie = scored[1] && scored[1].score === best?.score;
    if (!best || best.score < 2 || tie) {
      return { kind: 'clarify', message: '何番目の問いへの回答か教えてください（例：6つの問いの1番目に〇〇と入力して）。' };
    }
    stepNumber = best.step.stepNumber;
  }

  const step = dept.steps.find((s) => s.stepNumber === stepNumber);
  if (!step || (step.question ?? '').trim() === '') {
    return {
      kind: 'clarify',
      message: `${stepNumber}番目の問いがまだ表示されていません。STAGE3の6つの問いで${stepNumber}番目を開いてから、もう一度指示してください。`,
    };
  }
  const before = (step.answer ?? '').trim();
  if (before === content) {
    return { kind: 'clarify', message: `${dept.name}の${stepNumber}番目の回答は、すでに同じ内容です。` };
  }
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage3.question',
      pathname: '/cascade',
      companyId: ctx.companyId,
      strategyId: ctx.strategyId,
      departmentName: dept.name,
      stepNumber,
      question: step.question ?? '',
      before,
      answer: content,
    },
  };
}

// 部門ミッションの作業版変更案：名前を指定した明示的な変更指示だけを受ける。
function resolveStage3Mission(text: string, ctx: OperationContext): OperationInstruction | null {
  const match = text.trim().match(/^(?:(.+?)の)?ミッションを[「『](.+?)[」』](?:に変更|に修正|にして)(?:して|してください)?[。.]?$/);
  if (!match) return null;
  const after = match[2].trim();
  if (!after || after.length > 1000) return { kind: 'clarify', message: 'ミッションの変更内容は1〜1000字で指定してください。' };
  const departments = ctx.departments ?? [];
  const named = mentionedDepartments(match[1] ?? '', departments);
  if (named.length > 1) {
    return { kind: 'clarify', message: `対象の部門が複数あります。どの部門のミッションか指定してください：${named.map((d) => `「${d.name}」`).join('、')}` };
  }
  const dept = named[0] ?? (!(match[1] ?? '').trim() && departments.length === 1 ? departments[0] : undefined);
  if (!dept) return { kind: 'clarify', message: 'どの部門のミッションか教えてください。部門名を含めて指示してください。' };
  const before = (dept.mission ?? '').trim();
  if (before === after) return { kind: 'clarify', message: `${dept.name}のミッションは、すでに同じ内容です。` };
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage3.mission', pathname: '/cascade', companyId: ctx.companyId, strategyId: ctx.strategyId,
      expectedRevision: ctx.revision ?? 0, departmentName: dept.name,
      departmentKey: departmentKeyOf(dept as unknown as Record<string, unknown>), before, after,
    },
  };
}

/** 部門の全社戦略上の役割を、正式データに触れず作業版で変更する明示指示。 */
function resolveStage3StrategicRole(text: string, ctx: OperationContext): OperationInstruction | null {
  const match = text.trim().match(/^(?:(.+?)の)?(?:全社戦略における役割|全社戦略上の役割|中計上の役割)を[「『](.+?)[」』](?:に変更|に修正|にして)(?:して|してください)?[。.]?$/);
  if (!match) return null;
  const after = match[2].trim();
  if (!after || after.length > 1000) return { kind: 'clarify', message: '役割の変更内容は1〜1000字で指定してください。' };
  const departments = ctx.departments ?? [];
  const named = mentionedDepartments(match[1] ?? '', departments);
  if (named.length > 1) return { kind: 'clarify', message: `対象の部門が複数あります。どの部門の役割か指定してください：${named.map((d) => `「${d.name}」`).join('、')}` };
  const dept = named[0] ?? (!(match[1] ?? '').trim() && departments.length === 1 ? departments[0] : undefined);
  if (!dept) return { kind: 'clarify', message: 'どの部門の全社戦略上の役割か教えてください。部門名を含めて指示してください。' };
  const before = (dept.strategicRole ?? '').trim();
  if (before === after) return { kind: 'clarify', message: `${dept.name}の全社戦略上の役割は、すでに同じ内容です。` };
  return { kind: 'proposal', proposal: {
    kind: 'stage3.workField', pathname: '/cascade', companyId: ctx.companyId, strategyId: ctx.strategyId,
    expectedRevision: ctx.revision ?? 0, departmentName: dept.name,
    departmentKey: departmentKeyOf(dept as unknown as Record<string, unknown>),
    item: 'strategicRole', itemLabel: '全社戦略における役割', before, after,
  } };
}

/** 部門戦略書の「概要・仮説」だけを作業版変更案にする。 */
function resolveStage3MissionDescription(text: string, ctx: OperationContext): OperationInstruction | null {
  const match = text.trim().match(/^(?:(.+?)の)?戦略書の概要・仮説を[「『](.+?)[」』](?:に変更|に修正|にして)(?:して|してください)?[。.]?$/);
  if (!match) return null;
  const after = match[2].trim();
  if (!after || after.length > 1000) return { kind: 'clarify', message: '概要・仮説の変更内容は1〜1000字で指定してください。' };
  const departments = ctx.departments ?? [];
  const named = mentionedDepartments(match[1] ?? '', departments);
  if (named.length > 1) return { kind: 'clarify', message: `対象の部門が複数あります。どの部門の戦略書か指定してください：${named.map((d) => `「${d.name}」`).join('、')}` };
  const dept = named[0] ?? (!(match[1] ?? '').trim() && departments.length === 1 ? departments[0] : undefined);
  if (!dept) return { kind: 'clarify', message: 'どの部門の戦略書か教えてください。部門名を含めて指示してください。' };
  const before = (dept.missionDescription ?? '').trim();
  if (before === after) return { kind: 'clarify', message: `${dept.name}の戦略書の概要・仮説は、すでに同じ内容です。` };
  return { kind: 'proposal', proposal: {
    kind: 'stage3.workField', pathname: '/cascade', companyId: ctx.companyId, strategyId: ctx.strategyId,
    expectedRevision: ctx.revision ?? 0, departmentName: dept.name,
    departmentKey: departmentKeyOf(dept as unknown as Record<string, unknown>),
    item: 'missionDescription', itemLabel: '概要・仮説', before, after,
  } };
}

/** 部門戦略書の「現在の位置づけ」だけを作業版変更案にする。 */
function resolveStage3CurrentPosition(text: string, ctx: OperationContext): OperationInstruction | null {
  const match = text.trim().match(/^(?:(.+?)の)?戦略書の現在の位置づけを[「『](.+?)[」』](?:に変更|に修正|にして)(?:して|してください)?[。.]?$/);
  if (!match) return null;
  const after = match[2].trim();
  if (!after || after.length > 1000) return { kind: 'clarify', message: '現在の位置づけの変更内容は1〜1000字で指定してください。' };
  const departments = ctx.departments ?? [];
  const named = mentionedDepartments(match[1] ?? '', departments);
  if (named.length > 1) return { kind: 'clarify', message: `対象の部門が複数あります。どの部門の戦略書か指定してください：${named.map((d) => `「${d.name}」`).join('、')}` };
  const dept = named[0] ?? (!(match[1] ?? '').trim() && departments.length === 1 ? departments[0] : undefined);
  if (!dept) return { kind: 'clarify', message: 'どの部門の戦略書か教えてください。部門名を含めて指示してください。' };
  const before = (dept.currentPosition ?? '').trim();
  if (before === after) return { kind: 'clarify', message: `${dept.name}の戦略書の現在の位置づけは、すでに同じ内容です。` };
  return { kind: 'proposal', proposal: {
    kind: 'stage3.workField', pathname: '/cascade', companyId: ctx.companyId, strategyId: ctx.strategyId,
    expectedRevision: ctx.revision ?? 0, departmentName: dept.name,
    departmentKey: departmentKeyOf(dept as unknown as Record<string, unknown>),
    item: 'currentPosition', itemLabel: '現在の位置づけ', before, after,
  } };
}

/** 部門の重点課題・勝ち筋は、既存項目を維持して1件ずつ追加する。 */
function resolveStage3KeyIssueAdd(text: string, ctx: OperationContext): OperationInstruction | null {
  const match = text.trim().match(/^(?:(.+?)の)?(?:重点課題(?:と|・)勝ち筋|主要課題)に[「『](.+?)[」』](?:を)?追加(?:して|してください)?[。.]?$/);
  if (!match) return null;
  const addition = match[2].trim();
  if (!addition || addition.length > 1000) return { kind: 'clarify', message: '追加する課題は1〜1000字で指定してください。' };
  const departments = ctx.departments ?? [];
  const named = mentionedDepartments(match[1] ?? '', departments);
  if (named.length > 1) return { kind: 'clarify', message: `対象の部門が複数あります。どの部門の重点課題か指定してください：${named.map((d) => `「${d.name}」`).join('、')}` };
  const dept = named[0] ?? (!(match[1] ?? '').trim() && departments.length === 1 ? departments[0] : undefined);
  if (!dept) return { kind: 'clarify', message: 'どの部門の重点課題か教えてください。部門名を含めて指示してください。' };
  const before = (dept.keyIssues ?? []).map((item) => item.trim()).filter(Boolean);
  if (before.includes(addition)) return { kind: 'clarify', message: `${dept.name}の重点課題には、すでに同じ項目があります。` };
  if (before.length >= 50) return { kind: 'clarify', message: `${dept.name}の重点課題は上限の50件です。既存項目を確認してから追加してください。` };
  return { kind: 'proposal', proposal: {
    kind: 'stage3.keyIssueAdd', pathname: '/cascade', companyId: ctx.companyId, strategyId: ctx.strategyId,
    expectedRevision: ctx.revision ?? 0, departmentName: dept.name,
    departmentKey: departmentKeyOf(dept as unknown as Record<string, unknown>), before, addition,
  } };
}

// 操作登録簿ラベル: STAGE3施策本文（名称・目的・仮説・説明）
/** 既存施策の文章項目をSTAGE3作業版へ変更する明示指示。正式データは戦略書確定まで変更しない。 */
function resolveStage3ProjectField(text: string, ctx: OperationContext): OperationInstruction | null {
  const match = text.trim().match(/^(?:(.+?)の)?(?:新規候補施策|候補施策|施策)[「『](.+?)[」』]の(名称|目的|仮説|説明|取り組み内容)を[「『](.+?)[」』](?:に変更|に修正|にして)(?:して|してください)?[。.]?$/);
  if (!match) return null;
  const field = match[3] === '名称' ? 'title' : match[3] === '目的' ? 'reason' : match[3] === '仮説' ? 'hypothesis' : 'description';
  const fieldLabel = match[3];
  const after = match[4].trim();
  const max = field === 'title' ? 300 : 2000;
  if (!after || after.length > max) return { kind: 'clarify', message: `${fieldLabel}は1〜${max}字で指定してください。` };
  const departments = ctx.departments ?? [];
  const namedDepartments = mentionedDepartments(match[1] ?? '', departments);
  if (namedDepartments.length > 1) return { kind: 'clarify', message: `対象部門が複数あります。部門名を指定してください：${namedDepartments.map((d) => `「${d.name}」`).join('、')}` };
  const dept = namedDepartments[0] ?? (!(match[1] ?? '').trim() && departments.length === 1 ? departments[0] : undefined);
  if (!dept) return { kind: 'clarify', message: 'どの部門の施策か教えてください。部門名を含めて指示してください。' };
  const projects = dept.projects ?? [];
  const hits = projects.filter((p) => p.title === match[2].trim());
  if (hits.length !== 1) {
    return { kind: 'clarify', message: hits.length > 1 ? '同名の施策があります。対象を区別できるよう部門名も指定してください。' : `施策「${match[2].trim()}」が見つかりません。名称を確認してください。` };
  }
  const project = hits[0];
  if (project.id === undefined || project.id === null || String(project.id).trim() === '') return { kind: 'clarify', message: '施策IDを確認できないため、AIからは編集できません。STAGE3の戦略書画面で編集してください。' };
  const before = String(project[field] ?? '').trim();
  if (before === after) return { kind: 'clarify', message: `施策「${project.title}」の${fieldLabel}は、すでに同じ内容です。` };
  return { kind: 'proposal', proposal: {
    kind: 'stage3.projectField', pathname: '/cascade', companyId: ctx.companyId, strategyId: ctx.strategyId,
    expectedRevision: ctx.revision ?? 0, departmentName: dept.name, departmentKey: departmentKeyOf(dept as unknown as Record<string, unknown>),
    projectId: String(project.id), projectTitle: project.title, field, fieldLabel, before, after,
    ...(String(project.id).startsWith('np-') ? { candidateVersion: ctx.candidateVersion } : {}),
  } };
}

function resolveRegenerate(text: string, ctx: OperationContext): OperationInstruction | null {
  if (!REGENERATE_CUE.test(text) || !STRATEGY_BOOK_CUE.test(text)) return null;
  const departments = ctx.departments ?? [];
  const named = mentionedDepartments(text, departments);
  if (named.length > 1) {
    return { kind: 'clarify', message: `対象の部門が複数あります。どの部門の戦略書を再生成するか指定してください：${named.map((d) => `「${d.name}」`).join('、')}` };
  }
  const dept = named[0] ?? (departments.length === 1 ? departments[0] : undefined);
  if (!dept) {
    return { kind: 'clarify', message: 'どの部門の戦略書を再生成するか教えてください（例：宅配事業の戦略書を再生成して）。' };
  }
  return { kind: 'command', departmentName: dept.name };
}

/** 指示が対象の操作でなければ null（通常のAI相談として扱う） */
export function resolveOperationInstruction(text: string, ctx: OperationContext): OperationInstruction | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (CEO_INTENT_CUE.test(trimmed)) return resolveCeoIntent(trimmed, ctx);
  if (REGENERATE_CUE.test(trimmed)) return resolveRegenerate(trimmed, ctx);
  const stage3Mission = resolveStage3Mission(trimmed, ctx);
  if (stage3Mission) return stage3Mission;
  const stage3Role = resolveStage3StrategicRole(trimmed, ctx);
  if (stage3Role) return stage3Role;
  const stage3Description = resolveStage3MissionDescription(trimmed, ctx);
  if (stage3Description) return stage3Description;
  const stage3Position = resolveStage3CurrentPosition(trimmed, ctx);
  if (stage3Position) return stage3Position;
  const stage3KeyIssueAdd = resolveStage3KeyIssueAdd(trimmed, ctx);
  if (stage3KeyIssueAdd) return stage3KeyIssueAdd;
  const stage3ProjectField = resolveStage3ProjectField(trimmed, ctx);
  if (stage3ProjectField) return stage3ProjectField;
  if (STAGE3_QUESTION_CUE.test(trimmed) && (ctx.departments?.length ?? 0) > 0) {
    const stage3 = resolveStage3(trimmed, ctx);
    if (stage3) return stage3;
  }
  const issue = resolveStage1Issue(trimmed, ctx);
  if (issue) return issue;
  return resolveRevenue(trimmed, ctx);
}

/** 経営者の思いの入力案を、既存の文章を消さずに末尾へ追記した結果にする */
export function appendCeoIntent(before: string, addition: string): string {
  const base = before.trimEnd();
  return base ? `${base}\n${addition}` : addition;
}

/** 部門の6問の回答（保存済みの値）を取り出す。未保存なら空文字 */
export function stage3AnswerOf(
  departments: NonNullable<OperationContext['departments']>,
  departmentName: string,
  stepNumber: number,
): string {
  const dept = departments.find((d) => d.name === departmentName);
  return (dept?.steps.find((s) => s.stepNumber === stepNumber)?.answer ?? '').trim();
}

type StoreDepartmentLike = {
  name?: string;
  id?: string | number;
  mission?: string;
  missionDescription?: string;
  currentPosition?: string;
  keyIssues?: string[];
  projects?: ReadonlyArray<{ id?: string | number; title?: string; reason?: string | null; hypothesis?: string | null; description?: string | null }>;
  answers2?: ReadonlyArray<{ steps?: ReadonlyArray<{ stepNumber: number; question?: string; answer?: string }> }>;
};

/** 画面の部門データを、指示の解析に使う形にする（6問の回答は先頭の章の steps） */
export function contextDepartments(departments: ReadonlyArray<StoreDepartmentLike> | undefined): NonNullable<OperationContext['departments']> {
  return (departments ?? []).map((d) => ({
    id: d.id,
    name: d.name ?? '',
    mission: d.mission ?? '',
    missionDescription: d.missionDescription ?? '',
    currentPosition: d.currentPosition ?? '',
    keyIssues: Array.isArray(d.keyIssues) ? d.keyIssues.filter((item): item is string => typeof item === 'string') : [],
    projects: (d.projects ?? []).filter((p) => typeof p?.title === 'string').map((p) => ({
      ...(p.id !== undefined ? { id: p.id } : {}), title: p.title!, reason: p.reason, hypothesis: p.hypothesis, description: p.description,
    })),
    steps: (d.answers2?.[0]?.steps ?? []).map((s) => ({ stepNumber: s.stepNumber, question: s.question, answer: s.answer })),
  }));
}
