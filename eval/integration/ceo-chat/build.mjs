/* 検証用の画面をバンドルする（出力は .build。Git管理外）。本番の設定は読まない。
 * 画面：チャットだけの入口（index.html）と、実際のSTAGE5画面の入口（exec.html）。計画APIは node 用に別にバンドルする。 */
import { mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const outDir = path.join(here, '.build');
mkdirSync(outDir, { recursive: true });
const stub = (f) => path.join(here, 'stubs', f);

const serverOnlyPlugin = {
  name: 'server-only-empty',
  setup(b) {
    b.onResolve({ filter: /^server-only$/ }, () => ({ path: 'empty', namespace: 'empty' }));
    b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: '', loader: 'js' }));
  },
};

const plugin = {
  name: 'harness-stubs',
  setup(b) {
    b.onResolve({ filter: /^@\/store\/strategyStore$/ }, () => ({ path: stub('strategyStore.ts') }));
    b.onResolve({ filter: /^@\/store\/userStore$/ }, () => ({ path: stub('userStore.ts') }));
    b.onResolve({ filter: /^@\/utils\/supabase\/client$/ }, () => ({ path: stub('supabase.ts') }));
    b.onResolve({ filter: /^@\/utils\/supabase\/strategyPartial$/ }, () => ({ path: stub('strategyPartial.ts') }));
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: stub('navigation.ts') }));
    b.onResolve({ filter: /^\.\/client$/ }, (args) => (
      args.importer.replace(/\\/g, '/').includes('/utils/supabase/') ? { path: stub('supabase.ts') } : undefined
    ));
    b.onResolve({ filter: /^server-only$/ }, () => ({ path: 'empty', namespace: 'empty' }));
    b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: '', loader: 'js' }));
  },
};

const browserOptions = {
  bundle: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  jsx: 'automatic',
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  define: { 'process.env': '{"NODE_ENV":"development"}', 'process.env.NODE_ENV': '"development"', 'process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS': '"true"' },
  plugins: [plugin],
  logLevel: 'warning',
};

await esbuild.build({ ...browserOptions, entryPoints: [path.join(here, 'entry.tsx')], outfile: path.join(outDir, 'bundle.js') });
const documentScreenDefine = { ...browserOptions.define, 'process.env.NEXT_PUBLIC_STAGE4_DOCUMENT_SCREEN': '"true"' };
await esbuild.build({ ...browserOptions, define: documentScreenDefine, entryPoints: [path.join(here, 'entry-exec.tsx')], outfile: path.join(outDir, 'exec.js') });
await esbuild.build({ ...browserOptions, define: documentScreenDefine, entryPoints: [path.join(here, 'entry-home.tsx')], outfile: path.join(outDir, 'home.js') });
writeFileSync(path.join(outDir, 'home.html'), '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>トップ（検証）</title></head><body><div id="root"></div><script src="home.js"></script></body></html>');
writeFileSync(
  path.join(outDir, 'index.html'),
  '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>CEOチャット（検証）</title></head><body><div id="root"></div><script src="bundle.js"></script></body></html>',
);
writeFileSync(
  path.join(outDir, 'exec.html'),
  '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>STAGE5（検証）</title></head><body><div id="root"></div><script src="exec.js"></script></body></html>',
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
  plugins: [serverOnlyPlugin],
  logLevel: 'warning',
});
const meetingDir = path.join(here, '..', 'meeting-api');
const meetingStub = (f) => path.join(meetingDir, 'stubs', f);
await esbuild.build({
  entryPoints: [path.join(meetingDir, 'harness-api.ts')],
  outfile: path.join(outDir, 'harness-api.cjs'),
  bundle: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  define: { 'process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS': '"true"' },
  plugins: [{
    name: 'meeting-harness-stubs',
    setup(b) {
      b.onResolve({ filter: /^@\/lib\/supabaseAdmin$/ }, () => ({ path: meetingStub('supabaseAdmin.ts') }));
      b.onResolve({ filter: /^@\/lib\/server\/rbacGuard$/ }, () => ({ path: meetingStub('rbacGuard.ts') }));
      b.onResolve({ filter: /^@\/lib\/openai$/ }, () => ({ path: meetingStub('openai.ts') }));
      b.onResolve({ filter: /^@\/lib\/modelConfig$/ }, () => ({ path: meetingStub('modelConfig.ts') }));
      b.onResolve({ filter: /^@supabase\/supabase-js$/ }, () => ({ path: meetingStub('supabaseJs.ts') }));
      b.onResolve({ filter: /^next\/headers$/ }, () => ({ path: meetingStub('nextHeaders.ts') }));
      b.onResolve({ filter: /^server-only$/ }, () => ({ path: path.join(meetingDir, 'stubs', 'empty.ts') }));
    },
  }],
  logLevel: 'warning',
});
console.log('built', outDir);
