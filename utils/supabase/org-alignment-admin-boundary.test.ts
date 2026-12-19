import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');

function listSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : [];
  });
}

const ADMIN_SIDE_FILES = [
  ...listSourceFiles(path.join(ROOT, 'app', 'api', 'org-alignment', 'admin')),
  path.join(ROOT, 'utils', 'supabase', 'org-alignment-server.ts'),
  path.join(ROOT, 'utils', 'supabase', 'org-alignment-shared-topics-server.ts'),
  path.join(ROOT, 'utils', 'supabase', 'org-alignment-publication-privacy.ts'),
];

describe('administrator-side org-alignment reads never expose the private draft', () => {
  it('covers the admin routes and admin server helpers', () => {
    expect(ADMIN_SIDE_FILES.length).toBeGreaterThan(3);
    const readsCases = ADMIN_SIDE_FILES.filter((file) => fs.readFileSync(file, 'utf8').includes("'org_alignment_cases'"));
    expect(readsCases.length).toBeGreaterThan(0);
  });

  it.each(ADMIN_SIDE_FILES.map((file) => [path.relative(ROOT, file), file] as const))(
    '%s does not select private_alignment_draft or all columns of org_alignment_cases',
    (_label, file) => {
      const source = fs.readFileSync(file, 'utf8');
      expect(source).not.toContain('private_alignment_draft');
      expect(source).not.toMatch(/from\('org_alignment_cases'\)[\s\S]{0,300}?select\(\s*'\*'/u);
    },
  );
});
