import JSZip from 'jszip';
import { Packer } from 'docx';

import { normalizeAlignmentDraft } from '@/lib/orgAlignment/alignmentDraft';
import { buildAlignmentDraftDocument } from '@/lib/orgAlignment/alignmentDraftWord';

async function documentXml(
  sections: Parameters<typeof buildAlignmentDraftDocument>[0],
  urgency?: Parameters<typeof buildAlignmentDraftDocument>[1],
): Promise<string> {
  const buffer = await Packer.toBuffer(buildAlignmentDraftDocument(sections, urgency));
  const zip = await JSZip.loadAsync(buffer);
  const file = zip.file('word/document.xml');
  if (!file) throw new Error('word/document.xml が見つかりません');
  return file.async('string');
}

describe('すり合わせ文のWord書き出し', () => {
  it('4見出しと編集後の本文を含む docx を生成する', async () => {
    const xml = await documentXml({
      facts: '会議で施策の優先順位が変わった',
      criteria: '相談者は現場の負荷を重視している',
      evidence: '判断の根拠となった数字を教えてほしい',
      agreement: '次の会議前に理由を共有する方法を決めたい',
    });

    const headings = ['事実', '双方の判断基準', '確認したい根拠', '合意したいこと'];
    let last = -1;
    for (const heading of headings) {
      const at = xml.indexOf(heading);
      expect(at).toBeGreaterThan(last);
      last = at;
    }
    expect(xml).toContain('会議で施策の優先順位が変わった');
    expect(xml).toContain('次の会議前に理由を共有する方法を決めたい');
  });

  it('空の項目は（未入力）として出力し、改行は段落に分ける', async () => {
    const xml = await documentXml({
      facts: '1行目\n2行目',
      criteria: '',
      evidence: '  ',
      agreement: '',
    });

    expect(xml).toContain('1行目');
    expect(xml).toContain('2行目');
    expect(xml.match(/（未入力）/g)?.length).toBe(3);
  });

  it('本文の特殊文字をXMLとして壊さない', async () => {
    const xml = await documentXml({
      facts: 'A & B <C> "D"',
      criteria: '',
      evidence: '',
      agreement: '',
    });

    expect(xml).toContain('A &amp; B &lt;C&gt;');
  });
});

describe('すり合わせ文のWord書式（読みやすさ）', () => {
  const SECTIONS = { facts: '事実の本文', criteria: '基準の本文', evidence: '根拠の本文', agreement: '合意の本文' };

  it('本文は11pt、見出しは13pt、タイトルは20ptで出力する（sz は half-point）', async () => {
    const xml = await documentXml(SECTIONS);
    expect(xml).toMatch(/<w:sz w:val="22"\/>/);
    expect(xml).toMatch(/<w:sz w:val="26"\/>/);
    expect(xml).toMatch(/<w:sz w:val="40"\/>/);
    expect(xml).not.toMatch(/<w:sz w:val="(1[0-9]|[0-9])"\/>/);
  });

  it('左右と上下の余白を2cm（1134twip）にする', async () => {
    const xml = await documentXml(SECTIONS);
    expect(xml).toContain('w:left="1134"');
    expect(xml).toContain('w:right="1134"');
    expect(xml).toContain('w:top="1134"');
  });

  it('注記は、自動送信・共有されないことと社内窓口の利用を示し、報告を妨げる表現を使わない', async () => {
    const xml = await documentXml(SECTIONS);
    expect(xml).toContain('自分用に編集でき、自動送信・共有されません。');
    expect(xml).toContain('該当する社内窓口を利用してください。');
    expect(xml).not.toContain('管理者への共有に使わない');
  });

  it('緊急性の目安があれば、ラベル・判定根拠・次の一歩を本文の前に出す', async () => {
    const xml = await documentXml(SECTIONS, {
      level: 'immediate',
      category: 'quality',
      basis: '入力に「基準を外れ」など品質に関わる記述があるため。',
      guidance: '社内規程で定められた品質の窓口へ、速やかに連絡してください。',
    });
    expect(xml).toContain('緊急性の目安：');
    expect(xml).toContain('すぐに確認・連絡');
    expect(xml).toContain('判定根拠：');
    expect(xml.indexOf('緊急性の目安')).toBeLessThan(xml.indexOf('事実の本文'));
    expect(xml).toContain('確定判定ではありません');
  });

  it('緊急性の目安が無い場合は、その欄を出さない', async () => {
    const xml = await documentXml(SECTIONS);
    expect(xml).not.toContain('緊急性の目安');
  });
});

describe('すり合わせ文の正規化（旧データ対応）', () => {
  it('新形式のオブジェクトはそのまま使う', () => {
    expect(
      normalizeAlignmentDraft({ facts: 'f', criteria: 'c', evidence: 'e', agreement: 'a' }),
    ).toEqual({ facts: 'f', criteria: 'c', evidence: 'e', agreement: 'a' });
  });

  it('旧形式の文字列は事実欄に入れ、他の項目は空にする', () => {
    expect(normalizeAlignmentDraft('旧い文章案')).toEqual({
      facts: '旧い文章案',
      criteria: '',
      evidence: '',
      agreement: '',
    });
  });

  it('項目が欠けている、または未定義の場合も空の項目で返す', () => {
    expect(normalizeAlignmentDraft({ facts: 'f' })).toEqual({ facts: 'f', criteria: '', evidence: '', agreement: '' });
    expect(normalizeAlignmentDraft(undefined)).toEqual({ facts: '', criteria: '', evidence: '', agreement: '' });
    expect(normalizeAlignmentDraft(null)).toEqual({ facts: '', criteria: '', evidence: '', agreement: '' });
  });
});
