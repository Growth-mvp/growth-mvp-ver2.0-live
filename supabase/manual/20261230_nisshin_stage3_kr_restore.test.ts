import fs from 'node:fs';
import path from 'node:path';

const SQL = (name: string) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const PRECHECK = SQL('20261230_nisshin_stage3_kr_precheck.sql');
const RESTORE = SQL('20261230_nisshin_stage3_kr_restore.sql');
const POSTCHECK = SQL('20261230_nisshin_stage3_kr_postcheck.sql');
const ROLLBACK = SQL('20261230_nisshin_stage3_kr_rollback.sql');

describe('日本製罐の対象限定KR復元SQL', () => {
  it('隔離DBで事前照合・復元・事後照合・切り戻しを通す', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE public.strategy_data (id uuid primary key, company_id uuid, revision integer, departments jsonb);
        CREATE TABLE public.stage3_strategy_books (strategy_id uuid, company_id uuid, version integer, state jsonb);
        CREATE TABLE public.stage4_plan_documents (company_id uuid, strategy_id uuid, project_id text, version integer, adopted boolean, started boolean, ai_draft jsonb);
        INSERT INTO public.strategy_data VALUES (
          'a829c46e-b8b0-4c8e-bdad-a590a6bbe8e3', '13ebfcc1-a6dc-4cda-98a9-8a218b136059', 512,
          '[{"id":"d","projects":[{"id":"p-np-5d6aa831","title":"缶","okrs":[{"objective":"旧","keyResults":["[object Object]","[object Object]","[object Object]"]}],"okrsV2":[],"financeEffect":null,"financeEffects":null,"executionHumanInvestments":null},{"id":"p-np-e4103049","title":"不動産","okrs":[{"objective":"旧","keyResults":["[object Object]","[object Object]","[object Object]"]}],"okrsV2":[],"financeEffect":null,"financeEffects":null,"executionHumanInvestments":null}]}]'
        );
        INSERT INTO public.stage3_strategy_books VALUES (
          'a829c46e-b8b0-4c8e-bdad-a590a6bbe8e3', '13ebfcc1-a6dc-4cda-98a9-8a218b136059', 3,
          '{"drafts":[{"draftId":"draft-de96e627-674b-4093-89e0-92d1ea3cec44","newProjects":[
            {"candidateId":"np-5d6aa831","project":{"okrs":[{"keyResults":[{"label":"KR A","kind":"QUALITY","unit":"%","target":null,"current":null,"due":null,"measurementMethod":"monthly"},{"label":"KR B","unit":"件"},{"label":"KR C","unit":"円"}]}]}},
            {"candidateId":"np-e4103049","project":{"okrs":[{"keyResults":[{"label":"KR D","kind":"QUALITY","unit":"%"},{"label":"KR E","unit":"件"},{"label":"KR F","unit":"円"}]}]}}
          ]}]}'
        );
        INSERT INTO public.stage4_plan_documents VALUES
          ('13ebfcc1-a6dc-4cda-98a9-8a218b136059','a829c46e-b8b0-4c8e-bdad-a590a6bbe8e3','p-np-5d6aa831',3,true,true,'{"executionStartable":false,"section3":{"kpis":[{"label":"KR A","target":null}]}}'),
          ('13ebfcc1-a6dc-4c8e-bdad-a590a6bbe8e3','a829c46e-b8b0-4c8e-bdad-a590a6bbe8e3','p-np-e4103049',3,true,true,'{"executionStartable":false,"section3":{"kpis":[{"label":"KR D","target":null}]}}');
      `);
      const before = await db.query('SELECT departments FROM public.strategy_data');
      expect((await db.query(PRECHECK)).rows).toHaveLength(2);
      await db.exec(`UPDATE public.strategy_data SET revision=511`);
      await expect(db.exec(RESTORE)).rejects.toThrow('expected strategy revision 512');
      await db.exec('ROLLBACK');
      expect((await db.query('SELECT departments FROM public.strategy_data')).rows).toEqual(before.rows);
      await db.exec(`UPDATE public.strategy_data SET revision=512`);
      await db.exec(RESTORE);
      const after = await db.query<{ departments: Array<{ projects: Array<Record<string, unknown>> }> }>('SELECT departments FROM public.strategy_data');
      const projects = after.rows[0].departments[0].projects;
      expect(projects[0].okrsV2).toHaveLength(3);
      expect((projects[0].okrsV2 as Array<Record<string, unknown>>)[0]).toMatchObject({ id: 'kr-np-5d6aa831-1', label: 'KR A', measurementMethod: 'monthly' });
      expect((projects[0].okrsV2 as Array<Record<string, unknown>>)[0].target).toBeNull();
      expect((await db.query(POSTCHECK)).rows).toHaveLength(2);
      await db.exec(ROLLBACK);
      const rolledBack = await db.query('SELECT departments FROM public.strategy_data');
      expect(rolledBack.rows).toEqual(before.rows);
    } finally {
      await db.close();
    }
  });
});
