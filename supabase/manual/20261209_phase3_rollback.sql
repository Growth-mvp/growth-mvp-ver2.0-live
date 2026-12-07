-- PHASE3 切り戻し用（20261209000000_phase3_provision_invite_atomicity.sql の逆操作）。
-- 2026-12-07 に本番の読み取り専用確認で取得した provision_company の定義を、そのまま戻す。
-- 順序: (1) アプリを切り戻す前に、招待受諾・企業作成の経路を止める。 (2) 本SQLを SQL Editor で1回実行する。
-- accept_company_invite は適用前は存在しなかったため、削除する。既に招待を受諾した行は変更しない。
DROP FUNCTION IF EXISTS public.accept_company_invite(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.provision_company(p_user_id uuid, p_company_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

declare

  v_company_id uuid;

  v_exists uuid;

begin

  if p_user_id is null or p_company_name is null or length(trim(p_company_name)) = 0 then

    raise exception 'invalid input';

  end if;



  -- 既所属ならその会社IDを返す

  select company_id into v_exists

  from public.company_members

  where user_id = p_user_id

  limit 1;



  if v_exists is not null then

    return v_exists;

  end if;



  -- 会社作成

  insert into public.companies (name, created_by)

  values (trim(p_company_name), p_user_id)

  returning id into v_company_id;



  -- 自分をadminで所属

  insert into public.company_members (company_id, user_id, role)

  values (v_company_id, p_user_id, 'admin');



  return v_company_id;

exception

  when unique_violation then

    -- 競合時も所属会社を返す

    select company_id into v_company_id

    from public.company_members

    where user_id = p_user_id

    limit 1;

    return v_company_id;

end;

$function$

ROLLBACK
REVOKE ALL ON FUNCTION public.provision_company(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_company(uuid, text) TO service_role;

