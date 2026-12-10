-- 보드온 추가 022 — 권한 보완 (2026-12-10, 정책 세션 전달 · Codex 코드 검사 반영)
-- 1) 관리자 본인 비활성화·역할 내리기를 DB에서 막음(SELF_LOCKOUT)
-- 2) 연결 키(x-boardon-key)로는 MCP 도구·연결 프로그램 함수만 — 관리자 기능 전체, 비밀번호 변경,
--    팀·본부 위클리 확정·확정 취소·항목·요약 수정, AI 요약 요청은 사이트 로그인(x-boardon-session)으로만(WEB_ONLY)
--    _channel()도 '세션 헤더가 있음'이 아니라 '유효한 세션'으로 판단(가짜 세션 헤더 + 연결 키 우회를 막음)
-- 스키마 boardon 안의 함수만 바꾼다. 여러 번 실행해도 결과가 같다.
begin;

-- 지금 요청이 유효한 사이트 로그인(세션)이면 그 계정, 아니면 null
create or replace function boardon._web_account() returns uuid
language sql stable security definer set search_path = '' as $$
  select a.id from boardon.session x join boardon.account a on a.id = x.account_id
   where x.token_hash = boardon._sha(boardon._hdr('x-boardon-session')) and x.expires_at > now() and a.is_active
$$;

-- 사이트 로그인으로만 — 연결 키로 오면 WEB_ONLY, 아무것도 없으면 AUTH_REQUIRED
create or replace function boardon._require_web() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := boardon._web_account();
begin
  if v is null then
    if boardon.me() is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
    raise exception 'WEB_ONLY' using errcode = '42501';
  end if;
  return v;
end $$;

-- 호출 경로: 'web' | 'mcp' — 유효한 세션일 때만 web
create or replace function boardon._channel() returns text
language sql stable security definer set search_path = '' as $$
  select case when boardon._web_account() is not null then 'web' else 'mcp' end
$$;

-- 관리자 기능 전체: 사이트 로그인 + 관리자
create or replace function boardon._require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require_web();
begin
  if boardon._role(me) <> 'admin' then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return me;
end $$;

create or replace function boardon.admin_save_account(
  p_id uuid, p_login_id text, p_name text, p_role text, p_org uuid,
  p_active boolean default true, p_replace_lead boolean default false)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid; lvl text; need text; cur uuid; cur_name text; pw text; nid uuid;
begin
  me := boardon._require_admin();
  -- 022: 관리자 본인은 비활성화하거나 관리자가 아닌 역할로 바꾸지 못함(관리자가 없어지는 것을 막음)
  if p_id = me and (not p_active or p_role <> 'admin') then raise exception 'SELF_LOCKOUT' using errcode = '42501'; end if;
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

create or replace function boardon.change_password(p_current text, p_new text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); h text;
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  select password_hash into h from boardon.account where id = me;
  if h is null or h <> extensions.crypt(coalesce(p_current, ''), h) then
    raise exception 'WRONG_PASSWORD' using errcode = '28P01'; end if;
  if char_length(coalesce(p_new, '')) < 8 then
    raise exception 'PASSWORD_TOO_SHORT' using errcode = '22023'; end if;
  update boardon.account set password_hash = extensions.crypt(p_new, extensions.gen_salt('bf')) where id = me;
end $$;

create or replace function boardon.confirm_team_weekly(p_team uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if not boardon._is_closed(ws) then raise exception 'NOT_CLOSED_YET' using errcode = '55000'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  perform 1 from boardon.team_weekly where team_id = p_team and week_start = ws for update;
  if exists (select 1 from boardon.team_weekly where team_id = p_team and week_start = ws and confirmed_at is not null) then
    raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;

  insert into boardon.team_weekly_item(team_id, week_start, card_id, author_id, section, title, original_title,
    excluded, detail, personal_task_id, team_task_id, division_task_id, company_task_id, post_close_changed)
  select p_team, ws, l.card_id, l.author_id, l.section, coalesce(e.edited_text, l.title),
    case when e.edited_text is not null then l.title end, coalesce(e.excluded, false), l.detail,
    l.personal_task_id,
    case when e.moved_task = 'etc' then null when e.moved_task is not null then e.moved_task::uuid else l.team_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select division_id from boardon._task_path(e.moved_task::uuid)) else l.division_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select company_id from boardon._task_path(e.moved_task::uuid)) else l.company_task_id end,
    l.post_close_changed
  from boardon._team_live(p_team, ws) l
  left join boardon.team_weekly_edit e on e.team_id = p_team and e.week_start = ws
       and e.card_id = l.card_id and e.section = case l.section when 'late' then 'done' else l.section end;

  update boardon.team_weekly set confirmed_at = now(), confirmed_by = me where team_id = p_team and week_start = ws;
  return boardon.get_team_weekly(p_team, ws);
end $$;

create or replace function boardon.unconfirm_team_weekly(p_team uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if boardon._division_confirmed(boardon._division_of_org(p_team), ws) then
    raise exception 'DIVISION_CONFIRMED' using errcode = '55000',
      hint = '본부 위클리가 확정돼 있어 취소할 수 없습니다. 본부장이 본부 확정을 취소하면 다시 할 수 있습니다.';
  end if;
  delete from boardon.team_weekly_item where team_id = p_team and week_start = ws;
  update boardon.team_weekly set confirmed_at = null, confirmed_by = null where team_id = p_team and week_start = ws;
  return boardon.get_team_weekly(p_team, ws);
end $$;

create or replace function boardon.confirm_division_weekly(p_div uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if exists (select 1 from boardon.org_unit o
              left join boardon.team_weekly tw on tw.team_id = o.id and tw.week_start = ws
             where o.parent_id = p_div and o.level = 'team' and tw.confirmed_at is null) then
    raise exception 'TEAMS_NOT_CONFIRMED' using errcode = '55000';   -- 미확정 팀이 있으면 막음(2026-12-09)
  end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  perform 1 from boardon.division_weekly where division_id = p_div and week_start = ws for update;
  if boardon._division_confirmed(p_div, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;

  insert into boardon.division_weekly_item(division_id, week_start, item_ref, team_id, section, title,
    original_title, excluded, division_task_id, company_task_id)
  select p_div, ws, l.item_ref, l.team_id, l.section, coalesce(e.edited_text, l.title),
    case when e.edited_text is not null then l.title end, coalesce(e.excluded, false),
    case when e.moved_task = 'etc' then null when e.moved_task is not null then e.moved_task::uuid else l.division_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select company_id from boardon._task_path(e.moved_task::uuid)) else l.company_task_id end
  from boardon._division_live(p_div, ws) l
  left join boardon.division_weekly_edit e on e.division_id = p_div and e.week_start = ws and e.item_ref = l.item_ref;

  update boardon.division_weekly set confirmed_at = now(), confirmed_by = me where division_id = p_div and week_start = ws;
  return boardon.get_division_weekly(p_div, ws);
end $$;

create or replace function boardon.unconfirm_division_weekly(p_div uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  delete from boardon.division_weekly_item where division_id = p_div and week_start = ws;
  update boardon.division_weekly set confirmed_at = null, confirmed_by = null where division_id = p_div and week_start = ws;
  return boardon.get_division_weekly(p_div, ws);
end $$;

create or replace function boardon.edit_team_item(p_team uuid, p_week date, p_card uuid, p_section text,
  p_text text, p_moved_task text, p_excluded boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  if exists (select 1 from boardon.team_weekly where team_id = p_team and week_start = ws and confirmed_at is not null) then
    raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
  insert into boardon.team_weekly_edit(team_id, week_start, card_id, section, edited_text, moved_task, excluded, edited_by)
  values (p_team, ws, p_card, p_section, nullif(p_text, ''), nullif(p_moved_task, ''), coalesce(p_excluded, false), me)
  on conflict (team_id, week_start, card_id, section) do update
    set edited_text = excluded.edited_text, moved_task = excluded.moved_task,
        excluded = excluded.excluded, edited_by = me, edited_at = now();
end $$;

create or replace function boardon.edit_team_summary(p_team uuid, p_week date, p_summary json) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  update boardon.team_weekly set summary = p_summary::jsonb
   where team_id = p_team and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

create or replace function boardon.edit_division_item(p_div uuid, p_week date, p_ref uuid,
  p_text text, p_moved_task text, p_excluded boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  if boardon._division_confirmed(p_div, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
  insert into boardon.division_weekly_edit(division_id, week_start, item_ref, edited_text, moved_task, excluded, edited_by)
  values (p_div, ws, p_ref, nullif(p_text, ''), nullif(p_moved_task, ''), coalesce(p_excluded, false), me)
  on conflict (division_id, week_start, item_ref) do update
    set edited_text = excluded.edited_text, moved_task = excluded.moved_task,
        excluded = excluded.excluded, edited_by = me, edited_at = now();
end $$;

create or replace function boardon.edit_division_summary(p_div uuid, p_week date, p_summary json) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  update boardon.division_weekly set summary = p_summary::jsonb
   where division_id = p_div and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

create or replace function boardon.request_summary(p_scope text, p_org uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); inp json; jid uuid;
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if p_scope = 'team' then
    if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_org) then
      raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    perform boardon._ensure_team_weekly(p_org, ws);
    if exists (select 1 from boardon.team_weekly where team_id = p_org and week_start = ws and confirmed_at is not null) then
      raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
    inp := boardon.get_team_weekly(p_org, ws);
    update boardon.team_weekly set summary_status = 'pending' where team_id = p_org and week_start = ws;
  elsif p_scope = 'division' then
    if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_org) then
      raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    insert into boardon.division_weekly(division_id, week_start) values (p_org, ws) on conflict do nothing;
    if boardon._division_confirmed(p_org, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
    inp := boardon.get_division_weekly(p_org, ws);
    update boardon.division_weekly set summary_status = 'pending' where division_id = p_org and week_start = ws;
  elsif p_scope = 'company' then
    -- 전사 정리 요약 요청 주체: 기획서에 없음 — 임시로 대표·관리자(DESIGN §5)
    if boardon._role(me) not in ('ceo','admin') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    insert into boardon.company_weekly(week_start) values (ws) on conflict do nothing;
    inp := boardon.get_company_weekly(ws);
    update boardon.company_weekly set summary_status = 'pending' where week_start = ws;
  else
    raise exception 'BAD_SCOPE' using errcode = '22023';
  end if;
  insert into boardon.ai_job(scope, org_unit_id, week_start, requested_by, input)
  values (p_scope, p_org, ws, me, inp::jsonb) returning id into jid;
  return json_build_object('job_id', jid);
end $$;

-- 도우미 함수는 바깥에서 부르지 못하게(다른 함수 안에서만 씀)
revoke execute on function boardon._web_account(), boardon._require_web() from public, anon, authenticated;
grant execute on function boardon._web_account(), boardon._require_web() to service_role;

commit;
