-- 보드온 추가 016 — 계정·조직 관리(SW-WB-10-00) 관리자 함수 (2026-12-10)
-- 조회(조직·계정·정리 시점), 계정 저장(아이디 중복·팀장/본부장 중복 확인·소속과 역할 맞춤·비활성화), 조직 추가·이름 변경, 정리 시점 저장
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안의 함수만 추가·교체(데이터 변경 없음)
begin;

create or replace function boardon._require_admin() returns uuid
language plpgsql stable set search_path = '' as $$
declare me uuid := boardon._require();
begin
  if boardon._role(me) <> 'admin' then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return me;
end $$;

-- ① ② ⑤ 화면 전체 조회
create or replace function boardon.admin_overview() returns json
language plpgsql stable security definer set search_path = '' as $$
begin
  perform boardon._require_admin();
  return json_build_object(
    'orgs', (select coalesce(json_agg(json_build_object('id', o.id, 'name', o.name, 'level', o.level,
               'parent_id', o.parent_id, 'biz_type', o.biz_type) order by o.level, o.sort_order, o.name), '[]')
               from boardon.org_unit o),
    'accounts', (select coalesce(json_agg(json_build_object('id', a.id, 'login_id', a.login_id, 'name', a.name,
                   'role', a.role, 'org_unit_id', a.org_unit_id, 'is_active', a.is_active, 'is_demo', a.is_demo)
                   order by a.is_active desc, array_position(array['division_head','team_lead','member','ceo','admin'], a.role), a.name), '[]')
                   from boardon.account a),
    'close', (select json_build_object('weekday', c.weekday, 'close_time', to_char(c.close_time, 'HH24:MI'))
                from boardon.close_setting c where c.id = 1));
end $$;

-- ④ ⑥ ⑦ ⑧ ⑨ 계정 저장. 새 계정이면 초기 비밀번호를 한 번만 돌려줌
drop function if exists boardon.admin_save_account(uuid, text, text, text, uuid, boolean);
create or replace function boardon.admin_save_account(
  p_id uuid, p_login_id text, p_name text, p_role text, p_org uuid,
  p_active boolean default true, p_replace_lead boolean default false)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare lvl text; need text; cur uuid; cur_name text; pw text; nid uuid;
begin
  perform boardon._require_admin();
  if coalesce(btrim(p_name), '') = '' then raise exception 'NAME_REQUIRED' using errcode = '22023'; end if;
  if coalesce(btrim(p_login_id), '') = '' then raise exception 'LOGIN_ID_REQUIRED' using errcode = '22023'; end if;
  if exists (select 1 from boardon.account where login_id = btrim(p_login_id) and id is distinct from p_id) then
    raise exception 'LOGIN_ID_TAKEN' using errcode = '23505'; end if;

  -- 소속과 역할 맞춤: 담당자·팀장=팀, 본부장=본부, 대표=전사, 관리자=어디든(없어도 됨)
  select level into lvl from boardon.org_unit where id = p_org;
  need := case p_role when 'member' then 'team' when 'team_lead' then 'team'
                      when 'division_head' then 'division' when 'ceo' then 'company' else null end;
  if p_role not in ('member','team_lead','division_head','ceo','admin') then raise exception 'BAD_ROLE' using errcode = '22023'; end if;
  if need is not null and lvl is distinct from need then raise exception 'ROLE_ORG_MISMATCH' using errcode = '22023'; end if;

  -- 팀장은 팀마다, 본부장은 본부마다 한 명 — 있으면 확인 뒤 기존 사람을 담당자로(본부장은 팀이 없어 바꿀 수 없음)
  if p_role in ('team_lead','division_head') and p_active then
    select id, name into cur, cur_name from boardon.account
     where org_unit_id = p_org and role = p_role and is_active and id is distinct from p_id limit 1;
    if cur is not null then
      if not p_replace_lead or p_role = 'division_head' then
        raise exception 'LEAD_EXISTS' using errcode = '23505', hint = cur_name; end if;
      update boardon.account set role = 'member' where id = cur;
    end if;
  end if;

  if p_id is null then
    pw := substr(boardon._token(), 1, 10);
    insert into boardon.account(login_id, password_hash, name, role, org_unit_id, is_demo)
    values (btrim(p_login_id), extensions.crypt(pw, extensions.gen_salt('bf')), btrim(p_name), p_role, p_org, false)
    returning id into nid;
    return json_build_object('id', nid, 'initial_password', pw);
  end if;
  update boardon.account set login_id = btrim(p_login_id), name = btrim(p_name), role = p_role,
         org_unit_id = p_org, is_active = p_active where id = p_id;
  if not p_active then delete from boardon.session where account_id = p_id; end if;  -- 비활성화하면 바로 로그아웃
  return json_build_object('id', p_id);
end $$;

-- ① 조직 추가·이름 변경(삭제는 두지 않음)
create or replace function boardon.admin_save_org(p_id uuid, p_name text, p_level text, p_parent uuid)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare o boardon.org_unit; plvl text;
begin
  perform boardon._require_admin();
  if coalesce(btrim(p_name), '') = '' then raise exception 'NAME_REQUIRED' using errcode = '22023'; end if;
  if p_id is not null then
    update boardon.org_unit set name = btrim(p_name) where id = p_id returning * into o;
    return json_build_object('id', o.id);
  end if;
  select level into plvl from boardon.org_unit where id = p_parent;
  if not ((p_level = 'division' and plvl = 'company') or (p_level = 'team' and plvl = 'division')) then
    raise exception 'BAD_PARENT_LEVEL' using errcode = '22023'; end if;
  insert into boardon.org_unit(name, level, parent_id, sort_order, biz_type)
  values (btrim(p_name), p_level, p_parent,
          (select coalesce(max(sort_order), 0) + 1 from boardon.org_unit where parent_id = p_parent),
          (select biz_type from boardon.org_unit where id = p_parent))
  returning * into o;
  return json_build_object('id', o.id);
end $$;

-- ⑤ 위클리 정리 시점(전사 하나)
create or replace function boardon.admin_set_close(p_weekday int, p_time text)
returns json language plpgsql volatile security definer set search_path = '' as $$
begin
  perform boardon._require_admin();
  update boardon.close_setting set weekday = p_weekday, close_time = p_time::time, updated_at = now() where id = 1;
  return json_build_object('weekday', p_weekday, 'close_time', p_time);
end $$;

revoke execute on function boardon._require_admin() from public, anon, authenticated;
grant execute on function boardon.admin_overview() to anon, authenticated;
grant execute on function boardon.admin_save_account(uuid, text, text, text, uuid, boolean, boolean) to anon, authenticated;
grant execute on function boardon.admin_save_org(uuid, text, text, uuid) to anon, authenticated;
grant execute on function boardon.admin_set_close(int, text) to anon, authenticated;

commit;
