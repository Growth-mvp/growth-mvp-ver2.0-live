import {
  CONSENT_WITHOUT_PROPOSAL_NOTE,
  PROPOSAL_TTL_MS,
  consentWithoutProposal,
  declinedProposalKeysOf,
  decideProposalReply,
  isProposalConsent,
  closeOtherOpenIssues,
  isExplicitIssueInstruction,
  isProposalRegistration,
  newTopicSince,
  openIssueProposalsOf,
  openProposalMessageOf,
  parseProposedOp,
  proposalKeyOf,
  registrationTargetOf,
  type ChatProposal,
} from './proposal';

const ID = { userId: 'u1', companyId: 'c1', strategyId: 's1' };
const OP = { kind: 'ceo.append' as const, text: '収益性を高め、社員の給与を上げられる会社にする' };

function proposalOf(over: Partial<ChatProposal> = {}): ChatProposal {
  return {
    status: 'open',
    op: OP,
    key: proposalKeyOf(OP),
    ...ID,
    signature: '"既存の思い"',
    createdAt: 1_000,
    expiresAt: 1_000 + PROPOSAL_TTL_MS,
    ...over,
  };
}

describe('同意の判定', () => {
  it.each(['はい', 'お願いします', 'お願いします。', 'そうして', 'そうしてください', 'はい、お願いします', 'ぜひお願いします', 'OK'])(
    '「%s」は同意',
    (text) => {
      expect(isProposalConsent(text)).toBe(true);
    },
  );

  it.each([
    'はい、でも登録しないで',
    'お願いしますけど、やっぱりやめて',
    '売上の話をしたい',
    'お願いします。ところで売上は？',
    'いいえ',
    '',
  ])('「%s」は同意ではない', (text) => {
    expect(isProposalConsent(text)).toBe(false);
  });
});

describe('提案への返事の扱い', () => {
  const now = 2_000;

  it('同意で、対象・期限・内容が提案時のままなら反映する', () => {
    expect(decideProposalReply({ proposal: proposalOf(), text: 'お願いします', now, identity: ID, signatureNow: '"既存の思い"' })).toEqual({
      kind: 'accept',
    });
  });

  it('否定は、反映せず提案を断られたものとして閉じる', () => {
    expect(decideProposalReply({ proposal: proposalOf(), text: 'はい、でも登録しないで', now, identity: ID, signatureNow: '"既存の思い"' })).toEqual({
      kind: 'decline',
    });
  });

  it('話題が変わった発言は、反映せず提案は残す（指示語・同意の対象は確認してから決める）', () => {
    expect(decideProposalReply({ proposal: proposalOf(), text: '売上の見通しを教えて', now, identity: ID, signatureNow: '"既存の思い"' })).toEqual({
      kind: 'hold',
    });
  });

  it('有効期限が切れていれば、同意でも反映しない', () => {
    const late = 1_000 + PROPOSAL_TTL_MS + 1;
    expect(decideProposalReply({ proposal: proposalOf(), text: 'お願いします', now: late, identity: ID, signatureNow: '"既存の思い"' })).toEqual({
      kind: 'discard',
      reason: 'expired',
    });
  });

  it('提案の後に対象の内容が変わっていれば、同意でも反映しない', () => {
    expect(decideProposalReply({ proposal: proposalOf(), text: 'お願いします', now, identity: ID, signatureNow: '"手で書き換えた思い"' })).toEqual({
      kind: 'discard',
      reason: 'changed',
    });
  });

  it('「では登録して」は、提案時の内容のまま反映する（同意と同じ扱い）', () => {
    expect(decideProposalReply({ proposal: proposalOf(), text: 'なるほど。では登録して', now, identity: ID, signatureNow: '"既存の思い"' })).toEqual({
      kind: 'accept',
    });
  });

  it('提案の理由を聞く質問は、提案を閉じずに保持する', () => {
    expect(decideProposalReply({ proposal: proposalOf(), text: 'なぜそれが課題なの？', now, identity: ID, signatureNow: '"既存の思い"' })).toEqual({
      kind: 'hold',
    });
  });

  it('企業・戦略・利用者が違えば、同意でも反映しない', () => {
    for (const identity of [{ ...ID, companyId: 'c2' }, { ...ID, strategyId: 's2' }, { ...ID, userId: 'u2' }]) {
      expect(decideProposalReply({ proposal: proposalOf(), text: 'お願いします', now, identity, signatureNow: '"既存の思い"' })).toEqual({
        kind: 'discard',
        reason: 'scope',
      });
    }
  });
});

describe('提案の鍵と形', () => {
  it('内容が同じなら同じ鍵、内容が違えば別の鍵（キーの順は問わない）', () => {
    const key = proposalKeyOf(OP);
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(proposalKeyOf({ text: OP.text, kind: 'ceo.append' } as typeof OP)).toBe(key);
    expect(proposalKeyOf({ ...OP, text: '別の文' })).not.toBe(key);
  });

  it('画面から戻された操作は、形の合うものだけ受け付ける', () => {
    expect(parseProposedOp({ kind: 'ceo.append', text: 'x' })).toEqual({ kind: 'ceo.append', text: 'x' });
    expect(parseProposedOp({ kind: 'stage1.issue', title: '' })).toBeNull();
    expect(parseProposedOp('ceo.append')).toBeNull();
    expect(parseProposedOp(null)).toBeNull();
  });
});

describe('相談の中での提案の探し方', () => {
  const open = proposalOf();

  it('同じ相談で、直前のAIの回答の提案が開いていれば返す', () => {
    const messages = [
      { role: 'user' as const, content: '思いを整理したい', execKey: 'k1' },
      { role: 'assistant' as const, content: '追記しましょうか？', consultKey: 'k1', operationProposal: open },
    ];
    expect(openProposalMessageOf(messages, 'k1')).toBe(messages[1]);
  });

  it('確認の質問への回答（提案のない回答）が挟まっても、最後の提案が開いていれば返す', () => {
    const messages = [
      { role: 'user' as const, content: 'この課題を登録しましょうか？', execKey: 'k1' },
      { role: 'assistant' as const, content: '経営課題として記録しましょうか？', consultKey: 'k1', operationProposal: open },
      { role: 'user' as const, content: 'なぜそれが課題なの？', execKey: 'k1' },
      { role: 'assistant' as const, content: '売上と利益の関係が見えにくいためです。', consultKey: 'k1' },
    ];
    expect(openProposalMessageOf(messages, 'k1')).toBe(messages[1]);
  });

  it('別の相談の提案は返さない。閉じた提案も返さない', () => {
    const messages = [
      { role: 'assistant' as const, content: '追記しましょうか？', consultKey: 'k2', operationProposal: open },
      { role: 'assistant' as const, content: '別の相談', consultKey: 'k1', operationProposal: { ...open, status: 'closed' as const } },
    ];
    expect(openProposalMessageOf(messages, 'k1')).toBeNull();
    expect(openProposalMessageOf(messages, 'k2')).toBe(messages[0]);
  });

  it('否定された提案の鍵だけを、同じ相談の中から集める（重複は1つにする）', () => {
    const declined = { ...open, status: 'declined' as const };
    const messages = [
      { role: 'assistant' as const, content: 'a', consultKey: 'k1', operationProposal: declined },
      { role: 'assistant' as const, content: 'b', consultKey: 'k1', operationProposal: declined },
      { role: 'assistant' as const, content: 'c', consultKey: 'k2', operationProposal: declined },
      { role: 'assistant' as const, content: 'd', consultKey: 'k1', operationProposal: open },
    ];
    expect(declinedProposalKeysOf(messages, 'k1')).toEqual([open.key]);
  });
});

describe('開いている経営課題の提案が複数あるとき', () => {
  const issue = (title: string) => {
    const op = { kind: 'stage1.issue' as const, title, description: `${title}の説明` };
    return proposalOf({ op, key: proposalKeyOf(op) });
  };
  const msg = (title: string, over: Partial<ChatProposal> = {}) => ({
    role: 'assistant' as const,
    content: `「${title}」を記録しましょうか？`,
    consultKey: 'k1',
    operationProposal: { ...issue(title), ...over },
  });

  it('開いている経営課題の提案を、新しい順に、内容の重複を除いて返す', () => {
    const a = msg('課題A');
    const b = msg('課題B');
    const closed = msg('課題C', { status: 'closed' });
    const messages = [a, b, closed, msg('課題B')];
    expect(openIssueProposalsOf(messages, 'k1').map((m) => m.operationProposal.op.kind === 'stage1.issue' && m.operationProposal.op.title)).toEqual(['課題B', '課題A']);
  });

  it('選ばれた課題以外の開いている課題の提案は閉じる（古い提案を後で自動的に選ばない）', () => {
    const a = msg('課題A');
    const b = msg('課題B');
    const closedA = closeOtherOpenIssues([a, b], 'k1', b.operationProposal.key);
    expect(closedA[0].operationProposal.status).toBe('closed');
    expect(closedA[1].operationProposal.status).toBe('open');
    expect(openIssueProposalsOf(closedA, 'k1')).toHaveLength(1);
  });

  it('候補が一つなら、その提案に決まる', () => {
    const a = msg('課題A');
    expect(registrationTargetOf('これを登録して', [a], null)).toEqual({ kind: 'chosen', message: a });
  });

  it('候補が複数で、指示語だけなら、候補名を示して確認する', () => {
    const a = msg('課題A');
    const b = msg('課題B');
    expect(registrationTargetOf('これを登録して', [b, a], null)).toEqual({ kind: 'ask', titles: ['課題B', '課題A'], topic: null });
  });

  it('候補が複数でも、題名で指定すれば、その提案に決まる', () => {
    const a = msg('課題A');
    const b = msg('課題B');
    expect(registrationTargetOf('課題Bを登録して', [b, a], null)).toEqual({ kind: 'chosen', message: b });
  });

  it('候補が一つでも、提案の後に新しい話題が出ていれば、指示語の対象は曖昧なので一度確認する', () => {
    const a = msg('課題A');
    expect(registrationTargetOf('これを登録して', [a], '営業の教育も話題になっています')).toEqual({
      kind: 'ask',
      titles: ['課題A'],
      topic: '営業の教育も話題になっています',
    });
  });

  it('「経営課題として〇〇を追加して」は、指示語の登録ではなく明示の依頼', () => {
    expect(isExplicitIssueInstruction('経営課題として営業担当の育成が遅れていることを追加して')).toBe(true);
    expect(isExplicitIssueInstruction('これを経営課題として登録してください')).toBe(false);
    expect(isProposalRegistration('経営課題として営業担当の育成が遅れていることを追加して')).toBe(false);
    expect(isProposalRegistration('では登録して')).toBe(true);
  });

  it('提案の後の新しい話題を見つける（問い・依頼・同意は話題にしない）', () => {
    const a = msg('課題A');
    const later = { role: 'user' as const, content: '営業の教育も話題になっています', execKey: 'k1' };
    expect(newTopicSince([a, { role: 'user' as const, content: 'なぜそれが課題なの？', execKey: 'k1' }, later], a, 'k1')).toBe(
      '営業の教育も話題になっています',
    );
    expect(newTopicSince([a, { role: 'user' as const, content: 'では登録して', execKey: 'k1' }], a, 'k1')).toBeNull();
  });

  it('新しい話題がなければ、候補一つは決まる（既存の振る舞い）', () => {
    const a = msg('課題A');
    expect(registrationTargetOf('では登録して', [a], null)).toEqual({ kind: 'chosen', message: a });
  });
});

describe('同意されたが提案が保持されていない場合', () => {
  const asked = 'この考えをSTAGE2の『経営者の思い』に追記しておきましょうか？';

  it('直前に反映の問いかけがあり、提案が保持されていない同意だけを対象にする', () => {
    expect(consentWithoutProposal({ lastUser: 'お願いします', previousAssistant: asked, openProposal: false })).toBe(true);
    expect(consentWithoutProposal({ lastUser: 'お願いします', previousAssistant: asked, openProposal: true })).toBe(false);
    expect(consentWithoutProposal({ lastUser: 'お願いします', previousAssistant: '他に知りたいことは？', openProposal: false })).toBe(false);
    expect(consentWithoutProposal({ lastUser: '売上の話をしたい', previousAssistant: asked, openProposal: false })).toBe(false);
  });

  it('AIへの指示は、反映したと言わせず、案の出し直しを求める', () => {
    expect(CONSENT_WITHOUT_PROPOSAL_NOTE).toContain('反映したことにしてはならない');
    expect(CONSENT_WITHOUT_PROPOSAL_NOTE).toContain('<<PROPOSE');
  });
});
