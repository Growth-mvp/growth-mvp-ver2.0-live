import { consultBlockFor, consultPayloadFor, consultProjectIdOf, consultPromptBlock, ConsultFocusSchema, type ConsultFocusEntry } from './consultFocus';

const stage2Screen = { pathname: '/stage2', area: 'stage' };
const orgScreen = { pathname: '/org-transformation', area: 'org' };
const names = { departmentNames: new Set(['営業部']), projectIds: new Set<string>(['p-1']) };

describe('consultBlockFor（相談の文脈の照合）', () => {
  it('未保存の回答を、保存状態と質問の意図つきで渡す', () => {
    const block = consultBlockFor(
      {
        pathname: '/stage2',
        stage: 2,
        question: { id: 'ch0-q1', title: '3〜5年後の顧客の困りごと', intent: '顧客の課題を特定する' },
        draft: { text: '配送の遅れが増えている', saved: false },
      },
      stage2Screen,
      names,
    );
    expect(block).toContain('段階：STAGE2');
    expect(block).toContain('画面上の設問：3〜5年後の顧客の困りごと');
    expect(block).toContain('画面上の設問の意図：顧客の課題を特定する');
    expect(block).toContain('入力中の回答（未保存）：');
    expect(block).toContain('<入力中の回答>\n配送の遅れが増えている\n</入力中の回答>');
    expect(block).toContain('正式な戦略データではありません');
  });

  it('閲覧情報として渡し、相談対象を確定するものではないと明示する', () => {
    const block = consultBlockFor(
      { pathname: '/cascade', stage: 3, departmentName: '営業部', projectId: 'p-1', projectTitle: '新規商談を増やす' },
      { pathname: '/cascade', area: 'stage' },
      names,
    );
    expect(block).toContain('【現在の閲覧情報');
    expect(block).not.toContain('【相談の文脈');
    expect(block).toContain('閲覧中の部門：営業部');
    expect(block).toContain('閲覧中の計画：新規商談を増やす');
    expect(block).not.toContain('対象の部門');
    expect(block).not.toContain('対象の計画');
    expect(block).toContain('相談対象を確定するものではありません');
  });

  it('組織変革ルームの文脈は渡さない', () => {
    expect(consultBlockFor({ pathname: '/org-transformation', draft: { text: '個人の話', saved: true } }, orgScreen, names)).toBe('');
  });

  it('画面が一致しない文脈は捨てる', () => {
    expect(consultBlockFor({ pathname: '/cascade', draft: { text: 'x', saved: true } }, stage2Screen, names)).toBe('');
    expect(consultBlockFor({ pathname: '/stage2' }, null, names)).toBe('');
  });

  it('戦略の部門に無い部門名は落とし、残りの文脈は使う', () => {
    const block = consultBlockFor(
      { pathname: '/cascade', stage: 3, departmentName: '存在しない部門', question: { title: '役まわり' } },
      { pathname: '/cascade', area: 'stage' },
      names,
    );
    expect(block).not.toContain('存在しない部門');
    expect(block).toContain('画面上の設問：役まわり');
  });

  it('入力中の回答は上限で切り詰め、保存済みは保存済みと表示する', () => {
    const parsed = ConsultFocusSchema.parse({
      pathname: '/cascade',
      draft: { text: 'あ'.repeat(3000), saved: true },
    });
    expect(parsed.draft?.text).toHaveLength(1200);
    expect(consultPromptBlock(parsed)).toContain('入力中の回答（保存済み）');
  });
});

describe('consultProjectIdOf（閲覧中の計画IDの照合）', () => {
  const projectIds = new Set(['p-1']);
  const raw = (pathname: string, projectId: string) => ({ pathname, projectId });

  it('画面が一致し、戦略に実在する計画IDだけを返す', () => {
    expect(consultProjectIdOf(raw('/cascade', 'p-1'), { pathname: '/cascade', area: 'stage' }, projectIds)).toBe('p-1');
  });

  it('画面が違う・戦略に無い計画・組織変革ルームは返さない', () => {
    expect(consultProjectIdOf(raw('/stage2', 'p-1'), { pathname: '/cascade', area: 'stage' }, projectIds)).toBeUndefined();
    expect(consultProjectIdOf(raw('/cascade', 'p-9'), { pathname: '/cascade', area: 'stage' }, projectIds)).toBeUndefined();
    expect(consultProjectIdOf(raw('/org-transformation', 'p-1'), orgScreen, projectIds)).toBeUndefined();
    expect(consultProjectIdOf(raw('/cascade', 'p-1'), null, projectIds)).toBeUndefined();
  });
});

describe('consultPayloadFor（送信時の文脈の選択）', () => {
  const entry: ConsultFocusEntry = {
    pathname: '/stage2',
    stage: 2,
    question: { title: '質問A' },
    draft: { text: '途中の回答', saved: false },
    strategyId: 's-1',
  };

  it('画面と戦略が一致する文脈だけを返し、戦略ID自体は送らない', () => {
    const payload = consultPayloadFor({ 'stage2-questions': entry }, '/stage2', 's-1');
    expect(payload).toEqual({ pathname: '/stage2', stage: 2, question: { title: '質問A' }, draft: { text: '途中の回答', saved: false } });
    expect(payload).not.toHaveProperty('strategyId');
  });

  it('画面を離れた・戦略が違う場合は文脈を返さない', () => {
    expect(consultPayloadFor({ 'stage2-questions': entry }, '/cascade', 's-1')).toBeUndefined();
    expect(consultPayloadFor({ 'stage2-questions': entry }, '/stage2', 's-2')).toBeUndefined();
    expect(consultPayloadFor({}, '/stage2', 's-1')).toBeUndefined();
  });

  it('組織変革ルームの画面からは文脈を送らない', () => {
    const orgEntry = { ...entry, pathname: '/org-transformation' };
    expect(consultPayloadFor({ x: orgEntry }, '/org-transformation', 's-1')).toBeUndefined();
  });
});

describe('consultPayloadFor（同じ画面の複数の登録を統合する）', () => {
  it('項目は未保存を先頭にして上限まで残し、単一の値は最初の登録を使う', () => {
    const many = (prefix: string, saved: boolean) =>
      Array.from({ length: 8 }, (_, i) => ({ label: `${prefix}${i}`, value: 'v', saved }));
    const payload = consultPayloadFor(
      {
        a: { pathname: '/cascade', stage: 3, section: '戦略書', departmentName: '営業部', strategyId: 's-1', items: many('保存', true) },
        b: { pathname: '/cascade', stage: 3, section: '部門間の調整', strategyId: 's-1', items: many('未保存', false), draft: { text: '途中', saved: false } },
      },
      '/cascade',
      's-1',
    );
    expect(payload?.section).toBe('戦略書 / 部門間の調整');
    expect(payload?.departmentName).toBe('営業部');
    expect(payload?.draft?.text).toBe('途中');
    expect(payload?.items).toHaveLength(12);
    expect(payload?.items?.slice(0, 8).every((i) => !i.saved)).toBe(true);
  });
});
