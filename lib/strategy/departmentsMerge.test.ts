import { assessRevisionAdvance, mergeDepartmentsForConflict, mergeStrategySnapshots } from './departmentsMerge';

const proj = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: `案${id}`, okrs: [], ...extra });
const dept = (projects: any[], extra: Record<string, unknown> = {}) => ({ name: '営業部', mission: '顧客を広げる', projects, ...extra });

describe('別々のプロジェクトを、それぞれの利用者が変えた場合', () => {
  it('他の利用者の追加と、自分の編集の両方を残す', () => {
    const base = [dept([proj('p1')])];
    const local = [dept([proj('p1', { executionHumanInvestments: [{ id: 'h' }] })])];
    const server = [dept([proj('p1'), proj('p2')])];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.departments[0].projects.map((p: any) => p.id)).toEqual(['p1', 'p2']);
      expect(out.departments[0].projects[0].executionHumanInvestments).toEqual([{ id: 'h' }]);
    }
  });

  it('他の利用者が更新した OKR を、自分が触っていないプロジェクトで保持する', () => {
    const base = [dept([proj('p1', { okrs: [{ objective: 'a' }] })])];
    const local = [dept([proj('p1', { okrs: [{ objective: 'a' }] })])];
    const server = [dept([proj('p1', { okrs: [{ objective: 'a' }, { objective: 'b（他の人）' }] })])];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok && out.departments[0].projects[0].okrs).toEqual([{ objective: 'a' }, { objective: 'b（他の人）' }]);
  });

  it('部門の内容（ミッション）を自分だけが変えた場合は、自分の変更を残す', () => {
    const base = [dept([proj('p1')])];
    const local = [dept([proj('p1')], { mission: '自分の新しいミッション' })];
    const server = [dept([proj('p1'), proj('p2')])];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok && out.departments[0].mission).toBe('自分の新しいミッション');
    expect(out.ok && out.departments[0].projects.map((p: any) => p.id)).toEqual(['p1', 'p2']);
  });
});

describe('競合は同じIDの同じ項目に別値が入った場合に限る', () => {
  it('同じ施策内でも別項目への編集は双方を残す', () => {
    const base = [dept([proj('p1', { planStatus: 'draft' })])];
    const local = [dept([proj('p1', { planStatus: 'draft', executionHumanInvestments: [{ id: 'h' }] })])];
    const server = [dept([proj('p1', { planStatus: 'review' })])];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.departments[0].projects[0]).toMatchObject({ planStatus: 'review', executionHumanInvestments: [{ id: 'h' }] });
  });

  it('部門の同じ項目を両方が違う内容に変えたら、競合として返す', () => {
    const base = [dept([])];
    const local = [dept([], { mission: '自分' })];
    const server = [dept([], { mission: '他の人' })];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.conflicts[0]).toMatchObject({ departmentName: '営業部', title: '同じ項目が別々に更新されました' });
  });

  it('両方が同じ内容に変えたなら、競合にしない', () => {
    const base = [dept([proj('p1')])];
    const changed = [dept([proj('p1', { planStatus: 'review' })])];
    expect(mergeDepartmentsForConflict({ base, local: changed, server: changed }).ok).toBe(true);
  });
});

describe('削除', () => {
  it('自分が消したプロジェクトは、他の利用者が触っていなければ消える', () => {
    const base = [dept([proj('p1'), proj('p2')])];
    const local = [dept([proj('p1')])];
    const server = [dept([proj('p1'), proj('p2')])];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok && out.departments[0].projects.map((p: any) => p.id)).toEqual(['p1']);
  });

  it('他の利用者が消したプロジェクトを、自分が触っていなければ消したままにする', () => {
    const base = [dept([proj('p1'), proj('p2')])];
    const local = [dept([proj('p1'), proj('p2')])];
    const server = [dept([proj('p1')])];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok && out.departments[0].projects.map((p: any) => p.id)).toEqual(['p1']);
  });

  it('他の利用者が消したプロジェクトを、自分が編集していたら競合にする', () => {
    const base = [dept([proj('p1')])];
    const local = [dept([proj('p1', { executionHumanInvestments: [{ id: 'h' }] })])];
    const server = [dept([])];
    expect(mergeDepartmentsForConflict({ base, local, server }).ok).toBe(false);
  });
});

describe('追加された部門', () => {
  it('他の利用者が追加した部門、自分が追加した部門は、どちらも残す', () => {
    const base = [dept([])];
    const local = [dept([]), { name: '開発部', projects: [proj('d1')] }];
    const server = [dept([]), { name: '総務部', projects: [proj('g1')] }];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok && out.departments.map((d: any) => d.name)).toEqual(['営業部', '総務部', '開発部']);
  });
});

describe('revision の進みの判定', () => {
  it('進んでいれば advanced、進んでいなければ not_advanced、不明なら unknown', () => {
    expect(assessRevisionAdvance({ before: 5, after: 6 })).toBe('advanced');
    expect(assessRevisionAdvance({ before: 5, after: 5 })).toBe('not_advanced');
    expect(assessRevisionAdvance({ before: undefined, after: 5 })).toBe('unknown');
    expect(assessRevisionAdvance({ before: 5, after: undefined })).toBe('unknown');
  });
});

describe('DB を通して返された JSON（キーの並びが変わる）', () => {
  it('キーの並びだけが違う同じプロジェクトは、変更として扱わない（誤った競合を作らない）', () => {
    const base = [dept([{ id: 'p1', title: '既存', planStatus: 'approved', executionHumanInvestments: [{ id: 'h1' }], okrs: [] }])];
    const local = [dept([{ id: 'p1', title: '既存', planStatus: 'approved', executionHumanInvestments: [{ id: 'h1' }, { id: 'h2' }], okrs: [] }])];
    const server = [
      dept([
        { okrs: [], title: '既存', id: 'p1', executionHumanInvestments: [{ id: 'h1' }], planStatus: 'approved' },
        { id: 'added', title: '追加', okrs: [] },
      ]),
    ];
    const out = mergeDepartmentsForConflict({ base, local, server });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.departments[0].projects.map((p: any) => p.id)).toEqual(['p1', 'added']);
  });
});

describe('IDを使った部門・施策・KRの三者マージ', () => {
  const snapshot = (departments: any[]) => ({ departments, revision: 1 });

  it('配列順が変わっても一意IDで突き合わせ、異なるKR項目の編集を両方残す', () => {
    const base = [{ id: 'd-1', name: '営業', projects: [{ id: 'p-1', title: '拡販', okrsV2: [
      { id: 'kr-1', label: '受注', target: 10, actual: { value: 1 } },
      { id: 'kr-2', label: '単価', target: 20 },
    ] }] }];
    const local = [{ id: 'd-1', name: '営業', projects: [{ id: 'p-1', title: '拡販', okrsV2: [
      { id: 'kr-2', label: '単価', target: 20 },
      { id: 'kr-1', label: '受注', target: 10, actual: { value: 2 } },
    ] }] }];
    const server = [{ id: 'd-1', name: '営業', projects: [{ id: 'p-1', title: '拡販', okrsV2: [
      { id: 'kr-1', label: '受注', target: 12, actual: { value: 1 } },
      { id: 'kr-2', label: '単価', target: 20 },
    ] }] }];

    const result = mergeStrategySnapshots({ base: snapshot(base), local: snapshot(local), server: snapshot(server) });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const krs = result.snapshot.departments[0].projects[0].okrsV2;
      expect(krs.find((x: any) => x.id === 'kr-1')).toMatchObject({ target: 12, actual: { value: 2 } });
      expect(krs.map((x: any) => x.id)).toEqual(['kr-2', 'kr-1']);
    }
  });

  it('同一IDの同一項目が別々の値に変わった場合は競合にする', () => {
    const base = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [{ id: 'k', target: 10 }] }] }]);
    const local = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [{ id: 'k', target: 12 }] }] }]);
    const server = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [{ id: 'k', target: 15 }] }] }]);
    expect(mergeStrategySnapshots({ base, local, server }).ok).toBe(false);
  });

  it('削除対編集を競合にし、IDを復活・消去しない', () => {
    const base = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [{ id: 'k', target: 10 }] }] }]);
    const local = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [] }] }]);
    const server = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [{ id: 'k', target: 11 }] }] }]);
    expect(mergeStrategySnapshots({ base, local, server }).ok).toBe(false);
  });

  it('同じIDを双方が追加して内容が異なる場合は競合にする', () => {
    const base = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [] }] }]);
    const local = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [{ id: 'k', target: 10 }] }] }]);
    const server = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', okrsV2: [{ id: 'k', target: 12 }] }] }]);
    expect(mergeStrategySnapshots({ base, local, server }).ok).toBe(false);
  });

  it('IDのないKPI配列を両側が変更した場合は位置で推測せず競合にする', () => {
    const base = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', kpis: ['受注'] }] }]);
    const local = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', kpis: ['受注', '継続'] }] }]);
    const server = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p', title: 'P', kpis: ['受注', '単価'] }] }]);
    expect(mergeStrategySnapshots({ base, local, server }).ok).toBe(false);
  });

  it('旧形式のIDなし施策へ一方が安定IDを付け、他方が後続編集した状態をタイトル一意時だけ結び付ける', () => {
    const base = snapshot([{ id: 'd', name: 'D', projects: [{ title: 'P', planStatus: 'draft' }] }]);
    const local = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p-new', title: 'P edited', planStatus: 'draft' }] }]);
    const server = snapshot([{ id: 'd', name: 'D', projects: [{ id: 'p-new', title: 'P', planStatus: 'draft' }] }]);
    const result = mergeStrategySnapshots({ base, local, server });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.snapshot.departments[0].projects[0]).toMatchObject({ id: 'p-new', title: 'P edited' });
  });

  it('同名部門は既存IDとlegacy IDが混在していても自動マージしない', () => {
    const base = snapshot([{ id: 'canonical-d', name: '営業', projects: [] }, { name: '営業', projects: [] }]);
    const result = mergeStrategySnapshots({ base, local: snapshot(base.departments), server: snapshot(base.departments) });
    expect(result.ok).toBe(false);
  });

  it('IDのない部門名を一方だけ変更した場合は、他方が編集していなければ変更を保つ', () => {
    const base = snapshot([{ name: '営業', projects: [] }]);
    const local = snapshot([{ name: '営業第一', projects: [] }]);
    const result = mergeStrategySnapshots({ base, local, server: base });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.snapshot.departments[0]).toMatchObject({ id: 'legacy-dept:%E5%96%B6%E6%A5%AD%E7%AC%AC%E4%B8%80', name: '営業第一' });
  });

  it('IDのない部門名変更と他方の同部門編集が重なれば競合として停止する', () => {
    const base = snapshot([{ name: '営業', projects: [{ id: 'p', title: 'P', objective: 'old' }] }]);
    const local = snapshot([{ name: '営業第一', projects: [{ id: 'p', title: 'P', objective: 'old' }] }]);
    const server = snapshot([{ name: '営業', projects: [{ id: 'p', title: 'P', objective: 'new' }] }]);
    expect(mergeStrategySnapshots({ base, local, server }).ok).toBe(false);
  });
});
