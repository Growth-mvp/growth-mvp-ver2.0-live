/* 伴走（能動的なコンサルティング）の画面を、実レイアウトのまま描画するページだけをビルドする（評価専用）。
 * 認証・ストア・通信は stubs/ の架空の値に差し替える。通信は行わない。/api/companion/* は架空の応答を返す。
 * 各ページは、STAGE1〜6の状態（入力・戦略・確定・実行・リスク）に合わせて、保存済みの架空データを持つ。 */
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..', '..', '..');
const outDir = path.join(__dirname, '..', 'results-browser');
const entryDir = path.join(outDir, 'shell-entries');
const S = (f) => path.join(__dirname, 'stubs', f);

const SHELL_STUB_MAP = {
  '@/store/strategyStore': S('strategyStore.ts'),
  '@/utils/access': S('access.ts'),
  '@/utils/supabase/client': S('shell-supabase.ts'),
  '@/utils/supabase/strategy': S('shell-supabaseStrategy.ts'),
  '@/store/userStore': S('shell-userStore.ts'),
  'next/navigation': S('shell-navigation.ts'),
  'next/link': S('shell-navigation.ts'),
  '@/components/MfaGate': S('shell-passthrough.ts'),
  '@/context/CompanyContext': S('shell-passthrough.ts'),
  '@/hooks/useAutoSave': S('misc.ts'),
  '@/hooks/useStage4PdfExport': S('misc.ts'),
  '@/services/okrService': S('misc.ts'),
  '@/utils/resetAll': S('misc.ts'),
  '@/utils/loader': S('misc.ts'),
  '@/utils/debug': S('misc.ts'),
  '@/app/StrategyGuard': S('misc.ts'),
  '@/hooks/useCapabilities': S('misc.ts'),
};

function stubPlugin(map) {
  const keys = Object.keys(map).map((k) => k.replace(/[/.*+?^${}()|[\]\\]/g, '\\$&'));
  const filter = new RegExp('^(' + keys.join('|') + ')$');
  return {
    name: 'stub-external-modules',
    setup(build) {
      build.onResolve({ filter }, (args) => ({ path: map[args.path] }));
    },
  };
}

const COMMON = {
  bundle: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  jsx: 'automatic',
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  define: { 'process.env': '{"NODE_ENV":"development"}', 'process.env.NODE_ENV': '"development"' },
  logLevel: 'warning',
};

/* 伴走の取得（progress-facts）の架空の応答。STAGE2〜4の保存状態とSTAGE5・6の計算結果に相当する */
const PROGRESS_START = { stage2: 'not_confirmed', stage2Pending: false, stage3: 'not_started', plans: null, execution: null };
const PROGRESS_STRATEGY = { stage2: 'not_confirmed', stage2Pending: false, stage3: 'not_started', plans: null, execution: null };
const PROGRESS_STAGE3 = {
  stage2: 'confirmed', stage2Pending: false, stage3: 'in_progress',
  plans: { activeProjects: 3, notPlanned: 1, saved: 1, adopted: 0, started: 1 }, execution: null,
};
const PROGRESS_EXECUTION = {
  stage2: 'confirmed', stage2Pending: false, stage3: 'confirmed',
  plans: { activeProjects: 3, notPlanned: 0, saved: 0, adopted: 0, started: 3 },
  execution: { cashShortfalls: 0, targetGaps: 0, krMissed: 1, krUnregistered: 2, krAchieved: 0, stalledActions: 1, planGaps: 0 },
};
/* 点検（risk-review）の架空の応答。重大でない点検は進行の案内に譲り、重大なリスクは優先して出す */
const RISK_NONE = { status: 'NO_ISSUE', facts: [], text: null, serious: false, coverage: [], aiState: 'NOT_NEEDED', checkedAt: '2026-12-01T03:00:00.000Z' };
const RISK_SERIOUS = {
  status: 'ISSUES',
  facts: ['- 2027年度の売上：STAGE6の経営目標に対して 70,000,000円 不足（施策反映後の見通し）'],
  text: null, serious: true, coverage: [], aiState: 'STALE', checkedAt: '2026-12-01T03:00:00.000Z',
};
const RISK_SCOPED = {
  status: 'ISSUES',
  facts: ['- 担当プロジェクト「新規顧客の開拓」（営業部）：新規受注件数 78件（目標 120件・期限 2026-11）'],
  text: null, serious: false, coverage: ['- 資金繰り・全社の目標：担当の範囲では点検していません'], aiState: 'SCOPE_LIMITED',
  checkedAt: '2026-12-01T03:00:00.000Z', summary: '担当の範囲で、期限を過ぎた項目が1件あります。',
};

/* 保存済みの架空データ（STAGE1：会社情報・財務・論点／STAGE2：戦略の回答・確定） */
const DATA_ENTERED =
  "useStrategyStore.setState({ companyName: '架空製造株式会社（評価用）', financePL: [{ year: 2025, revenue: 1000, operatingIncome: 50 }], " +
  "stage1Issues: [{ id: 'i1', title: '受注の伸び悩み' }, { id: 'i2', title: '在庫の増加' }], " +
  "answers12: [{ id: 'ch0-q1', answer: '既存顧客の深耕を進めている' }], finalStory: [], finalStoryDraft: [], finalStoryEdited: [], finalStoryFinal: [], dirty: false });\n";
const DATA_CONFIRMED =
  "useStrategyStore.setState({ finalStory: [{ title: '危機', body: '既存顧客の深耕' }], finalStoryFinal: [{ title: '危機', body: '既存顧客の深耕' }], " +
  "stage3_strategy_bridge: { strategicCore: { conclusion: '既存顧客の深耕' } } });\n";
const DATA_TRYFUT_LIKE =
  "useStrategyStore.setState({ companyName: '有限会社TRYFUT（評価用）', financePL: [{ year: 2025, revenue: 1000, operatingIncome: 50 }], stage1Issues: [], answers12: [], finalStory: [], finalStoryDraft: [], finalStoryEdited: [], finalStoryFinal: [], dirty: false, departments: [{ name: '営業部', projects: [] }, { name: '製造部', projects: [] }] });\n";
const DATA_BLANK =
  "useStrategyStore.setState({ companyName: '', financePL: [], stage1Issues: [], answers12: [], finalStory: [], finalStoryDraft: [], finalStoryEdited: [], finalStoryFinal: [], departments: [] });\n";

/* 通信の差し替え。伴走の取得と点検だけ架空の応答を返し、ほかの /api は使えない応答にする */
function setupCode(opt) {
  const isolate = "if (!location.search.includes('keep')) { localStorage.clear(); sessionStorage.clear(); }\n";
  const pref = opt.off ? "localStorage.setItem('growth.ceoCompanion.pref.v1:u-mock', 'off');\n" : '';
  return (
    isolate + (opt.data || '') + pref +
    'const __mockFetch = window.fetch.bind(window);\n' +
    "const __mockJson = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { 'content-type': 'application/json' } });\n" +
    'window.fetch = (input, init) => {\n' +
    '  const url = String(input);\n' +
    '  (window.__fetchLog = window.__fetchLog || []).push(url);\n' +
    "  if (url.includes('/api/companion/progress-facts')) return Promise.resolve(__mockJson(" + JSON.stringify(opt.progress) + '));\n' +
    "  if (url.includes('/api/companion/risk-review')) return Promise.resolve(__mockJson(" + JSON.stringify(opt.risk) + '));\n' +
    "  if (url.includes('/api/ask-ceo-agent')) return Promise.resolve(__mockJson({ content: '承知しました。保存済みの財務データと会社情報をもとに、経営課題の案を整理します。まず、収益の構造と主な事業の状況から、優先して検討すべき論点を3点お示しします。' }));\n" +
    "  if (url.includes('/api/')) return Promise.resolve(__mockJson({ error: 'mock_unavailable' }, 503));\n" +
    '  return __mockFetch(input, init);\n' +
    '};\n'
  );
}

/* 各ページ：key（ファイル名）と、保存済みデータ・取得の応答 */
const PAGES = [
  { key: 'companion-tryfut', opt: { data: DATA_TRYFUT_LIKE, progress: PROGRESS_START, risk: RISK_NONE } },
  { key: 'companion-start', opt: { data: DATA_BLANK, progress: PROGRESS_START, risk: RISK_NONE } },
  { key: 'companion-strategy', opt: { data: DATA_ENTERED, progress: PROGRESS_STRATEGY, risk: RISK_NONE } },
  { key: 'companion-stage3', opt: { data: DATA_ENTERED + DATA_CONFIRMED, progress: PROGRESS_STAGE3, risk: RISK_NONE } },
  { key: 'companion-exec', opt: { data: DATA_ENTERED + DATA_CONFIRMED, progress: PROGRESS_EXECUTION, risk: RISK_NONE } },
  { key: 'companion-risk', opt: { data: DATA_ENTERED + DATA_CONFIRMED, progress: PROGRESS_EXECUTION, risk: RISK_SERIOUS } },
  { key: 'companion-off', opt: { off: true, data: DATA_ENTERED + DATA_CONFIRMED, progress: PROGRESS_STAGE3, risk: RISK_NONE } },
  { key: 'companion-member', opt: { role: 'member', data: DATA_ENTERED + DATA_CONFIRMED, progress: PROGRESS_STAGE3, risk: RISK_NONE } },
  { key: 'companion-member-scoped', opt: { role: 'member', data: DATA_ENTERED + DATA_CONFIRMED, progress: PROGRESS_STAGE3, risk: RISK_SCOPED } },
];

function html(title, bundleName, role) {
  const prelude = role ? '<script>window.__mockRole=' + JSON.stringify(role) + ';</script>' : '';
  return (
    '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>' + title + '</title><link rel="stylesheet" href="app.css">' +
    '<style>body{font-family:sans-serif;padding:16px;font-size:14px}</style>' +
    '</head><body><div id="root"></div>' + prelude + '<script src="' + bundleName + '"></script></body></html>'
  );
}

(async () => {
  fs.mkdirSync(entryDir, { recursive: true });
  for (const p of PAGES) {
    const entry = path.join(entryDir, p.key + '.tsx');
    fs.writeFileSync(
      entry,
      "import React from 'react';\n" +
        "import { createRoot } from 'react-dom/client';\n" +
        "import LayoutClient from '@/app/layoutClient';\n" +
        "import { setMockPathname } from 'next/navigation';\n" +
        "import Page from '@/app/stage1/page';\n" +
        "import { useStrategyStore } from '@/store/strategyStore';\n" +
        "setMockPathname('/stage1');\n" +
        setupCode(p.opt) +
        "createRoot(document.getElementById('root')!).render(<LayoutClient><Page /></LayoutClient>);\n",
    );
    await esbuild.build({
      ...COMMON,
      entryPoints: [entry],
      outfile: path.join(outDir, p.key + '-bundle.js'),
      plugins: [stubPlugin(SHELL_STUB_MAP)],
    });
    fs.writeFileSync(path.join(outDir, p.key + '.html'), html('伴走 ' + p.key, p.key + '-bundle.js', p.opt.role));
    console.log('built', p.key);
  }
})().catch((e) => {
  console.error('build failed:', e.message);
  process.exit(1);
});
