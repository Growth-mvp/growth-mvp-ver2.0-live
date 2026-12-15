import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';

import { ALIGNMENT_DRAFT_SECTIONS } from '@/lib/orgAlignment/alignmentDraft';
import { saveBlob } from '@/lib/plans/export/download';
import type { AlignmentDraftSections } from '@/types/org-alignment';

const FONT = 'Yu Mincho';
const EMPTY_TEXT = '（未入力）';

function bodyParagraphs(text: string): Paragraph[] {
  const body = text.trim() ? text : EMPTY_TEXT;
  return body.split(/\r?\n/).map(
    (line) =>
      new Paragraph({
        spacing: { after: 120, line: 360 },
        children: [new TextRun({ text: line, font: FONT, size: 21 })],
      }),
  );
}

export function buildAlignmentDraftDocument(sections: AlignmentDraftSections): Document {
  const children: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
      children: [new TextRun({ text: 'すり合わせ文', font: FONT, bold: true, size: 32 })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 360 },
      children: [
        new TextRun({
          text: '対話に備えるための下書きです。相手への送信や管理者への共有には使わないでください。',
          font: FONT,
          italics: true,
          size: 18,
          color: '666666',
        }),
      ],
    }),
  ];

  for (const { key, heading } of ALIGNMENT_DRAFT_SECTIONS) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 120 },
        children: [new TextRun({ text: heading, font: FONT, bold: true, size: 24 })],
      }),
      ...bodyParagraphs(sections[key]),
    );
  }

  return new Document({
    creator: 'GROWTH SHIFT',
    title: 'すり合わせ文',
    sections: [{ properties: {}, children }],
  });
}

export async function downloadAlignmentDraftWord(sections: AlignmentDraftSections, fileName: string): Promise<void> {
  const blob = await Packer.toBlob(buildAlignmentDraftDocument(sections));
  saveBlob(blob, fileName);
}
