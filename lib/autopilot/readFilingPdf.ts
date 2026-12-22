import 'server-only';
import { isPdfBuffer, openPdfParser } from '@/utils/stage1/importers/pdfImporter';

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 320;

/** Read the Japanese EDINET filing from the official public PDF endpoint. */
export async function readFilingPdf(docId: string, signal: AbortSignal): Promise<string> {
  if (!/^S[0-9A-Z]{7}$/u.test(docId)) throw new Error('invalid_doc_id');
  const response = await fetch(`https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/${docId}.pdf`, {
    signal, cache: 'no-store',
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) throw new Error('filing_pdf_unavailable');
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new Error('filing_pdf_too_large');
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = Buffer.concat(parts);
  if (!isPdfBuffer(buffer)) throw new Error('invalid_filing_pdf');
  const parser = await openPdfParser(buffer);
  try {
    const info = await parser.getInfo();
    if (info.total > MAX_PAGES) throw new Error('filing_pdf_too_many_pages');
    signal.throwIfAborted();
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}
