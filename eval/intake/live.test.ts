/** @jest-environment node */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCodeListIndex } from '@/lib/autofill/edinetCodeList';
import { normalizeCompanyName } from '@/lib/autofill/edinetIdentify';
import { collectSite } from '@/lib/autofill/officialSite';
import { parsePdf } from '@/utils/stage1/importers/pdfImporter';
import { buildCandidatesFromPdfText } from '@/utils/stage1/importers/candidateBuilder';
import { extractProfileFromPages } from '@/utils/stage1/importers/profileExtract';
import { buildDocumentCandidate } from '@/lib/autofill/publicCandidate';
import { pdfExcerpts, understand } from '@/lib/autofill/understand';

const publicLive = process.env.INTAKE_LIVE_PUBLIC === '1' ? test : test.skip;
const aiLive = process.env.INTAKE_LIVE_AI === '1' ? test : test.skip;
const exec = promisify(execFile);
const edinet = 'https://disclosure2dl.edinet-fsa.go.jp';
const companies = [
  { name: '日本製罐株式会社', ticker: '5905', site: 'https://www.nihonseikan.co.jp/' },
  { name: 'NGK株式会社', ticker: '5333', site: 'https://www.ngk.co.jp/' },
  { name: '株式会社丹青社', ticker: '9743', site: 'https://www.tanseisha.co.jp/' },
  { name: '株式会社竹中工務店', site: 'https://www.takenaka.co.jp/' },
];
const hosts = new Set(companies.map((company) => new URL(company.site).origin).concat(edinet));

// Test transport inherits Cloud's proxy and restricts requests to the public origins above.
async function publicBytes(url: URL, signal: AbortSignal) {
  if (!hosts.has(url.origin)) throw Error('unexpected_origin');
  const { stdout } = await exec(
    'curl',
    [
      '--silent',
      '--show-error',
      '--fail',
      '--max-time',
      '12',
      '--max-filesize',
      '10485760',
      '--proto',
      '=https',
      '--',
      url.href,
    ],
    { encoding: 'buffer', maxBuffer: 11 * 1024 * 1024, signal },
  );
  return stdout;
}

publicLive(
  '公開会社コードと公式サイトの実取得',
  async () => {
    const controller = new AbortController();
    const start = performance.now();
    const index = await getCodeListIndex({
      fetchImpl: async (input) =>
        new Response(new Uint8Array(await publicBytes(new URL(String(input)), controller.signal))),
    });
    console.info('EDINET public code list ms', Math.round(performance.now() - start));
    for (const company of companies) {
      if (company.ticker) {
        const match = index.search({ secCode: company.ticker });
        console.info(
          'EDINET company',
          company.name,
          match.map((entry) => entry.name),
        );
        expect(match).toHaveLength(1);
        // The EDINET code list may still use the previous registered name of a renamed issuer.
        expect(match[0].secCode).toBe(company.ticker);
      }
    }
    await Promise.all(
      companies.map(async ({ name, site }) => {
        const begin = performance.now();
        const signal = AbortSignal.timeout(35000);
        let native = 'FOUND';
        let result = await collectSite(name, site, signal).catch(() => null);
        if (!result) {
          native = 'unavailable';
          result = await collectSite(name, site, AbortSignal.timeout(35000), async (url, requestSignal) => {
            const bytes = await publicBytes(url, requestSignal);
            if (bytes.subarray(0, 5).toString() === '%PDF-') return bytes;
            return new TextDecoder(
              /shift[-_]jis|sjis/i.test(bytes.subarray(0, 1200).toString()) ? 'shift_jis' : 'utf8',
            ).decode(bytes);
          });
        }
        console.info('official site', name, native, Math.round(performance.now() - begin), 'ms', {
          name: result?.filer.name,
          segments: result?.segments?.items.map((s) => s.name),
          summaries: result?.segments?.items.filter((s) => s.summary).length,
          policy: result?.policy?.entries.map((e) => e.key),
          employees: result?.profileExtra.employees?.value,
        });
        expect(normalizeCompanyName(result?.filer.name ?? '')).toBe(normalizeCompanyName(name));
        if (name === '株式会社竹中工務店') {
          expect(result?.profileExtra.businessContent?.value).toContain('建築工事及び土木工事');
          expect(result?.policy?.entries.find((e) => e.key === 'thought')?.text).toContain('最良の作品を世に遺し');
          expect(result?.policy?.entries.find((e) => e.key === 'vision')?.text).toContain('私たち竹中グループは');
        }
      }),
    );
  },
  100000,
);

publicLive(
  '日本製罐、丹青社、NGKのEDINET公開PDFの実取得・解析',
  async () => {
    const docs = [
      { id: 'S100Y04L', company: '株式会社丹青社', revenue: 107222000000, op: 8358000000 },
      { id: 'S100YF7M', company: 'NGK株式会社', revenue: 670125000000, op: 94997000000 },
      { id: 'S100YK2J', company: '日本製罐株式会社', revenue: 11442246000, op: -307863000 },
    ];
    for (const { id, company, revenue, op } of docs) {
      const start = performance.now();
      const file = await publicBytes(
        new URL(edinet + '/searchdocument/pdf/' + id + '.pdf'),
        AbortSignal.timeout(15000),
      );
      const { pages } = await parsePdf(file);
      const profile = extractProfileFromPages(pages, id);
      expect(normalizeCompanyName(String(profile.companyName?.value ?? ''))).toBe(normalizeCompanyName(company));
      const result = buildDocumentCandidate({
        profiles: [profile],
        fetchedAt: new Date().toISOString(),
        autoPilotCompany: company,
        candidates: buildCandidatesFromPdfText(pages).map((c) => ({ ...c, source: id })),
      });
      const candidate = result.status === 'FOUND' ? result.candidate : undefined;
      const last = candidate?.finance.at(-1);
      console.info('EDINET PDF', id, Math.round(performance.now() - start), 'ms', pages.length, 'pages', {
        revenue: last?.revenue?.value,
        op: last?.operatingIncome?.value,
        segmentRows: candidate?.segments?.items.map((s) => [s.name, s.byYear?.length]),
      });
      expect(last?.revenue?.value).toBe(revenue);
      expect(last?.operatingIncome?.value).toBe(op);
      if (id === 'S100YF7M') {
        const expected = [
          ['エンバイロメント事業', 399469, 68617, 39813, 539162],
          ['デジタルソサエティ事業', 205402, 28105, 15887, 242782],
          ['エネルギー&インダストリー事業', 65253, -1322, 1787, 71460],
        ] as const;
        for (const [name, sales, op, depreciation, assets] of expected) {
          expect(candidate?.segments?.items.find((segment) => segment.name === name)?.byYear?.at(-1)).toMatchObject({
            year: 2026,
            sales: sales * 1000000,
            operatingIncome: op * 1000000,
            depreciation: depreciation * 1000000,
          });
          expect(candidate?.segmentBS?.find((segment) => segment.name === name)?.byYear.at(-1)).toMatchObject({
            year: 2026,
            totalAssets: assets * 1000000,
          });
        }
      }
      if (id === 'S100Y04L') {
        const expected = [
          {
            name: '商業その他施設事業',
            values: [
              [54395, 3295, 103],
              [72154, 6808, 127],
            ],
          },
          {
            name: 'チェーンストア事業',
            values: [
              [27074, 1829, 43],
              [25619, 1984, 37],
            ],
          },
          {
            name: '文化施設事業',
            values: [
              [9925, -95, 24],
              [8929, -616, 19],
            ],
          },
        ];
        expect(candidate?.segments?.items).toHaveLength(expected.length);
        for (const { name, values } of expected) {
          const row = candidate?.segments?.items.find((segment) => segment.name === name);
          expect(row?.summary).toBeTruthy();
          expect(row?.byYear).toEqual(
            values.map(([sales, operatingIncome, depreciation], i) => ({
              year: 2025 + i,
              sales: sales * 1000000,
              operatingIncome: operatingIncome * 1000000,
              depreciation: depreciation * 1000000,
            })),
          );
        }
        expect(candidate?.segmentBS).toBeUndefined(); // 本文に資産を配分しない旨の記載あり
      }
    }
  },
  65000,
);

publicLive(
  'NGK会社案内PDFから商号、事業名・概要、理念の記述を読む',
  async () => {
    const ref = 'https://www.ngk.co.jp/info/outline/pdf/company_jp.pdf';
    const start = performance.now();
    const bytes = await publicBytes(new URL(ref), AbortSignal.timeout(15000));
    const { pages } = await parsePdf(bytes);
    const profile = extractProfileFromPages(pages, ref);
    expect(profile.companyName?.value).toBe('NGK株式会社');
    const parts = await pdfExcerpts(bytes, pages, ref, true);
    const { items, policy } = await understand('NGK株式会社', parts, AbortSignal.timeout(30000), { useModel: false });
    expect(items.map((i) => i.name)).toEqual(
      expect.arrayContaining(['エンバイロメント事業', 'デジタルソサエティ事業', 'エネルギー&インダストリー事業']),
    );
    expect(items.every((i) => i.summary)).toBe(true);
    expect(policy.entries.some((p) => p.key === 'thought' && p.text.includes('道しるべ'))).toBe(true);
    console.info(
      'NGK company brochure',
      pages.length,
      'pages',
      Math.round(performance.now() - start),
      'ms',
      items.map((i) => i.name),
      policy.entries.map((p) => p.key),
    );
  },
  45000,
);

aiLive(
  '日本製罐の画像短信と中期経営計画を本物のAI APIで照合',
  async () => {
    if (!process.env.OPENAI_API_KEY) throw Error('OPENAI_API_KEY required for real AI validation');
    const materials = process.env.INTAKE_MATERIALS;
    if (!materials) throw Error('INTAKE_MATERIALS required for real AI validation');
    const documents = [
      {
        name: 'results.pdf',
        hints: {
          revenue: [11442, 11259],
          operatingIncome: [-307, -540],
          netIncome: [-346, -335],
          totalAssets: [12975, 12966],
          netAssets: [4856, 5019],
        },
      },
      { name: 'plan.pdf', hints: null },
    ];
    for (const { name, hints } of documents) {
      const start = performance.now();
      const bytes = readFileSync(join(materials, name));
      const { pages } = await parsePdf(bytes);
      const parts = await pdfExcerpts(bytes, pages, name, false);
      const result = await understand('日本製罐株式会社', parts, AbortSignal.timeout(32000));
      console.info('AI live', name, Math.round(performance.now() - start), 'ms', result.reading);
      expect(result.reading?.status).toBe('completed');
      if (hints) {
        const confirmed = result.review.filter((c) => c.scope === 'CONSOLIDATED' && c.sheetUnit === '百万円');
        const expected = Object.entries(hints).flatMap(([field, values]) =>
          values.map((value, i) => ({ field, value, year: 2026 - i })),
        );
        const matched = expected.filter(({ field, value, year }) =>
          confirmed.some((c) => c.year === year && c.fields[field] === value),
        );
        console.info('AI original value matches', matched.length, '/', expected.length);
        expect(matched).toHaveLength(expected.length);
      } else {
        expect(result.policy.entries.some((e) => e.key === 'thought' && /千葉工場/.test(e.text + e.basis))).toBe(true);
      }
    }
    const brochureUrl = 'https://www.ngk.co.jp/info/outline/pdf/company_jp.pdf';
    const started = performance.now();
    const bytes = await publicBytes(new URL(brochureUrl), AbortSignal.timeout(15000));
    const { pages } = await parsePdf(bytes);
    const parts = await pdfExcerpts(bytes, pages, brochureUrl, false);
    const result = await understand('NGK株式会社', parts, AbortSignal.timeout(32000));
    console.info('AI live NGK brochure', Math.round(performance.now() - started), 'ms', result.reading);
    expect(result.reading?.status).toBe('completed');
    expect(result.items.filter((s) => s.summary)).toHaveLength(3);
    expect(result.policy.entries.map((e) => e.key)).toEqual(
      expect.arrayContaining(['thought', 'mission', 'vision', 'value']),
    );
  },
  180000,
);
