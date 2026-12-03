/* 本番の読み取り専用の確認（GET のみ）。表の有無と件数だけを集計する。値・キーは表示しない。書き込みは行わない。 */
import fs from 'fs';
import path from 'path';

const env = Object.fromEntries(
  fs
    .readFileSync(path.join(process.cwd(), '.env.local'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')];
    }),
);
const URL_BASE = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_BASE || !KEY) throw new Error('接続情報が見つかりません');

async function count(pathAndQuery) {
  const res = await fetch(`${URL_BASE}/rest/v1/${pathAndQuery}`, {
    method: 'GET',
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, Prefer: 'count=exact', Range: '0-0' },
  });
  const body = await res.text();
  if (res.status >= 400) {
    let code = '';
    try {
      code = JSON.parse(body).code ?? '';
    } catch {}
    return { ok: false, status: res.status, code };
  }
  const range = res.headers.get('content-range') ?? '';
  const total = Number(range.split('/')[1]);
  return { ok: true, count: Number.isFinite(total) ? total : null };
}

const report = {};
report.org_alignment_cases_total = await count('org_alignment_cases?select=id');
report.cases_anonymous = await count('org_alignment_cases?select=id&visibility_mode=eq.anonymous');
report.cases_anonymous_with_creator = await count('org_alignment_cases?select=id&visibility_mode=eq.anonymous&created_by=not.is.null');
report.cases_manager_only = await count('org_alignment_cases?select=id&visibility_mode=eq.manager_only');
report.cases_named = await count('org_alignment_cases?select=id&visibility_mode=eq.named');
report.requests_total = await count('org_alignment_requests?select=id');
report.requests_anonymous_with_requester = await count(
  'org_alignment_requests?select=id,org_alignment_cases!inner(visibility_mode)&org_alignment_cases.visibility_mode=eq.anonymous&requested_by=not.is.null',
);
report.table_case_owners = await count('org_alignment_case_owners?select=case_id');
report.table_request_requesters = await count('org_alignment_request_requesters?select=request_id');
report.table_insight_sources = await count('org_alignment_insight_sources?select=case_id');
console.log(JSON.stringify(report, null, 2));
