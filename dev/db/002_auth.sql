-- 보드온 PoC — 로그인·세션·관계 함수
-- 브라우저: supabase-js 를 받은 스키마로 열고, 로그인 뒤 요청 헤더 x-boardon-session 에 세션 토큰을 붙인다.
-- MCP 서버(Vercel): 요청자의 연결 키를 헤더 x-boardon-key 로 넘긴다.
-- 연결 프로그램(시연 PC): 헤더 x-boardon-connector 로 연결 프로그램 토큰을 넘긴다.
-- 암호 함수는 Supabase 기본 extensions 스키마의 pgcrypto 를 쓴다(스키마 밖을 바꾸지 않음 — 이미 켜져 있는지 확인 필요).

create or replace function boardon._hdr(name text) returns text
language sql stable set search_path = '' as $$
  select nullif(current_setting('request.headers', true), '')::json ->> name
$$;

create or replace function boardon._sha(v text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(v, 'sha256'), 'hex')
$$;

create or replace function boardon._token() returns text
language sql volatile set search_path = '' as $$
  select encode(extensions.gen_random_bytes(32), 'hex')
$$;

-- 지금 요청한 사람. 세션 → 연결 키 순서. 없으면 null
create or replace function boardon.me() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid; s text; k text;
begin
  s := boardon._hdr('x-boardon-session');
  if s is not null then
    select a.id into v from boardon.session x join boardon.account a on a.id = x.account_id
     where x.token_hash = boardon._sha(s) and x.expires_at > now() and a.is_active;
    if v is not null then return v; end if;
  end if;
  k := boardon._hdr('x-boardon-key');
  if k is not null then
    select a.id into v from boardon.mcp_key m join boardon.account a on a.id = m.account_id
     where m.key_hash = boardon._sha(k) and m.revoked_at is null and a.is_active;
  end if;
  return v;
end $$;

create or replace function boardon._require() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := boardon.me();
begin
  if v is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  return v;
end $$;

-- 호출 경로: 'web' | 'mcp'
create or replace function boardon._channel() returns text
language sql stable set search_path = '' as $$
  select case when boardon._hdr('x-boardon-session') is not null then 'web' else 'mcp' end
$$;

-- ───────── 로그인 (01) ─────────
create or replace function boardon.login(p_login_id text, p_password text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare a boardon.account; t text;
begin
  select * into a from boardon.account where login_id = p_login_id and is_active;
  if a.id is null or a.password_hash <> extensions.crypt(p_password, a.password_hash) then
    raise exception 'LOGIN_FAILED' using errcode = '28P01';
  end if;
  t := boardon._token();
  insert into boardon.session(token_hash, account_id, expires_at)
  values (boardon._sha(t), a.id, now() + interval '12 hours');   -- 만료 시간: 기획서 미명시, 임시 12시간
  return json_build_object('token', t, 'account', boardon._account_json(a.id));
end $$;

create or replace function boardon.logout() returns void
language sql volatile security definer set search_path = '' as $$
  delete from boardon.session where token_hash = boardon._sha(boardon._hdr('x-boardon-session'))
$$;

-- 로그인 화면 데모 계정 목록(01 ④) — 비밀번호는 주지 않는다
create or replace function boardon.demo_accounts() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object('login_id', a.login_id, 'name', a.name, 'role', a.role, 'org', o.name)
                           order by a.role, a.name), '[]')
    from boardon.account a left join boardon.org_unit o on o.id = a.org_unit_id
   where a.is_demo and a.is_active
$$;

-- ───────── 조직 관계 ─────────
create or replace function boardon._team_of(acc uuid) returns uuid
language sql stable set search_path = '' as $$
  select o.id from boardon.account a join boardon.org_unit o on o.id = a.org_unit_id
   where a.id = acc and o.level = 'team'
$$;

create or replace function boardon._division_of_org(org uuid) returns uuid
language sql stable set search_path = '' as $$
  select case o.level when 'division' then o.id when 'team' then o.parent_id end
    from boardon.org_unit o where o.id = org
$$;

create or replace function boardon._division_of(acc uuid) returns uuid
language sql stable set search_path = '' as $$
  select boardon._division_of_org(a.org_unit_id) from boardon.account a where a.id = acc
$$;

create or replace function boardon._role(acc uuid) returns text
language sql stable set search_path = '' as $$ select role from boardon.account where id = acc $$;

create or replace function boardon._account_json(acc uuid) returns json
language sql stable set search_path = '' as $$
  select json_build_object('id', a.id, 'login_id', a.login_id, 'name', a.name, 'role', a.role,
           'org_unit_id', a.org_unit_id, 'org_name', o.name,
           'team_id', boardon._team_of(a.id), 'division_id', boardon._division_of(a.id),
           'view_mode', a.view_mode)
    from boardon.account a left join boardon.org_unit o on o.id = a.org_unit_id where a.id = acc
$$;

create or replace function boardon.whoami() returns json
language sql stable security definer set search_path = '' as $$
  select boardon._account_json(boardon._require())
$$;

-- ───────── 위클리 열람 규칙 ─────────
-- 팀 위클리 조회: 그 팀 담당자·팀장, 그 본부 본부장, 대표, 관리자
create or replace function boardon._can_view_team(acc uuid, team uuid) returns boolean
language sql stable set search_path = '' as $$
  select case boardon._role(acc)
    when 'member'        then boardon._team_of(acc) = team
    when 'team_lead'     then boardon._team_of(acc) = team
    when 'division_head' then boardon._division_of(acc) = boardon._division_of_org(team)
    when 'ceo'   then true
    when 'admin' then true
    else false end
$$;

-- 팀 위클리 상세(업무 내역) 열람: 같은 팀 담당자 제외
create or replace function boardon._can_view_team_detail(acc uuid, team uuid) returns boolean
language sql stable set search_path = '' as $$
  select boardon._can_view_team(acc, team) and boardon._role(acc) <> 'member'
$$;

-- 본부 위클리 조회: 그 본부 소속 전원, 대표, 관리자 — 다른 본부 불가
create or replace function boardon._can_view_division(acc uuid, div uuid) returns boolean
language sql stable set search_path = '' as $$
  select boardon._role(acc) in ('ceo','admin') or boardon._division_of(acc) = div
$$;

-- ───────── 주(week) 계산 — 서울 기준 ─────────
create or replace function boardon._today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Asia/Seoul')::date $$;

create or replace function boardon._week_start(d date) returns date
language sql immutable set search_path = '' as $$ select (d - (extract(isodow from d)::int - 1)) $$;

-- 그 주의 정리 시점(서울 시각 → timestamptz)
create or replace function boardon._close_at(ws date) returns timestamptz
language sql stable set search_path = '' as $$
  select ((ws + (c.weekday - 1)) + c.close_time) at time zone 'Asia/Seoul' from boardon.close_setting c
$$;

create or replace function boardon._is_closed(ws date) returns boolean
language sql stable set search_path = '' as $$ select now() >= boardon._close_at(ws) $$;

-- ───────── 관리자: 계정 만들기(초기 비밀번호 한 번만 돌려줌, 10 ④) ─────────
-- 계정·조직 관리 관리자 함수 (016, 2026-12-10)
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

-- 외부에 열 함수: anon 이 부를 수 있게. 밑줄로 시작하는 내부 함수는 열지 않는다.
-- (적용 순서상 003 이후에도 한 번 더 실행 — 004_grants.sql)

-- 본인 비밀번호 변경 (015, 2026-12-10)
create or replace function boardon.change_password(p_current text, p_new text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); h text;
begin
  select password_hash into h from boardon.account where id = me;
  if h is null or h <> extensions.crypt(coalesce(p_current, ''), h) then
    raise exception 'WRONG_PASSWORD' using errcode = '28P01'; end if;
  if char_length(coalesce(p_new, '')) < 8 then
    raise exception 'PASSWORD_TOO_SHORT' using errcode = '22023'; end if;
  update boardon.account set password_hash = extensions.crypt(p_new, extensions.gen_salt('bf')) where id = me;
end $$;

-- 관리자 비밀번호 초기화 (017, 2026-12-10)
create or replace function boardon.admin_reset_password(p_id uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare pw text := substr(boardon._token(), 1, 10);
begin
  perform boardon._require_admin();
  update boardon.account set password_hash = extensions.crypt(pw, extensions.gen_salt('bf')) where id = p_id;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return json_build_object('id', p_id, 'initial_password', pw);
end $$;
