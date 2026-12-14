/* 議事録APIの検証用のバンドル（Git管理外の .build に出す）。実DB・認証・外部APIには接続しない（スタブに差し替える）。 */
import path from 'path';
import { fileURLToPath } from 'url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const stub = (f) => path.join(here, 'stubs', f);
const plugin = {
  name: 'meeting-api-stubs',
  setup(b) {
    b.onResolve({ filter: /^@\/lib\/supabaseAdmin$/ }, () => ({ path: stub('supabaseAdmin.ts') }));
    b.onResolve({ filter: /^@\/lib\/server\/rbacGuard$/ }, () => ({ path: stub('rbacGuard.ts') }));
    b.onResolve({ filter: /^server-only$/ }, () => ({ path: stub('empty.ts') }));
  },
};
await esbuild.build({
  entryPoints: [path.join(here, 'entry.ts')],
  outfile: path.join(here, '.build', 'meeting-api-check.cjs'),
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  tsconfig: path.join(root, 'tsconfig.json'),
  packages: 'external',
  define: { 'process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS': '"true"' },
  plugins: [plugin],
  logLevel: 'warning',
});
console.log('built meeting-api-check.cjs');
