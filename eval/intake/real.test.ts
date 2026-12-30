/** Offline replay. Set INTAKE_MATERIALS to the directory of public originals listed in docs/management-intake.md. */
import fs from 'node:fs';
import path from 'node:path';
import reference from './reference.json';
import { parsePdf } from '@/utils/stage1/importers/pdfImporter';
import { buildCandidatesFromPdfText, normalizeCandidates } from '@/utils/stage1/importers/candidateBuilder';
import { extractProfileFromPages } from '@/utils/stage1/importers/profileExtract';
import { buildDocumentCandidate } from '@/lib/autofill/publicCandidate';
import { planFilingApply, PROFILE_KEYS, type CurrentFilingProfile } from '@/lib/autofill/filingCandidates';
import { splitFinanceWrite } from '@/lib/autofill/financeWrite';
import { enrichSegments } from '@/lib/autofill/management';
import { documentInputs } from '@/lib/autopilot/documentInputs';
import { applyStage1Inputs } from '@/lib/autopilot/applyStage1';
import { makeSnapshot } from '@/lib/autopilot/snapshot';
import type { Snapshot } from '@/lib/autopilot/schema';
import { approvedEvidence } from '@/lib/autofill/approvedEvidence';
import { buildDbRowFromState, buildFinanceCsvUnitMeta, buildStateFromDbRow } from '@/utils/supabase/strategy';
import { pdfExcerpts } from '@/lib/autofill/understand';
import { applyPolicy } from '@/lib/autofill/management';
import { collectSite } from '@/lib/autofill/officialSite';
import type { StrategyState } from '@/store/strategyStore';

const root = process.env.INTAKE_MATERIALS;
const replay = root ? test : test.skip;
const load = (file: string) => fs.readFileSync(path.join(root!, file));
const companyName = reference.company;

replay(
  '第121期の比較表示2期、承認と自動補完、DB行変換、次工程の参照',
  async () => {
    const start = performance.now();
    const { pages } = await parsePdf(load('can.pdf'));
    const candidates = normalizeCandidates(buildCandidatesFromPdfText(pages).map((c) => ({ ...c, source: 'can.pdf' })));
    const profiles = [extractProfileFromPages(pages, 'can.pdf')];
    const built = buildDocumentCandidate({
      candidates,
      profiles,
      autoPilotCompany: companyName,
      fetchedAt: new Date().toISOString(),
    });
    if (built.status !== 'FOUND') throw Error(built.message);
    const manual = buildDocumentCandidate({ candidates, profiles, fetchedAt: new Date().toISOString() });
    if (manual.status !== 'FOUND') throw Error(manual.message);
    const candidate = manual.candidate;
    expect(pages).toHaveLength(98);
    expect(Object.keys(built.candidate.evidence ?? {})).toHaveLength(48);
    const names = Object.keys(reference.segments);
    const plan = planFilingApply({
      candidate,
      current: {} as CurrentFilingProfile,
      currentFinance: [],
      selectedYears: reference.years,
      selectedProfile: PROFILE_KEYS,
      overwriteProfile: [],
      overwriteYears: [],
      selectedSegments: true,
      segmentPlNames: names,
      segmentBsNames: names,
    });
    const { pl, bs } = splitFinanceWrite(plan, [], []);
    const businessSegments = enrichSegments(
      plan.segmentsPatch!.map(({ name }) => ({ name, id: name })),
      candidate,
    );
    const intakeSources = approvedEvidence(
      candidate,
      {} as StrategyState,
      { financePL: pl, financeBS: bs, segmentPL: plan.segmentPlPatch, segmentBS: plan.segmentBsPatch } as StrategyState,
    );
    expect(Object.keys(intakeSources).length).toBe(48);
    const row = buildDbRowFromState({
      ...plan.profilePatch,
      businessSegments,
      financePL: pl,
      csvFinanceData: {
        ...buildFinanceCsvUnitMeta({ csvFinanceData: { intakeSources } }),
        financeBS: bs,
        segmentPL: plan.segmentPlPatch,
        segmentBS: plan.segmentBsPatch,
        financeUnitConfirmed: { pl: reference.years, bs: true, segmentPL: names, segmentBS: names },
      },
    } as never);
    const reloaded = buildStateFromDbRow(JSON.parse(JSON.stringify(row))) as unknown as StrategyState;
    expect(reloaded.csvFinanceData).toMatchObject({ intakeSources });
    const snapshot = makeSnapshot(row, '2026-12');
    const auto = documentInputs({ companyName } as Snapshot, built.candidate);
    const state = {
      companyName,
      setProfile: (p: object) => Object.assign(state, p),
      setFinancePL: (financePL: unknown) => Object.assign(state, { financePL }),
      setFinanceBS: (financeBS: unknown) => Object.assign(state, { financeBS }),
      setSegmentPL: (segmentPL: unknown) => Object.assign(state, { segmentPL }),
      setSegmentBS: (segmentBS: unknown) => Object.assign(state, { segmentBS }),
    } as unknown as StrategyState;
    expect(applyStage1Inputs(state, auto)).toBe('applied');
    expect(applyStage1Inputs(state, auto)).toBe('unchanged');
    const elapsed = performance.now() - start;
    const expected = (fields: Record<string, number[]>, i: number) =>
      Object.fromEntries(Object.entries(fields).map(([k, values]) => [k, values[i] * 1000]));
    for (const [i, year] of reference.years.entries()) {
      for (const data of [reloaded, state]) {
        expect(data.financePL?.find((r) => r.year === year)).toMatchObject(expected(reference.companyPL, i));
        expect(data.financeBS?.find((r) => r.year === year)).toMatchObject(expected(reference.companyBS, i));
        for (const [name, fields] of Object.entries(reference.segments)) {
          expect({
            ...data.segmentPL?.[name]?.find((r) => r.year === year),
            ...data.segmentBS?.[name]?.find((r) => r.year === year),
          }).toMatchObject(expected(fields, i));
          expect(data.businessSegments?.find((s) => s.name === name)?.summary).toContain(
            name.startsWith('金属') ? '18L缶' : '建物',
          );
        }
      }
    }
    if (!snapshot.ok) throw Error(snapshot.reason);
    expect(snapshot.snapshot.actuals[0]).toMatchObject({
      year: 2026,
      revenueMJPY: 11442.246,
      operatingIncomeMJPY: -307.863,
    });
    expect(snapshot.snapshot.registeredSegmentActuals).toHaveLength(2);
    console.info('public replay', pages.length, 'pages, 32+16 values', Math.round(elapsed), 'ms');
  },
  30000,
);

replay('公式サイトの実HTMLを同じページ選択・照合処理で再生', async () => {
  const fixtures: Record<string, string> = {
    'https://www.ngk.co.jp/': 'ngk',
    'https://www.ngk.co.jp/info/outline/': 'ngkAbout',
    'https://www.ngk.co.jp/info/division/': 'ngkBs',
    'https://www.ngk.co.jp/info/philosophy/': 'ngkMVV',
    'https://www.ngk.co.jp/info/vision/': 'ngkVision',
    'https://www.tanseisha.co.jp/': 'tan',
    'https://www.tanseisha.co.jp/company/about': 'tanAbout',
    'https://www.takenaka.co.jp/': 'takenakaHome',
    'https://www.takenaka.co.jp/corp/outline/': 'takenakaAbout',
    'https://www.nihonseikan.co.jp/': 'can',
    'https://www.nihonseikan.co.jp/company/index.html': 'canAbout',
  };
  const fetchPage = async (u: URL) => load(fixtures[u.href]).toString('utf8');
  const run = async (name: string, host: string) => {
    const start = performance.now();
    const data = await collectSite(name, 'https://www.' + host + '.co.jp/', new AbortController().signal, fetchPage);
    console.info('site replay', name, Math.round(performance.now() - start), 'ms');
    return data;
  };
  const old = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const ngk = await run('NGK', 'ngk');
    const tan = await run('株式会社丹青社', 'tanseisha');
    const can = await run(companyName, 'nihonseikan');
    const takenaka = await run('株式会社竹中工務店', 'takenaka');
    console.info(
      [ngk, tan, can, takenaka].map((c) => [
        c?.filer.name,
        c?.profileExtra.location?.value,
        c?.profileExtra.employees?.value,
        c?.segments?.items.map((i) => i.name),
        c?.policy?.entries.map((e) => e.key),
      ]),
    );
    expect(ngk?.segments?.items.map((i) => i.name)).toEqual([
      'エンバイロメント事業',
      'デジタルソサエティ事業',
      'エネルギー&インダストリー事業',
    ]);
    expect(ngk?.segments?.items.map((i) => i.summary)).toEqual([
      expect.stringContaining('排ガス'),
      expect.stringContaining('エレクトロニクス'),
      expect.stringContaining('がいし'),
    ]);
    expect(ngk?.policy?.entries.find((e) => e.key === 'mission')?.text).toContain('社会に新しい価値');
    expect(ngk?.policy?.entries.find((e) => e.key === 'value')?.text).toContain('信頼こそが全ての礎');
    expect(ngk?.policy?.entries.find((e) => e.key === 'vision')?.text).toContain('独自のセラミック技術');
    const state = {
      companyName: ngk?.filer.name,
      setMVV: (patch: object) => Object.assign(state, patch),
    } as unknown as StrategyState;
    expect(applyPolicy(state, ngk?.policy)).toBe(true);
    expect(applyPolicy(state, ngk?.policy)).toBe(false);
    const saved = buildDbRowFromState(state as never);
    expect(buildStateFromDbRow(JSON.parse(JSON.stringify(saved)))).toMatchObject({
      mission: state.mission,
      vision: state.vision,
      value: state.value,
    });
    const next = makeSnapshot(saved, '2026-12');
    if (!next.ok) throw Error(next.reason);
    expect(next.snapshot.principles).toMatchObject({
      mission: state.mission,
      vision: state.vision,
      values: state.value,
    });
    expect(ngk?.profileExtra.employees?.value).toBe(19869);
    expect(tan?.profileExtra.employees?.value).toBe(1579);
    expect(can?.profileExtra.employees?.value).toBe(102);
    expect(takenaka?.profileExtra.employees?.value).toBe(7907);
    expect(await run('他社', 'tanseisha')).toBeNull();
  } finally {
    if (old) process.env.OPENAI_API_KEY = old;
  }
});

replay(
  '画像短信と文字化け中計から視覚入力を作る。モデル呼出しは行わない',
  async () => {
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'offline-render-only';
    try {
      for (const [file, count] of [
        ['results.pdf', 4],
        ['plan.pdf', 1],
      ] as const) {
        const bytes = load(file);
        const { pages } = await parsePdf(bytes);
        expect(buildCandidatesFromPdfText(pages)).toHaveLength(0);
        const parts = await pdfExcerpts(bytes, pages, file, false);
        const images = parts.filter((p) => p.image?.startsWith('data:image/'));
        expect(images).toHaveLength(count);
        expect(images.some((p) => p.ref.endsWith(' P1'))).toBe(true);
      }
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  },
  30000,
);
