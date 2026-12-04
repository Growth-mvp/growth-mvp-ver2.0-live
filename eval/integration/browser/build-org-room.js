/* 組織変革ルームの実ブラウザ検証用のバンドルを作る（評価専用）。
 * 実画面（app/org-transformation/page.tsx と管理者の依頼一覧）を描画し、Supabase・ユーザー・戦略の store だけを架空のスタブに差し替える。
 * 出力は results-browser/（Git 管理外）。 */
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..', '..', '..');
const outDir = path.join(__dirname, '..', 'results-browser');
const S = (f) => path.join(__dirname, 'org-room-stubs', f);

const STUB_MAP = {
  '@/utils/supabase/client': S('supabaseClient.ts'),
  '@/utils/supabase': S('supabaseIndex.ts'),
  '@/store/userStore': S('userStore.ts'),
  '@/store/strategyStore': S('strategyStore.ts'),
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

function html(title, bundleName) {
  return (
    '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>' + title + '</title>' +
    '<link rel="stylesheet" href="/org-room.css">' +
    '</head><body><div id="root"></div><script src="/' + bundleName + '"></script></body></html>'
  );
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const css = path.join(outDir, 'org-room.css');
  const cssRel = path.relative(root, css).split(path.sep).join('/');
  execSync('npx tailwindcss -c eval/integration/browser/tailwind.harness.config.js -i app/globals.css -o "' + cssRel + '"', { cwd: root, stdio: 'ignore' });
  await esbuild.build({
    bundle: true,
    tsconfig: path.join(root, 'tsconfig.json'),
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    define: { 'process.env': '{"NODE_ENV":"development"}', 'process.env.NODE_ENV': '"development"' },
    plugins: [stubPlugin(STUB_MAP)],
    logLevel: 'warning',
    entryPoints: [path.join(__dirname, 'org-room-entry.tsx')],
    outfile: path.join(outDir, 'org-room-bundle.js'),
  });
  fs.writeFileSync(path.join(outDir, 'org-room.html'), html('組織変革ルーム 実ブラウザ検証', 'org-room-bundle.js'));
  console.log('built org-room.html');
})().catch((e) => {
  console.error('build failed:', e);
  process.exit(2);
});
