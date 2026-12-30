/* 非上場企業の入力候補をブラウザ側で作る（PHASE 5B-2）。公開情報は会社名のAPI、資料は既存のSTAGE1資料読み込みAPIを使う。どちらも保存はしない。 */
import type { Stage1ImportCandidate } from '@/types/strategy';
import type { DocumentProfile } from '@/utils/stage1/importers/profileExtract';
import { buildDocumentCandidate, type PublicCandidate, type PublicCandidateResult } from './publicCandidate';
import { normalizeCompanyName } from './edinetIdentify';
import { runAiProcess } from '@/store/aiProcessingStore';

export type PublicProfileResponse =
  | { status: 'FOUND'; candidate: PublicCandidate; fetchedAt: string }
  | { status: 'NOT_FOUND' | 'SEARCH_TIMEOUT' | 'SEARCH_FAILED' | 'NOT_CONFIRMED' | 'QUERY_UNCLEAR'; message?: string };

export function runPublicProfile(args: Parameters<typeof runPublicProfileInner>[0]): Promise<PublicProfileResponse> {
  return runAiProcess({ kind: 'stage1.autofill', label: '公開情報から会社概要を取得しています…' }, () => runPublicProfileInner(args), (r) => r.status !== 'FOUND');
}

async function runPublicProfileInner(args: {
  name: string;
  officialUrl?: string;
  companyId: string;
  strategyId: string;
  token: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<PublicProfileResponse> {
  const doFetch = args.fetchImpl ?? fetch;
  const res = await doFetch('/api/stage1/autofill/web', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${args.token}` },
    body: JSON.stringify({ companyId: args.companyId, strategyId: args.strategyId, name: args.name, officialUrl:args.officialUrl }),
    signal: args.signal,
  });
  const raw = await res.text();
  const json = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(json.error ?? `web_${res.status}`));
  return json as PublicProfileResponse;
}

export function runDocumentFinance(args: Parameters<typeof runDocumentFinanceInner>[0]): Promise<PublicCandidateResult> {
  return runAiProcess({ kind: 'stage1.import', label: '資料から財務情報を読み取っています…' }, () => runDocumentFinanceInner(args), (r) => r.status !== 'FOUND');
}

async function runDocumentFinanceInner(args: {
  files: File[];
  companyId?: string;
  strategyId?: string;
  token: string;
  signal?: AbortSignal;
  now?: () => string;
  targetCompany?:string;
  autoPilotCompany?: string;
  fetchImpl?: typeof fetch;
}): Promise<PublicCandidateResult> {
  const doFetch = args.fetchImpl ?? fetch;
  const form = new FormData();
  const target=args.autoPilotCompany||args.targetCompany;
  if(args.autoPilotCompany) form.append('autoPilot','1');
  if(target) form.append('targetCompany',target);
  for (const f of args.files) form.append('files', f);
  const res = await doFetch('/api/stage1/import', {
    method: 'POST',
    headers: { Authorization: `Bearer ${args.token}`,...(args.companyId && args.strategyId?{'X-Company-Id':args.companyId,'X-Strategy-Id':args.strategyId}:{}) },
    body: form,
    signal: args.signal,
  });
  const json = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    candidates?: Stage1ImportCandidate[];
    understanding?:import('./understand').Understanding;
    documentProfiles?: Array<{ fileName: string; profile: DocumentProfile }>;
    error?: string;
    previewText?: string;
  };
  if (!res.ok || json.success === false) throw new Error(String(json.error ?? `import_${res.status}`));
  const fetchedAt = args.now ? args.now() : new Date().toISOString();
  const profiles = json.documentProfiles ?? [];
  const fileNames = new Set(profiles.map(({ fileName }) => fileName));
  const namedFiles = new Set([...fileNames].filter((name) =>
    profiles.filter(({ fileName }) => fileName === name).every(({ profile }) => {
      const company = normalizeCompanyName(String(profile.companyName?.value ?? ''));
      return company && (!target || company === normalizeCompanyName(target));
    })));
  const pathsByLength = [...fileNames].sort((a, b) => b.length - a.length);
  const confirmed = (ref?: string) => {
    if (!ref) return false;
    const file = pathsByLength.find((name) => ref === name ||
      (ref.startsWith(name) && /^ P\d+(?:\s|$)/.test(ref.slice(name.length))));
    return !!file && namedFiles.has(file);
  };
  const confirmedRefs = (refs?: string) => !!refs && refs.split('、').every(confirmed);
  const candidates = json.candidates ?? [];
  const understanding = json.understanding;
  const inputFor = (isConfirmed: boolean) => ({
    fetchedAt,
    candidates: candidates.filter((c) => (c.companyConfirmed !== false && confirmed(c.source)) === isConfirmed),
    profiles: profiles.filter(({ fileName }) => namedFiles.has(fileName) === isConfirmed).map(({ profile }) => profile),
    understanding: understanding && {
      ...understanding,
      review: understanding.review.filter((c) => confirmed(c.sourceRef) === isConfirmed),
      items: understanding.items.filter((i) => confirmed(i.sourceRef) === isConfirmed),
      policy: {
        entries: understanding.policy.entries.filter((e) => confirmedRefs(e.source) === isConfirmed),
        targets: understanding.policy.targets.filter((t) => confirmed(t.source) === isConfirmed),
      },
    },
  });
  const known = inputFor(true);
  const result = buildDocumentCandidate({ ...known, autoPilotCompany: args.autoPilotCompany });
  const unknown = buildDocumentCandidate(inputFor(false));
  if (unknown.status === 'FOUND') {
    unknown.candidate.requiresCompanyReview = true;
    if (result.status !== 'FOUND' && !args.autoPilotCompany) {
      if (json.previewText) unknown.candidate.issues.push(json.previewText);
      return unknown;
    }
    result.review = unknown.candidate;
  } else if (args.autoPilotCompany) {
    const manual = buildDocumentCandidate(known);
    if (manual.status === 'FOUND' && (result.status !== 'FOUND' || JSON.stringify(manual.candidate) !== JSON.stringify(result.candidate))) {
      result.review = manual.candidate;
    }
  }
  if (result.status === 'FOUND' && json.previewText) result.candidate.issues.push(json.previewText);
  else if (result.status === 'NOT_CONFIRMED' && json.previewText) result.message += ' ' + json.previewText;
  return result;
}
