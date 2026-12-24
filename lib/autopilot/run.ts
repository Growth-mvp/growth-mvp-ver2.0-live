import { z } from 'zod';
import {
  checkpointSchema, projectId, snapshotSchema, stage2Schema, stage3Schema, stage4Schema,
  type Checkpoint, type requestSchema,
} from './schema';

type Request = z.infer<typeof requestSchema>;
type Scope = Pick<Request, 'companyId' | 'strategyId'>;
export type Progress = { stage: 1 | 2 | 3 | 4; completed?: number; total?: number };

export async function runDraft({
  scope, initial, request, checkpoint, progress, prepareStage1,
}: {
  scope: Scope;
  initial?: Checkpoint;
  request: (body: Request) => Promise<unknown>;
  checkpoint: (draft: Checkpoint) => void;
  progress: (state: Progress) => void;
  prepareStage1?: (snapshot: Checkpoint['snapshot']) => Promise<Checkpoint['snapshot']>;
}): Promise<Checkpoint> {
  const publish = (draft: Checkpoint) => {
    const valid = checkpointSchema.parse(draft);
    checkpoint(valid);
    return valid;
  };
  let draft = initial;
  if (!draft || draft.snapshot.stage1Blockers?.length) {
    progress({ stage: 1 });
    const { snapshot } = z.object({ snapshot: snapshotSchema }).parse(await request({ ...scope, step: 'stage1' }));
    draft = publish({ snapshot, plans: [] });
    if (prepareStage1) draft = publish({ snapshot: await prepareStage1(snapshot), plans: [] });
  }
  if (draft.snapshot.stage1Blockers?.length) {
    throw new Error('STAGE1の入力または論点整理が未完了のため、STAGE2〜4の生成を保留しました。');
  }
  const continuation = {
    ...scope, revision: draft.snapshot.revision, asOfMonth: draft.snapshot.asOfMonth,
    publicData: draft.snapshot.publicData,
  };
  let strategy = draft.strategy;
  if (!strategy) {
    progress({ stage: 2 });
    strategy = z.object({ strategy: stage2Schema }).parse(await request({ ...continuation, step: 'stage2' })).strategy;
    draft = publish({ ...draft, strategy });
  }

  let departments = draft.departments;
  if (!departments) {
    progress({ stage: 3 });
    departments = z.object({ departments: stage3Schema })
      .parse(await request({ ...continuation, step: 'stage3', strategy })).departments;
    draft = publish({ ...draft, departments });
  }

  for (const { departmentId } of departments.departments) {
    const id = projectId(departmentId);
    if (draft.plans.some((existing) => existing.projectId === id)) continue;
    progress({ stage: 4, completed: draft.plans.length, total: departments.departments.length });
    const response = await request({ ...continuation, step: 'stage4', strategy, departments, departmentId });
    const plan = z.object({ projectId: z.literal(id), plan: stage4Schema }).parse(response);
    draft = publish({ ...draft, plans: [...draft.plans, plan] });
  }

  return draft;
}
