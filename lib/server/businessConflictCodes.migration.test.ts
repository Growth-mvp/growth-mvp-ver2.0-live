import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '..', '..');
const migrationPath = path.join(root, 'supabase', 'migrations', '20261206000000_pt409_business_conflict_codes.sql');
const sql = fs.readFileSync(migrationPath, 'utf8');
const body = sql
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

const FUNCTIONS = [
  'stage4_plan_documents_guard',
  'stage3_confirm_strategy_book',
  'org_alignment_send_stage_handoff',
  'org_alignment_adopt_stage_handoff',
  'org_alignment_save_topic_draft',
  'org_alignment_store_generated_topic',
  'org_alignment_save_topic_update',
];

describe('業務上の競合のエラーコード（PT409）への移行', () => {
  it('40001 を使わない（PostgREST が再試行する対象になるため）', () => {
    expect(body).not.toMatch(/'40001'/);
  });

  it('業務上の競合の12か所を PT409 にする', () => {
    expect(body.match(/'PT409'/g)).toHaveLength(12);
  });

  it.each(FUNCTIONS)('%s の定義を置き換える', (name) => {
    expect(body).toMatch(new RegExp(`create or replace function public\\.${name}\\(`, 'i'));
  });

  it('権限・所有者・実行設定を変える文を含まない', () => {
    expect(body).not.toMatch(/\b(grant|revoke|alter|drop)\b/i);
  });

  it.each([
    '20261110_stage4_plan_documents.sql',
    '20261112_stage3_strategy_books.sql',
    '20261113_stage4_use_draft_migration.sql',
  ])('後日適用する pending の %s も 40001 を含まない', (file) => {
    const pending = fs.readFileSync(path.join(root, 'supabase', 'pending', file), 'utf8');
    const code = pending.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/'40001'/);
  });
});
