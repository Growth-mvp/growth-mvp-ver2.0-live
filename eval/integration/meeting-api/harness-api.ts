/* 実行画面の検証用サーバーに、議事録APIをつなぐ（評価専用）。
 * 実際の route.ts（一覧・保存・生成・参加者）を、隔離DB（PGlite）の上で動かす。差し替えは Supabase の管理クライアントと、認証・所属の確認、AIの応答だけ。 */
import { readFileSync } from 'node:fs';
import { GET as listGET, POST as listPOST } from '../../../app/api/stage5/project-meetings/route';
import { POST as generatePOST } from '../../../app/api/stage5/project-meetings/generate/route';
import { GET as participantsGET } from '../../../app/api/stage5/project-meetings/participants/route';
import { makeAdmin, type Sql } from './admin';
import { aiGate } from './stubs/openai';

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
  for (const stmt of migration.split(/;\s*\n/).map((s) => s.replace(/^\s*(BEGIN|COMMIT)\s*$/gm, '').trim()).filter(Boolean)) {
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

/* 議事録APIの経路。該当しなければ null（呼び出し側で扱う） */
export async function handleMeetingApi(req: Request): Promise<Response | null> {
  const pathname = new URL(req.url).pathname;
  if (pathname === '/api/stage5/project-meetings') {
    return req.method === 'GET' ? listGET(req) : listPOST(req);
  }
  if (pathname === '/api/stage5/project-meetings/generate' && req.method === 'POST') return generatePOST(req);
  if (pathname === '/api/stage5/project-meetings/participants' && req.method === 'GET') return participantsGET(req);
  return null;
}
