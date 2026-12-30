import 'server-only';
import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';
import { assertPublicHttpsUrl, extractBodyText } from '@/lib/swot/sourceBody';
import { normalizeCompanyName } from './edinetIdentify';
import {
  buildWebProfileCandidate,
  type WebFact,
  type PublicCandidate,
  buildDocumentCandidate,
} from './publicCandidate';
import { mergePolicy } from './management';
import { pdfExcerpts, understand, type Excerpt } from './understand';
import { mergeIntake } from './mergeIntake';
import { buildCandidatesFromPdfText } from '@/utils/stage1/importers/candidateBuilder';
import { extractProfileFromPages } from '@/utils/stage1/importers/profileExtract';
import type { SegmentItemCandidate } from './filingCandidates';

export function siteUrl(raw: string) {
  const u = new URL(raw);
  if (
    /\.(?:localhost|local|internal|test)\.?$/iu.test(u.hostname) ||
    u.search ||
    u.protocol !== 'https:' ||
    u.port ||
    u.username ||
    u.password ||
    isIP(u.hostname) ||
    !u.hostname.includes('.') ||
    u.hostname.includes(':') ||
    u.href.length > 2048
  )
    throw Error('unsafe_url');
  u.hash = '';
  return u;
}

// Validate and pin the same public IPv4 address on the socket. No cookies or automatic redirects.
async function download(u: URL, signal: AbortSignal) {
  const addresses = await lookup(u.hostname, { family: 4, all: true });
  await assertPublicHttpsUrl(u.href, async () => addresses.map((r) => r.address));
  const ip = addresses[0].address;
  if (/^(?:192\.0\.|198\.(?:18|19)\.|198\.51\.100\.|203\.0\.113\.)/.test(ip)) throw Error('unsafe_url');
  const res = await new Promise<import('http').IncomingMessage>((resolve, reject) => {
    get(
      u,
      {
        agent: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
        family: 4,
        lookup: (_host, _options, cb) => cb(null, ip, 4),
      },
      resolve,
    ).on('error', reject);
  });
  const content = res.headers['content-type'] ?? '';
  if (res.statusCode !== 200 || !/^(?:text\/html|application\/pdf)/i.test(content)) {
    res.destroy();
    throw Error('unsupported');
  }
  const pdf = /application\/pdf/i.test(content);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of res) {
    bytes += chunk.length;
    if (bytes > (pdf ? 10 * 1024 * 1024 : 1200000)) throw Error('size');
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  if (pdf) return body;
  return new TextDecoder(
    /shift[-_]jis|sjis/i.test(content + body.subarray(0, 1200).toString()) ? 'shift_jis' : 'utf8',
  ).decode(body);
}

export function readHtml(html: string, url: URL) {
  const ref = url.href;
  const main = html.match(/<main\b[^>]*>([\s\S]+?)<\/main>/i)?.[1] ?? html;
  const text = extractBodyText(
    main.replace(/<img\b[^>]*alt=["']([^"']+)["'][^>]*>/gi, ' $1 ').replace(/<\/(?:p|tr|h[1-6]|div|li)>/gi, ' ¶ '),
  ).replace(/\s*¶\s*/g, '\n');
  const facts: WebFact[] = [];
  const policyRows: string[] = [];
  const segments: SegmentItemCandidate[] = [];
  for (const row of main.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const [key, v] = Array.from(row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi), (m) =>
      extractBodyText(m[1].replace(/<br\s*\/?>/gi, ' ')),
    );
    if (!v) continue;
    const label = key
      .replace(/\s*[（(].*$/, '')
      .replace(/^従業員$/, '従業員数')
      .replace(/^主な事業内容$/, '事業内容')
      .replace(/^(?:商号|法人名|社名)$/, '会社名')
      .replace(/^本社所在地$/, '所在地');
    const policyLabel = label.replace(/\s+/g, '');
    if (
      /^(経営理念|企業理念|社是|創業の精神|経営方針|中期経営計画|ミッション|バリュー|Mission|Vision|Values?)$/i.test(
        policyLabel,
      )
    ) {
      policyRows.push(policyLabel + ': ' + v);
    } else if (/^(?:グループ経営|経営)?ビジョン$/.test(policyLabel)) {
      policyRows.push('ビジョン: ' + v);
    }
    const value =
      label === '会社名'
        ? v.split(/[（(]|(?<=会社)\s+(?=[a-zA-Z])/)[0].trim()
        : label === '所在地'
          ? v
              .replace(/^〒\d{3}-\d{4}\s*/, '')
              .split(/MAP|TEL|代表番号|アクセス/)[0]
              .trim()
          : label === '従業員数'
            ? (v.match(/連結\s*([\d,]+\s*[名人])/u)?.[1] ?? v)
            : v;
    if (/^(会社名|所在地|事業内容|業種|従業員数)$/.test(label))
      facts.push({ text: label + ': ' + value, sources: [{ url: ref, title: '会社概要' }] });
  }
  for (const a of main.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    const lines = extractBodyText(a[1].replace(/<\/(?:div|p|h\d|span)>/gi, ' ¶ '))
      .split(/\s*¶\s*/)
      .filter(Boolean);
    const name = lines[0],
      summary = lines.at(-1);
    if (
      name &&
      /^.{2,48}事業$/.test(name) &&
      summary &&
      summary !== name &&
      summary.length >= 15 &&
      summary.length <= 240
    )
      segments.push({ name, memberCode: name, summary, sourceRef: ref });
  }
  const links: URL[] = [];
  for (const m of html.matchAll(/<a\b[^>]*?href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const link = siteUrl(new URL(m[1], url).href);
      if (
        link.origin !== url.origin ||
        link.search ||
        !/会社概要|事業(内容|紹介|概要)|製品|サービス|理念|方針|ビジョン|メッセージ|中期経営|決算短信|有価証券報告書|会社案内|IR情報|corporateprofile|company_jp|profile|philosophy|business|mission|vision|values/i.test(
          extractBodyText(m[2]) + ' ' + link.pathname,
        )
      )
        continue;
      if (!/半期|四半期|中間期/.test(extractBodyText(m[2]))) links.push(link);
    } catch {
      continue;
    }
  }
  return { facts, segments, links, text: [...policyRows, text].join('\n'), ref };
}

export async function collectSite(
  company: string,
  raw: string,
  signal: AbortSignal,
  load: (url: URL, signal: AbortSignal) => Promise<string | Buffer> = download,
): Promise<PublicCandidate | null> {
  const start = siteUrl(raw);
  const first = await load(start, signal);
  if (typeof first !== 'string') return null;
  const root = readHtml(first, start);
  const pages = [root];
  const seen = new Set([start.href]);
  const pdfs = new Set<string>();
  for (let depth = 0; depth < 2 && seen.size < 9; depth++) {
    const links = pages.flatMap((p) => p.links).sort((a, b) => score(b) - score(a));
    const batch: URL[] = [];
    for (const link of links) {
      if (/\.pdf$/i.test(link.pathname)) {
        pdfs.add(link.href);
        continue;
      }
      if (seen.has(link.href) || seen.size >= 9) continue;
      seen.add(link.href);
      batch.push(link);
    }
    const fetched = await Promise.all(
      batch.map(async (link) => {
        try {
          const html = await load(link, signal);
          return typeof html === 'string' ? readHtml(html, link) : null;
        } catch {
          return null;
        }
      }),
    );
    for (const p of fetched) if (p) pages.push(p);
    if (!batch.length) break;
  }
  const facts = pages.flatMap((p) => p.facts);
  const name = normalizeCompanyName(company);
  const declared = facts.filter((f) => f.text.startsWith('会社名: '));
  if (!name || declared.some((f) => normalizeCompanyName(f.text.slice(5)) !== name)) return null;
  if (!declared.length) {
    const registered = pages
      .flatMap((p) => p.text.match(/株式会社[^\s、。]{1,60}|[^\s、。]{1,60}株式会社/g) ?? [])
      .find((v) => normalizeCompanyName(v) === name);
    if (!registered) return null;
    facts.unshift({ text: '会社名: ' + registered, sources: [{ title: '公式サイト', url: raw }] });
  }
  const now = new Date().toISOString();
  const profile = buildWebProfileCandidate({ query: company, facts, confirmedOn: now.slice(0, 10), contentKind: '原文' });
  if (profile.status !== 'FOUND') return null;
  const candidate = profile.candidate;
  const parts: Excerpt[] = pages.map(({ ref, text }) => ({ ref, text }));
  const reports: PublicCandidate[] = [];
  for (const href of [...pdfs].slice(0, 2)) {
    try {
      const data = await load(siteUrl(href), signal);
      if (typeof data === 'string') continue;
      const { parsePdf } = await import('@/utils/stage1/importers/pdfImporter');
      const { pages: report } = await parsePdf(data);
      const cover = extractProfileFromPages(report, href);
      if (normalizeCompanyName(String(cover.companyName?.value ?? '')) !== name) continue;
      const doc = buildDocumentCandidate({
        profiles: [cover],
        fetchedAt: now,
        autoPilotCompany: company,
        candidates: buildCandidatesFromPdfText(report).map((c) => ({ ...c, source: href })),
      });
      if (doc.status === 'FOUND') reports.push(doc.candidate);
      const relevant = await pdfExcerpts(data, report, href, true, 2);
      parts.push(...relevant.slice(0, 6).map((part) => ({ ...part, companyConfirmed: true })));
    } catch {
      signal.throwIfAborted();
    }
  }
  const ai = await understand(company, parts, signal);
  candidate.policy = mergePolicy(ai.policy);
  const items = [...pages.flatMap((p) => p.segments), ...ai.items];
  if (items.length) candidate.segments = { periodEnd: null, items, issues: [] };
  candidate.issues = candidate.issues.filter((x) => !x.startsWith('上場情報'));
  return mergeIntake(candidate, ...reports);
}
function score(u: URL) {
  return /philosophy|overview|profile|about|division\/$|vision|outline|business\/$/i.test(u.pathname) ? 2 : 1;
}
