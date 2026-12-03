/* 検証用の画面をバンドルする（出力は .build。Git管理外）。本番の設定は読まない。 */
import { mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const outDir = path.join(here, '.build');
mkdirSync(outDir, { recursive: true });
const stub = (f) => path.join(here, 'stubs', f);

const plugin = {
  name: 'harness-stubs',
  setup(b) {
    b.onResolve({ filter: /^@\/store\/strategyStore$/ }, () => ({ path: stub('strategyStore.ts') }));
    b.onResolve({ filter: /^@\/store\/userStore$/ }, () => ({ path: stub('userStore.ts') }));
    b.onResolve({ filter: /^@\/utils\/supabase\/client$/ }, () => ({ path: stub('supabase.ts') }));
    b.onResolve({ filter: /^@\/utils\/supabase\/strategyPartial$/ }, () => ({ path: stub('strategyPartial.ts') }));
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: stub('navigation.ts') }));
    b.onResolve({ filter: /^server-only$/ }, () => ({ path: 'empty', namespace: 'empty' }));
    b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: '', loader: 'js' }));
  },
};

await esbuild.build({
  entryPoints: [path.join(here, 'entry.tsx')],
  outfile: path.join(outDir, 'bundle.js'),
  bundle: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  jsx: 'automatic',
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  define: { 'process.env': '{"NODE_ENV":"development"}', 'process.env.NODE_ENV': '"development"' },
  plugins: [plugin],
  logLevel: 'warning',
});
writeFileSync(
  path.join(outDir, 'index.html'),
  '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>CEOチャット（検証）</title></head><body><div id="root"></div><script src="bundle.js"></script></body></html>',
);
await esbuild.build({
  entryPoints: [path.join(here, 'plan-api.ts')],
  outfile: path.join(outDir, 'plan-api.mjs'),
  bundle: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  format: 'esm',
  platform: 'node',
  target: 'node20',
  packages: 'external',
  logLevel: 'warning',
});
console.log('built', outDir);
