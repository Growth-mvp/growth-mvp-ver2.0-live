type AnyRecord = Record<string, any>;

export type DepartmentsConflict = {
  departmentName: string;
  projectId: string | null;
  title: string;
  path?: string;
};

export type DepartmentsMergeOutcome =
  | { ok: true; departments: AnyRecord[] }
  | { ok: false; conflicts: DepartmentsConflict[] };

export type SnapshotMergeOutcome =
  | { ok: true; snapshot: AnyRecord }
  | { ok: false; conflicts: DepartmentsConflict[] };

/* DB jsonb のキー順は比較対象にしない。undefined と null は別の状態として扱う。 */
const stableJson = (v: unknown): string => {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    return '{' + Object.keys(obj).sort().filter((k) => obj[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stableJson(obj[k])).join(',') + '}';
  }
  return JSON.stringify(v);
};
export const sameJson = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
const same = sameJson;

/* 最後に同期した部門から利用者が変えた場合だけ true。 */
export const hasLocalDepartmentEdits = (local: unknown, lastSynced: unknown): boolean =>
  lastSynced !== undefined && !sameJson(local, lastSynced);

const META_KEYS = new Set([
  'id', 'strategyId', 'companyId', 'userId', 'createdAt', 'updatedAt', 'updatedBy', 'revision',
  'updated_at', 'created_at', 'updated_by', 'user_id', 'company_id', 'strategy_id',
]);

type MergeContext = { departmentName: string; projectId: string | null; path: string };

function conflict(context: MergeContext, title: string, conflicts: DepartmentsConflict[]) {
  conflicts.push({ ...context, title });
}

function objectId(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const id = (value as AnyRecord).id;
  if ((typeof id !== 'string' && typeof id !== 'number') || String(id).trim() === '') return null;
  return String(id);
}

function uniqueIdMap(value: unknown[]): Map<string, unknown> | null {
  const map = new Map<string, unknown>();
  for (const item of value) {
    const id = objectId(item);
    if (id === null || map.has(id)) return null;
    map.set(id, item);
  }
  return map;
}

function withLegacyDepartmentIds(value: unknown[]): unknown[] | null {
  const names = new Set<string>();
  const out: unknown[] = [];
  for (const item of value) {
    const record = isRecord(item) ? item : null;
    if (!record) return null;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    // Names are only an ID migration key for legacy rows, but duplicate names are
    // ambiguous even when one duplicate already has a canonical ID.
    if (name) {
      if (names.has(name)) return null;
      names.add(name);
    }
    if (objectId(record) !== null) { out.push(item); continue; }
    if (!name) return null;
    // Older persisted rows have no department ID. A stable, name-derived migration key avoids
    // positional matching; it is written into the merged JSON so subsequent saves have an ID.
    out.push({ ...record, id: `legacy-dept:${encodeURIComponent(name)}` });
  }
  return out;
}

function alignLegacyProjectIds(base: unknown[], local: unknown[], server: unknown[]): [unknown[], unknown[], unknown[]] | null {
  const b = base.map((item) => isRecord(item) ? { ...item } : item);
  const l = local.map((item) => isRecord(item) ? { ...item } : item);
  const s = server.map((item) => isRecord(item) ? { ...item } : item);
  const titles = new Set<string>();
  for (const item of b) {
    if (!isRecord(item) || objectId(item) !== null) continue;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title || titles.has(title)) return null;
    titles.add(title);
    const byTitle = (items: unknown[]) => items.filter((x) => isRecord(x) && String(x.title ?? '').trim() === title);
    const localTitle = byTitle(l);
    const serverTitle = byTitle(s);
    if (localTitle.length > 1 || serverTitle.length > 1) return null;
    const candidates = [...localTitle, ...serverTitle];
    const knownIds = Array.from(new Set(candidates.map(objectId).filter((id): id is string => id !== null)));
    if (knownIds.length > 1) return null;
    const id = knownIds[0] ?? `legacy-project:${encodeURIComponent(title)}`;
    (item as AnyRecord).id = id;
    for (const items of [l, s]) {
      const matching = items.find((x) => isRecord(x) && (objectId(x) === id || String(x.title ?? '').trim() === title));
      if (matching && isRecord(matching) && objectId(matching) === null) matching.id = id;
    }
  }
  return [b, l, s];
}

function idForDisplay(context: MergeContext, id: string) {
  return context.projectId ?? (context.path === 'departments' ? null : id);
}

function mergeValue(
  base: unknown,
  local: unknown,
  server: unknown,
  context: MergeContext,
  conflicts: DepartmentsConflict[],
): unknown {
  const localChanged = !same(local, base);
  const serverChanged = !same(server, base);
  if (!localChanged) return server;
  if (!serverChanged || same(local, server)) return local;

  if (Array.isArray(base) && Array.isArray(local) && Array.isArray(server)) {
    const aligned = context.path.endsWith('.projects') ? alignLegacyProjectIds(base, local, server) : [base, local, server] as [unknown[], unknown[], unknown[]];
    const bMap = aligned ? uniqueIdMap(aligned[0]) : null;
    const lMap = aligned ? uniqueIdMap(aligned[1]) : null;
    const sMap = aligned ? uniqueIdMap(aligned[2]) : null;
    if (!bMap || !lMap || !sMap) {
      conflict(context, 'IDのない配列が同時に変更されました', conflicts);
      return local;
    }
    return mergeIdArray(base, local, server, bMap, lMap, sMap, context, conflicts);
  }

  if (isRecord(base) && isRecord(local) && isRecord(server)) {
    return mergeRecord(base, local, server, context, conflicts);
  }

  conflict(context, '同じ項目が別々に更新されました', conflicts);
  return local;
}

function isRecord(value: unknown): value is AnyRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function mergeRecord(
  base: AnyRecord,
  local: AnyRecord,
  server: AnyRecord,
  context: MergeContext,
  conflicts: DepartmentsConflict[],
): AnyRecord {
  const result: AnyRecord = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(server)]);
  for (const key of keys) {
    const nextContext = {
      ...context,
      path: context.path ? `${context.path}.${key}` : key,
      ...(key === 'departments' ? { departmentName: '' } : {}),
    };
    let b = base[key];
    let l = local[key];
    let s = server[key];
    if (key === 'departments' && Array.isArray(b) && Array.isArray(l) && Array.isArray(s)) {
      const normalized = [withLegacyDepartmentIds(b), withLegacyDepartmentIds(l), withLegacyDepartmentIds(s)];
      if (normalized.some((items) => items === null)) {
        conflict(nextContext, '部門IDが欠落または重複しています', conflicts);
        continue;
      }
      [b, l, s] = normalized as unknown[][];
    }
    const value = mergeValue(b, l, s, nextContext, conflicts);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function mergeIdArray(
  base: unknown[],
  local: unknown[],
  server: unknown[],
  bMap: Map<string, unknown>,
  lMap: Map<string, unknown>,
  sMap: Map<string, unknown>,
  context: MergeContext,
  conflicts: DepartmentsConflict[],
): unknown[] {
  const merged = new Map<string, unknown>();
  const allIds = new Set([...bMap.keys(), ...lMap.keys(), ...sMap.keys()]);

  for (const id of allIds) {
    const b = bMap.get(id);
    const l = lMap.get(id);
    const s = sMap.get(id);
    const hasB = bMap.has(id);
    const hasL = lMap.has(id);
    const hasS = sMap.has(id);
    const displayItem = (s ?? l ?? b) as AnyRecord | undefined;
    const itemContext: MergeContext = {
      ...context,
      departmentName: context.path.startsWith('departments') ? String(displayItem?.name ?? context.departmentName) : context.departmentName,
      projectId: context.path.includes('.projects') ? idForDisplay(context, id) : context.projectId,
      path: `${context.path}[id=${id}]`,
    };

    if (!hasB) {
      if (hasL && hasS) {
        if (same(l, s)) merged.set(id, s);
        else conflict(itemContext, '同じIDの追加内容が異なります', conflicts);
      } else merged.set(id, hasS ? s : l);
      continue;
    }

    if (!hasL && !hasS) continue;
    if (!hasL) {
      if (same(b, s)) continue; // local deletion; server did not edit
      conflict(itemContext, '削除と編集が競合しました', conflicts);
      continue;
    }
    if (!hasS) {
      if (same(b, l)) continue; // server deletion; local did not edit
      conflict(itemContext, '編集と削除が競合しました', conflicts);
      continue;
    }

    const item = mergeValue(b, l, s, itemContext, conflicts);
    if (item !== undefined) merged.set(id, item);
  }

  if (conflicts.length > 0) return local;

  // 識別と値のマージは必ずIDで行う。表示順は片側だけが変えた場合に限りその順を採り、
  // 両側の並べ替えが衝突したときは無断で順番を選ばず保存を止める。
  const baseOrder = base.map((v) => objectId(v)!).filter((id) => merged.has(id));
  const localOrder = local.map((v) => objectId(v)!).filter((id) => merged.has(id));
  const serverOrder = server.map((v) => objectId(v)!).filter((id) => merged.has(id));
  const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
  const commonBaseIds = new Set(baseOrder.filter((id) => localOrder.includes(id) && serverOrder.includes(id)));
  const commonBaseOrder = baseOrder.filter((id) => commonBaseIds.has(id));
  const localBaseOrder = localOrder.filter((id) => commonBaseIds.has(id));
  const serverBaseOrder = serverOrder.filter((id) => commonBaseIds.has(id));
  const localReordered = !sameOrder(localBaseOrder, commonBaseOrder);
  const serverReordered = !sameOrder(serverBaseOrder, commonBaseOrder);
  if (localReordered && serverReordered && !sameOrder(localBaseOrder, serverBaseOrder)) {
    conflict(context, '配列の並び順が競合しました', conflicts);
    return local;
  }
  const preferred = localReordered ? localOrder : serverOrder;
  const ordered = [...preferred, ...serverOrder, ...localOrder];
  const unique = [...new Set(ordered)].filter((id) => merged.has(id));
  for (const id of merged.keys()) if (!unique.includes(id)) unique.push(id);
  return unique.map((id) => merged.get(id));
}

/**
 * Base / Local / Server の全体スナップショットを3方向で統合する。
 * 配列内の識別可能なrecordは一意IDでマージし、欠落/重複IDの同時変更は競合にする。
 * scalar配列（例: 旧kpis string[]）は両側が変えた場合に競合扱いとし、位置で対応付けない。
 */
export function mergeStrategySnapshots(input: {
  base: AnyRecord;
  local: AnyRecord;
  server: AnyRecord;
}): SnapshotMergeOutcome {
  const conflicts: DepartmentsConflict[] = [];
  const snapshot = mergeRecord(input.base, input.local, input.server, { departmentName: '', projectId: null, path: '' }, conflicts);
  for (const key of META_KEYS) {
    if (input.server[key] !== undefined) snapshot[key] = input.server[key];
  }
  if (conflicts.length) return { ok: false, conflicts };
  return { ok: true, snapshot };
}

/** Compatibility wrapper used by existing callers and tests. */
export function mergeDepartmentsForConflict(input: {
  base: AnyRecord[];
  local: AnyRecord[];
  server: AnyRecord[];
}): DepartmentsMergeOutcome {
  const result = mergeStrategySnapshots({ base: { departments: input.base }, local: { departments: input.local }, server: { departments: input.server } });
  return result.ok
    ? { ok: true, departments: result.snapshot.departments ?? [] }
    : { ok: false, conflicts: result.conflicts };
}

/** 保存の結果の revision が進んだかを判定する。 */
export function assessRevisionAdvance(input: {
  before: number | undefined;
  after: number | undefined;
}): 'advanced' | 'not_advanced' | 'unknown' {
  if (typeof input.before !== 'number' || typeof input.after !== 'number') return 'unknown';
  return input.after > input.before ? 'advanced' : 'not_advanced';
}
