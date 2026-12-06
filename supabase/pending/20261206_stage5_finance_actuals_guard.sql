-- 本番適用は別途承認後。既存行の更新や権限ポリシーの置き換えは行わない。
-- 戦略の一般編集と、認証済みAPIでの財務実績・変更履歴の更新を区別する。
begin;

create or replace function public.stage5_finance_actual_entries(departments jsonb, retained_departments jsonb default null)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
    select coalesce(jsonb_agg(entry order by entry), '[]'::jsonb)
    from jsonb_array_elements(
      case when jsonb_typeof(departments) = 'array' then departments else '[]'::jsonb end
    ) as d(value)
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(d.value -> 'projects') = 'array' then d.value -> 'projects' else '[]'::jsonb end
    ) as p(value)
    cross join lateral (
      select jsonb_build_array(
        p.value ->> 'id',
        coalesce(nullif(p.value -> 'financeActuals', 'null'::jsonb), '[]'::jsonb),
        coalesce(nullif(p.value -> 'financeActualHistory', 'null'::jsonb), '[]'::jsonb)
      ) as entry
    ) as fact
    where ((fact.entry -> 1) <> '[]'::jsonb or (fact.entry -> 2) <> '[]'::jsonb)
      and (
        retained_departments is null
        or exists (
          select 1
          from jsonb_array_elements(
            case when jsonb_typeof(retained_departments) = 'array' then retained_departments else '[]'::jsonb end
          ) as rd(value)
          cross join lateral jsonb_array_elements(
            case when jsonb_typeof(rd.value -> 'projects') = 'array' then rd.value -> 'projects' else '[]'::jsonb end
          ) as rp(value)
          where nullif(p.value ->> 'id', '') is not null
            and rp.value ->> 'id' = p.value ->> 'id'
        )
      );
$$;

create or replace function public.stage5_guard_finance_actual_entries()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  previous jsonb := '[]'::jsonb;
begin
  -- 認証済みのUIとAIの保存は、所属・管理職以上の権限・版を検証する共通APIを経由する。
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    -- UIでの施策・部門削除は許可する。保持される施策の実績だけを比較し、
    -- 通常保存・STAGE3/4編集・所属部門変更による実績の改変/消去は引き続き拒否する。
    previous := public.stage5_finance_actual_entries(old.departments, new.departments);
  end if;
  if public.stage5_finance_actual_entries(new.departments) is distinct from previous then
    raise exception 'stage5_finance_actuals_require_api' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger stage5_finance_actual_entries_guard
before insert or update of departments on public.strategy_data
for each row execute function public.stage5_guard_finance_actual_entries();

commit;
