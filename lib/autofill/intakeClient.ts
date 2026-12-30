import { runAutofillPipeline } from './client';
import { runDocumentFinance, runPublicProfile } from './publicClient';
import { mergeIntake } from './mergeIntake';
import type { AutofillCandidate } from './autofillStore';
import { normalizeCompanyName } from './edinetIdentify';

export async function collectManagement(
  args: Parameters<typeof runAutofillPipeline>[0] & { files: File[]; officialUrl?: string },
) {
  const { files, token, signal, companyId, strategyId, officialUrl } = args;
  const query = args.text.trim();
  const candidates: AutofillCandidate[] = [];
  const issues: string[] = [];
  const notice = (label: string) => args.onProgress?.({ step: 1, total: 2, label });
  const isName = !/^(?:E\d{5}|\d[0-9A-Z]{3})$/i.test(query) && !/入力して|取得して|[\r\n]/.test(query);
  notice('企業情報を確認しています');
  const filing = await runAutofillPipeline({ ...args, text: isName ? query + 'の基本情報' : query }).catch(() => null);
  signal?.throwIfAborted();
  if (filing?.status === 'AMBIGUOUS' && (!isName || (!officialUrl && !files.length))) return filing;
  const matchingFiling = filing?.status === 'FOUND' &&
    (!isName || normalizeCompanyName(filing.candidate.filer.name) === normalizeCompanyName(query)) ? filing : null;
  const name = isName ? query : matchingFiling?.candidate.filer.name ?? '';
  let documentReview: import('./publicCandidate').PublicCandidate | undefined;
  if (files.length) {
    notice('財務データを読み取っています');
    const doc = await runDocumentFinance({
      companyId,
      strategyId,
      files,
      token,
      signal,
      targetCompany: name || undefined,
    }).catch(() => null);
    signal?.throwIfAborted();
    if (doc?.status === 'FOUND') {
      const document = doc.candidate;
      if (document.requiresCompanyReview || !document.filer.name ||
          (name && normalizeCompanyName(document.filer.name) !== normalizeCompanyName(name))) {
        documentReview = document;
      } else {
        candidates.push(document);
        documentReview = doc.review;
      }
    } else {
      issues.push(doc?.message ?? '添付資料を解析できませんでした');
    }
  }
  if (matchingFiling) candidates.push(matchingFiling.candidate);
  if (name && (isName || officialUrl || files.length)) {
    notice('事業内容・経営理念・経営方針を整理しています');
    const web = await runPublicProfile({ name, companyId, strategyId, token, signal, officialUrl }).catch(() => null);
    signal?.throwIfAborted();
    if (web?.status === 'FOUND' && normalizeCompanyName(web.candidate.filer.name) === normalizeCompanyName(name)) candidates.push(web.candidate);
    else if (officialUrl) issues.push('指定サイトで対象企業を確認できませんでした');
  }
  if (!candidates.length && documentReview) {
    candidates.push(documentReview);
    documentReview = undefined;
  }
  if (!candidates.length)
    return filing && filing.status !== 'FOUND'
      ? filing
      : {
          status: 'NOT_FOUND' as const,
          message: issues.join(' ') || '企業を照合できませんでした。会社名と資料をご確認ください。',
        };
  const candidate = candidates.length === 1 ? candidates[0] : mergeIntake(candidates[0], ...candidates.slice(1));
  candidate.issues.push(...issues);
  return {
    status: 'FOUND' as const,
    candidate,
    documentReview,
    fetchedAt: new Date().toISOString(),
    missingPeriods: matchingFiling?.missingPeriods ?? [],
  };
}
