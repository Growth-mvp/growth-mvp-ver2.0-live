import { outreachCardOf, outreachKeyOf, readOutreachShown, recordOutreachShown } from './personalOutreach';
import { pickCompanionCard } from './companionCardPriority';
import type { CompanionAction } from './companionEngine';

const input = { companyId: 'company-1', userId: 'user-1', departmentName: '営業部', positionLabel: '現場社員・専門職' };

function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

const card = (key: string): CompanionAction => ({
  kind: 'advice', key, title: 't', message: '', href: '', linkLabel: '', canEdit: true, steps: [],
});

describe('outreachCardOf', () => {
  it('offers help without asserting a problem, and uses only the department and profile', () => {
    const c = outreachCardOf(input);
    expect(c.message).toBe('営業部の方針を踏まえて、あなたの業務で改善できそうなことや、仕事上の課題を一緒に考えましょうか？');
    expect(c.consultPrompt).toContain('現場社員・専門職として');
    expect(c.key).toBe(outreachKeyOf(input));
  });

  it('keeps a generic offer when the department is unknown', () => {
    const c = outreachCardOf({ ...input, departmentName: null, positionLabel: null });
    expect(c.message).toBe('あなたの業務で改善できそうなことや、仕事上の課題を一緒に考えましょうか？');
    expect(c.consultPrompt).toBe('私の業務で改善できそうなことや、仕事上の課題を一緒に整理してください。');
  });

  it('changes the key when the department or the profile changes, so a changed context is offered again', () => {
    expect(outreachKeyOf(input)).not.toBe(outreachKeyOf({ ...input, departmentName: '製造部' }));
    expect(outreachKeyOf(input)).not.toBe(outreachKeyOf({ ...input, positionLabel: null }));
  });
});

describe('recordOutreachShown', () => {
  it('remembers the offered context per user and company', () => {
    const storage = memoryStorage();
    const key = outreachKeyOf(input);
    expect(readOutreachShown(storage, 'user-1', 'company-1')).toBeNull();
    recordOutreachShown(storage, 'user-1', 'company-1', key);
    expect(readOutreachShown(storage, 'user-1', 'company-1')).toBe(key);
    expect(readOutreachShown(storage, 'user-1', 'company-2')).toBeNull();
    expect(readOutreachShown(storage, 'user-2', 'company-1')).toBeNull();
  });
});

describe('pickCompanionCard with the outreach slot', () => {
  it('shows the outreach before a non-serious check when the member has no project', () => {
    const outreach = outreachCardOf(input);
    const picked = pickCompanionCard({ risk: { card: card('RISK:none'), serious: false }, advice: null, progress: null, outreach });
    expect(picked?.key).toBe(outreach.key);
  });

  it('never replaces a serious risk, a milestone advice, or a progress card with the outreach', () => {
    const outreach = outreachCardOf(input);
    expect(pickCompanionCard({ risk: { card: card('RISK:x'), serious: true }, advice: null, progress: null, outreach })?.key).toBe('RISK:x');
    expect(pickCompanionCard({ risk: null, advice: card('ADVICE:x'), progress: null, outreach })?.key).toBe('ADVICE:x');
    expect(pickCompanionCard({ risk: null, advice: null, progress: card('PROGRESS:x'), outreach })?.key).toBe('PROGRESS:x');
  });
});
