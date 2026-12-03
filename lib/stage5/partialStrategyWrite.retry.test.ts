import { patchStrategyDepartments, type StrategyIo } from './partialStrategyWrite';

/* 版番号の競合で再試行するとき、判定（apply）は毎回、再取得した内容で呼ばれる */
function fakeIo(reads: unknown[][]) {
  let read = 0;
  const writes: Array<{ expectedRevision: number }> = [];
  const io: StrategyIo = {
    async read() {
      const departments = reads[Math.min(read, reads.length - 1)];
      read += 1;
      return { row: { id: 'row-1', revision: read, departments }, error: null };
    },
    async write({ expectedRevision }) {
      writes.push({ expectedRevision });
      // 1回目は、別の利用者の更新で版番号が変わっていたため、保存されない（競合）
      return writes.length === 1 ? { row: null, error: null } : { row: { id: 'row-1', revision: expectedRevision + 1, departments: [] }, error: null };
    },
  };
  return { io, writes, reads: () => read };
}

describe('部分保存：競合の再試行で、判定を再取得した内容で行う', () => {
  it('再試行のたびに、最新の内容で判定し、保存は最新の版番号で行う', async () => {
    const first = [{ id: 'p1', ownerUserId: 'u-old' }];
    const second = [{ id: 'p1', ownerUserId: 'u-new' }];
    const fake = fakeIo([first, second]);
    const seen: string[] = [];
    const out = await patchStrategyDepartments(fake.io, {
      companyId: 'c1',
      actorId: 'u-new',
      apply: (departments) => {
        seen.push(String((departments[0] as { ownerUserId: string }).ownerUserId));
        return { ok: true, departments };
      },
    });
    expect(out.ok).toBe(true);
    expect(seen).toEqual(['u-old', 'u-new']);
    expect(fake.writes.map((w) => w.expectedRevision)).toEqual([1, 2]);
  });

  it('再取得した内容で条件を満たさなければ、保存せず理由を返す（2回目は書き込まない）', async () => {
    const fake = fakeIo([[{ id: 'p1' }], [{ id: 'p1', stopped: true }]]);
    const out = await patchStrategyDepartments(fake.io, {
      companyId: 'c1',
      actorId: 'u1',
      apply: (departments) => {
        const stopped = (departments[0] as { stopped?: boolean }).stopped === true;
        return stopped ? { ok: false, reason: 'denied:after-stop' } : { ok: true, departments };
      },
    });
    expect(out).toEqual({ ok: false, reason: 'denied:after-stop' });
    expect(fake.writes.length).toBe(1);
  });
});
