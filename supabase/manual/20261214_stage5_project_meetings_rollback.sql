-- 切り戻し（本番で実行する場合は石原の承認を得てから）。議事録が1件でもあれば中止する（保存済みデータを消さない）。
begin;
do $$
begin
  if exists (select 1 from public.stage5_project_meetings) then
    raise exception 'stage5_project_meetings has rows; rollback aborted';
  end if;
end $$;
drop table if exists public.stage5_project_meetings;
commit;
