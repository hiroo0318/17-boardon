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
create or replace function boardon.admin_save_account(
  p_id uuid, p_login_id text, p_name text, p_role text, p_org uuid, p_active boolean default true)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); pw text; nid uuid;
begin
  if boardon._role(me) <> 'admin' then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if p_id is null then
    pw := substr(boardon._token(), 1, 10);
    insert into boardon.account(login_id, password_hash, name, role, org_unit_id, is_demo)
    values (p_login_id, extensions.crypt(pw, extensions.gen_salt('bf')), p_name, p_role, p_org, false)
    returning id into nid;
    return json_build_object('id', nid, 'initial_password', pw);
  end if;
  update boardon.account set login_id = p_login_id, name = p_name, role = p_role,
         org_unit_id = p_org, is_active = p_active where id = p_id;
  return json_build_object('id', p_id);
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
