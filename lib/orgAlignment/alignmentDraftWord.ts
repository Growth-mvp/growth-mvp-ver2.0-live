import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';

import { ALIGNMENT_DRAFT_SECTIONS } from '@/lib/orgAlignment/alignmentDraft';
import { URGENCY_LEVEL_LABEL } from '@/lib/orgAlignment/urgency';
import { saveBlob } from '@/lib/plans/export/download';
import type { AlignmentDraftSections, OrgAlignmentUrgency } from '@/types/org-alignment';

const FONT = 'Yu Mincho';
const EMPTY_TEXT = '（未入力）';
const PAGE_MARGIN_TWIP = 1134;
const NOTE_TEXT = '自分用に編集でき、自動送信・共有されません。報告が必要な場合は、該当する社内窓口を利用してください。';

function bodyParagraphs(text: string): Paragraph[] {
  const body = text.trim() ? text : EMPTY_TEXT;
  return body.split(/\r?\n/).map(
    (line) =>
      new Paragraph({
        spacing: { after: 120, line: 384 },
        children: [new TextRun({ text: line, font: FONT, size: 22 })],
      }),
  );
}

function urgencyParagraphs(urgency: OrgAlignmentUrgency): Paragraph[] {
  return [
    new Paragraph({
      spacing: { before: 120, after: 80 },
      children: [
        new TextRun({ text: '緊急性の目安：', font: FONT, bold: true, size: 24 }),
        new TextRun({ text: URGENCY_LEVEL_LABEL[urgency.level], font: FONT, bold: true, size: 24 }),
      ],
    }),
    new Paragraph({
      spacing: { after: 80, line: 384 },
      children: [new TextRun({ text: `判定根拠：${urgency.basis}`, font: FONT, size: 22 })],
    }),
    new Paragraph({
      spacing: { after: 200, line: 384 },
      children: [new TextRun({ text: urgency.guidance, font: FONT, size: 22 })],
    }),
    new Paragraph({
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: '※入力内容から見た目安であり、確定判定ではありません。',
          font: FONT,
          italics: true,
          size: 20,
          color: '555555',
        }),
      ],
    }),
  ];
}

export function buildAlignmentDraftDocument(
  sections: AlignmentDraftSections,
  urgency?: OrgAlignmentUrgency | null,
): Document {
  const children: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 160 },
      children: [new TextRun({ text: 'すり合わせ文', font: FONT, bold: true, size: 40 })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 280 },
      children: [new TextRun({ text: NOTE_TEXT, font: FONT, italics: true, size: 20, color: '555555' })],
    }),
  ];

  if (urgency) children.push(...urgencyParagraphs(urgency));

  for (const { key, heading } of ALIGNMENT_DRAFT_SECTIONS) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 280, after: 120 },
        children: [new TextRun({ text: heading, font: FONT, bold: true, size: 26 })],
      }),
      ...bodyParagraphs(sections[key]),
    );
  }

  return new Document({
    creator: 'GROWTH SHIFT',
    title: 'すり合わせ文',
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: PAGE_MARGIN_TWIP,
              bottom: PAGE_MARGIN_TWIP,
              left: PAGE_MARGIN_TWIP,
              right: PAGE_MARGIN_TWIP,
            },
          },
        },
        children,
      },
    ],
  });
}

export async function downloadAlignmentDraftWord(
  sections: AlignmentDraftSections,
  fileName: string,
  urgency?: OrgAlignmentUrgency | null,
): Promise<void> {
  const blob = await Packer.toBlob(buildAlignmentDraftDocument(sections, urgency));
  saveBlob(blob, fileName);
}
