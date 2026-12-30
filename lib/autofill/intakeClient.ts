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
  if (files.length) {
    notice('財務データを読み取っています');
    const doc = await runDocumentFinance({
      companyId,
      strategyId,
      files,
      token,
      signal,
      targetCompany: isName ? query : undefined,
    }).catch(() => null);
    signal?.throwIfAborted();
    if (doc?.status === 'FOUND') candidates.push(doc.candidate);
    else issues.push(doc?.message ?? '添付資料を解析できませんでした');
  }
  notice('企業情報を確認しています');
  const filing = await runAutofillPipeline({ ...args, text: isName ? query + 'の基本情報' : query }).catch(() => null);
  signal?.throwIfAborted();
  if (filing?.status === 'AMBIGUOUS' && (!isName || (!officialUrl && !files.length))) return filing;
  if (filing?.status === 'FOUND') {
    const name = normalizeCompanyName(filing.candidate.filer.name);
    if (!isName || name === normalizeCompanyName(query)) {
      if (candidates.some((c) => c.filer.name && normalizeCompanyName(c.filer.name) !== name))
        return { status: 'NOT_FOUND' as const, message: '資料と公開情報の企業名が異なります。' };
      candidates.push(filing.candidate);
    }
  }
  const name = isName ? query : filing?.status === 'FOUND' ? filing.candidate.filer.name : '';
  if (name && (isName || officialUrl || files.length)) {
    notice('事業内容・経営理念・経営方針を整理しています');
    const web = await runPublicProfile({ name, companyId, strategyId, token, signal, officialUrl }).catch(() => null);
    signal?.throwIfAborted();
    if (web?.status === 'FOUND') candidates.push(web.candidate);
    else if (officialUrl) issues.push('指定サイトで対象企業を確認できませんでした');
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
    fetchedAt: new Date().toISOString(),
    missingPeriods: filing?.status === 'FOUND' ? filing.missingPeriods : [],
  };
}
