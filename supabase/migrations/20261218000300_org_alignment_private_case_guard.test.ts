import fs from 'node:fs';
import path from 'node:path';

const SQL = fs.readFileSync(path.join(__dirname, '20261218000300_org_alignment_private_case_guard.sql'), 'utf8');

describe('private org-alignment case access migration', () => {
  it('does not widen direct select for administrators and keeps private cases protected from update and delete', () => {
    expect(SQL).not.toMatch(/FOR SELECT/u);
    expect(SQL).not.toMatch(/org_alignment_cases_select_company_scoped/u);
    expect(SQL).toMatch(/org_alignment_cases_update_company_scoped[\s\S]*?visibility_mode <> 'private'/u);
    expect(SQL).toMatch(/org_alignment_cases_delete_company_scoped[\s\S]*?visibility_mode <> 'private' AND fn_is_company_admin/u);
    expect(SQL).toContain('org_alignment_case_owners');
  });
});
