/* 再生成プレビューの署名。対象・計画書version・草案内容が生成時から変わらず、期限内であることを確かめる。 */
import { createHash, createHmac, timingSafeEqual } from 'crypto';

import type { PlanDocKey } from './planDocumentStore';

const TTL_MS = 30 * 60 * 1000;

type Claims = { key: PlanDocKey; draft: string; version: number; exp: number };

const digestOf = (draft: unknown): string => createHash('sha256').update(JSON.stringify(draft)).digest('hex');
const macOf = (secret: string, body: string): string => createHmac('sha256', secret).update(body).digest('base64url');

export function signPreview(
  secret: string,
  key: PlanDocKey,
  draft: Record<string, unknown>,
  version: number,
  nowMs: number
): string {
  if (!Number.isSafeInteger(version) || version < 1) throw new Error('Invalid preview version');
  const claims: Claims = { key, draft: digestOf(draft), version, exp: nowMs + TTL_MS };
  const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return `${body}.${macOf(secret, body)}`;
}

export function verifyPreview(
  secret: string,
  token: string,
  key: PlanDocKey,
  draft: Record<string, unknown>,
  version: number,
  nowMs: number
): boolean {
  if (!Number.isSafeInteger(version) || version < 1) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'utf8');
  const expected = Buffer.from(macOf(secret, body), 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  let claims: Claims;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Claims;
  } catch {
    return false;
  }
  return (
    claims.key?.companyId === key.companyId &&
    claims.key?.strategyId === key.strategyId &&
    claims.key?.projectId === key.projectId &&
    claims.draft === digestOf(draft) &&
    Number.isSafeInteger(claims.version) && claims.version === version &&
    claims.exp > nowMs
  );
}
