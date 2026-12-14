/* 実行画面の検証用サーバーに、議事録APIと実行画面の保存・集計をつなぐ（評価専用）。
 * 実際の route.ts（議事録の一覧・保存・生成・参加者、実行状況の集計）を、隔離DB（PGlite）の上で動かす。
 * 差し替えは、Supabase の管理クライアント、認証、AIの応答だけ。 */
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { GET as listGET, POST as listPOST } from '../../../app/api/stage5/project-meetings/route';
import { POST as generatePOST } from '../../../app/api/stage5/project-meetings/generate/route';
import { GET as participantsGET } from '../../../app/api/stage5/project-meetings/participants/route';
import { GET as executionSummaryGET } from '../../../app/api/stage5/execution-summary/route';
import { makeAdmin, runSteps, type Sql } from './admin';
import { aiGate } from './stubs/openai';
import { setHarnessHeaders } from './stubs/nextHeaders';

/* progress_logs は基準のスキーマ（eval/rls/progress_logs/fixtures/base-schema.sql）の定義を流用する。
 * okrs は基準の定義が RLS 判定用に縮約されているため、本番の定義（supabase/schema_remote_20260708.sql）を流用する。
 * companies・company_members は土台（standin）にあるため、ここでは作らない。 */
function progressLogsSlice(): string {
  const text = readFileSync('eval/rls/progress_logs/fixtures/base-schema.sql', 'utf8');
  const start = text.indexOf('create table public.progress_logs (');
  const end = text.indexOf('alter table public.progress_logs enable row level security;');
  if (start < 0 || end < 0) throw new Error('基準スキーマの範囲が見つからない');
  return text.slice(start, end);
}

function okrsFromRemoteSchema(): string[] {
  const text = readFileSync('supabase/schema_remote_20260708.sql', 'utf8');
  const start = text.indexOf('CREATE TABLE IF NOT EXISTS "public"."okrs" (');
  const end = text.indexOf(');', start);
  const pkey = /ALTER TABLE ONLY "public"\."okrs"\s+ADD CONSTRAINT "okrs_pkey" PRIMARY KEY \("id"\);/.exec(text);
  if (start < 0 || end < 0 || !pkey) throw new Error('本番のokrsの定義が見つからない');
  return [text.slice(start, end + 1), pkey[0]];
}

export async function prepareDb(sql: Sql, userIds: string[]) {
  await sql(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  end $$`);
  await sql('create schema if not exists auth');
  await sql('create table if not exists auth.users (id uuid primary key)');
  for (const u of userIds) await sql('insert into auth.users (id) values ($1) on conflict do nothing', [u]);
  const migration = readFileSync('supabase/migrations/20261214120000_stage5_project_meetings.sql', 'utf8');
  const statements = [...migration.split(/;\s*\n/), ...okrsFromRemoteSchema(), ...progressLogsSlice().split(/;\s*\n/)];
  for (const stmt of statements.map((s) => s.replace(/^\s*(BEGIN|COMMIT)\s*$/gm, '').trim()).filter(Boolean)) {
    await sql(stmt);
  }
}

export function initHarnessApi(sql: Sql) {
  (globalThis as any).__meetingAdmin = makeAdmin(sql);
}

export function setGenerateHold(on: boolean) {
  aiGate.hold = on;
  if (!on) releaseGenerate();
}

export function releaseGenerate() {
  const waiting = aiGate.waiting.splice(0);
  for (const resolve of waiting) resolve();
  return waiting.length;
}

export function generateRequests() {
  return aiGate.requests.slice();
}

/* ブラウザの Supabase の問い合わせ（メソッドの列）を、隔離DBで実行する */
export async function handleSupabase(body: { table: string; steps: { m: string; a: unknown[] }[]; end: 'many' | 'single' | 'maybe' }) {
  return runSteps((globalThis as any).__meetingAdmin, body);
}

/* 議事録APIと実行状況の集計の経路。該当しなければ null（呼び出し側で扱う） */
export async function handleMeetingApi(req: Request): Promise<Response | null> {
  const url = new URL(req.url);
  const pathname = url.pathname;
  if (pathname === '/api/stage5/project-meetings') {
    return req.method === 'GET' ? listGET(req) : listPOST(req);
  }
  if (pathname === '/api/stage5/project-meetings/generate' && req.method === 'POST') return generatePOST(req);
  if (pathname === '/api/stage5/project-meetings/participants' && req.method === 'GET') return participantsGET(req);
  if (pathname === '/api/stage5/execution-summary' && req.method === 'GET') {
    setHarnessHeaders(req.headers);
    return executionSummaryGET(new NextRequest(req) as any) as unknown as Response;
  }
  return null;
}
