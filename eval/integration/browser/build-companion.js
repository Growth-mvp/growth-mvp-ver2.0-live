/* 伴走（能動的なコンサルティング）の画面を、実レイアウトのまま描画するページだけをビルドする（評価専用）。
 * 認証・ストア・通信は stubs/ の架空の値に差し替える。通信は行わない。/api/companion/* は架空の応答を返す。 */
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

const PROGRESS_START = { stage2: 'not_confirmed', stage2Pending: false, stage3: 'not_started', plans: null, execution: null };
const PROGRESS_STAGE3 = {
  stage2: 'confirmed', stage2Pending: false, stage3: 'in_progress',
  plans: { activeProjects: 3, notPlanned: 0, saved: 1, adopted: 1, started: 1 }, execution: null,
};
const PROGRESS_EXECUTION = {
  stage2: 'confirmed', stage2Pending: false, stage3: 'confirmed',
  plans: { activeProjects: 3, notPlanned: 0, saved: 0, adopted: 0, started: 3 },
  execution: { cashShortfalls: 0, targetGaps: 1, krMissed: 1, krUnregistered: 2, krAchieved: 0, stalledActions: 1, planGaps: 0 },
};
const RISK_NONE = { status: 'NO_ISSUE', facts: [], text: null, serious: false, coverage: [], aiState: 'NOT_NEEDED', checkedAt: '2026-12-01T03:00:00.000Z' };
const RISK_SERIOUS = {
  status: 'ISSUES',
  facts: ['- 2027年度の売上：STAGE6の経営目標に対して 70,000,000円 不足（施策反映後の見通し）'],
  text: null, serious: true, coverage: [], aiState: 'STALE', checkedAt: '2026-12-01T03:00:00.000Z',
};

/* 通信の差し替え。伴走の取得と点検だけ架空の応答を返し、ほかの /api は使えない応答にする */
function setupCode(opt) {
  const blank = opt.blank
    ? "useStrategyStore.setState({ companyName: '', financePL: [], stage1Issues: [], answers12: [], finalStory: [], finalStoryDraft: [], finalStoryEdited: [], finalStoryFinal: [], departments: [] });\n"
    : '';
  const pref = opt.off ? "localStorage.setItem('growth.ceoCompanion.pref.v1:u-mock', 'off');\n" : '';
  return (
    blank + pref +
    'const __mockFetch = window.fetch.bind(window);\n' +
    "const __mockJson = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { 'content-type': 'application/json' } });\n" +
    'window.fetch = (input, init) => {\n' +
    '  const url = String(input);\n' +
    "  if (url.includes('/api/companion/progress-facts')) return Promise.resolve(__mockJson(" + JSON.stringify(opt.progress) + '));\n' +
    "  if (url.includes('/api/companion/risk-review')) return Promise.resolve(__mockJson(" + JSON.stringify(opt.risk) + '));\n' +
    "  if (url.includes('/api/')) return Promise.resolve(__mockJson({ error: 'mock_unavailable' }, 503));\n" +
    '  return __mockFetch(input, init);\n' +
    '};\n'
  );
}

const PAGES = [
  { key: 'companion-start', opt: { blank: true, progress: PROGRESS_START, risk: RISK_NONE } },
  { key: 'companion-stage3', opt: { progress: PROGRESS_STAGE3, risk: RISK_NONE } },
  { key: 'companion-risk', opt: { progress: PROGRESS_EXECUTION, risk: RISK_SERIOUS } },
  { key: 'companion-off', opt: { off: true, progress: PROGRESS_STAGE3, risk: RISK_NONE } },
];

function html(title, bundleName) {
  return (
    '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>' + title + '</title><link rel="stylesheet" href="app.css">' +
    '<style>body{font-family:sans-serif;padding:16px;font-size:14px}</style>' +
    '</head><body><div id="root"></div><script src="' + bundleName + '"></script></body></html>'
  );
}

(async () => {
  fs.mkdirSync(entryDir, { recursive: true });
  for (const p of PAGES) {
    const entry = path.join(entryDir, p.key + '.tsx');
    const needsStore = true;
    fs.writeFileSync(
      entry,
      "import React from 'react';\n" +
        "import { createRoot } from 'react-dom/client';\n" +
        "import LayoutClient from '@/app/layoutClient';\n" +
        "import { setMockPathname } from 'next/navigation';\n" +
        "import Page from '@/app/stage1/page';\n" +
        "setMockPathname('/stage1');\n" +
        (needsStore ? "import { useStrategyStore } from '@/store/strategyStore';\n" : '') +
        setupCode(p.opt).split('useStrategyStore.setState').join('useStrategyStore.setState') +
        "createRoot(document.getElementById('root')!).render(<LayoutClient><Page /></LayoutClient>);\n",
    );
    await esbuild.build({
      ...COMMON,
      entryPoints: [entry],
      outfile: path.join(outDir, p.key + '-bundle.js'),
      plugins: [stubPlugin(SHELL_STUB_MAP)],
    });
    fs.writeFileSync(path.join(outDir, p.key + '.html'), html('伴走 ' + p.key, p.key + '-bundle.js'));
    console.log('built', p.key);
  }
})().catch((e) => {
  console.error('build failed:', e.message);
  process.exit(1);
});
