import fs from 'node:fs';
import path from 'node:path';

const sql = fs.readFileSync(path.join(__dirname, '20261207000000_story_answers2_legacy_read_only.sql'), 'utf8').toLowerCase();

describe('story_answers2のlegacy read-only ACL migration', () => {
  it('authenticatedのlegacy readを保ち、独立書き込み権限を落とす', () => {
    expect(sql).toContain('grant select on table public.story_answers2 to authenticated');
    expect(sql).toContain('revoke all privileges on table public.story_answers2 from authenticated');
    expect(sql).toContain('has_column_privilege(\'anon\'');
    expect(sql).toContain('has_column_privilege(\'authenticated\'');
    expect(sql).toContain('revoke %s (%i) on table public.story_answers2');
  });
  it('service_roleを確認し、legacy行を変更せず、既存policy/RLSを変更しない', () => {
    expect(sql).toContain("has_table_privilege('service_role'");
    expect(sql).not.toMatch(/\b(insert into|update public\.story_answers2|delete from public\.story_answers2|truncate public\.story_answers2)\b/);
    expect(sql).not.toMatch(/\b(create|alter|drop) policy\b/);
    expect(sql).toContain('create trigger trg_guard_ambiguous_story_answers2_empty');
    expect(sql).toContain('using errcode = \'pt409\'');
  });
});
