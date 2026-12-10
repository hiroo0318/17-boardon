-- 보드온 PoC — 위클리 AI 요약 작업(시연 PC 연결 프로그램) · MCP 연결 키 · MCP 전용 함수

-- ───────── 위클리 AI 요약 요청(05 ⑨·06·07) ─────────
-- 시연 한정: 누가 요청하든 시연용 PC 한 대의 연결 프로그램이 받아 그 PC의 CLI 계정으로 만든다.
-- 다시 만들기는 직책자가 고친 요약을 덮어쓴다(2026-12-09).
create or replace function boardon.request_summary(p_scope text, p_org uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); inp json; jid uuid;
begin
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

-- 연결 프로그램 확인(헤더 x-boardon-connector)
create or replace function boardon._connector() returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v uuid;
begin
  update boardon.connector set last_seen_at = now()
   where token_hash = boardon._sha(boardon._hdr('x-boardon-connector')) and revoked_at is null
  returning id into v;
  if v is null then raise exception 'CONNECTOR_AUTH' using errcode = '28000'; end if;
  return v;
end $$;

-- 연결 프로그램이 다음 작업 하나를 가져감
create or replace function boardon.connector_claim_job() returns json
language plpgsql volatile security definer set search_path = '' as $$
declare j boardon.ai_job;
begin
  perform boardon._connector();
  update boardon.ai_job set state = 'running', claimed_at = now()
   where id = (select id from boardon.ai_job where state = 'queued' order by created_at limit 1 for update skip locked)
  returning * into j;
  if j.id is null then return null; end if;
  return row_to_json(j);
end $$;

-- 결과 돌려주기. 실패면 p_error. 성공이면 summary/summary_original 을 새 요약으로 덮어씀
create or replace function boardon.connector_finish_job(p_job uuid, p_output json, p_error text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare j boardon.ai_job; st text := case when p_error is null then 'done' else 'failed' end;
begin
  perform boardon._connector();
  update boardon.ai_job set state = st, output = p_output::jsonb, error = p_error, finished_at = now()
   where id = p_job and state = 'running' returning * into j;
  if j.id is null then return; end if;
  if j.scope = 'team' then
    update boardon.team_weekly set summary_status = st, summary_at = now(),
      summary = case when st = 'done' then p_output::jsonb else summary end,
      summary_original = case when st = 'done' then p_output::jsonb else summary_original end
     where team_id = j.org_unit_id and week_start = j.week_start and confirmed_at is null;
  elsif j.scope = 'division' then
    update boardon.division_weekly set summary_status = st, summary_at = now(),
      summary = case when st = 'done' then p_output::jsonb else summary end,
      summary_original = case when st = 'done' then p_output::jsonb else summary_original end
     where division_id = j.org_unit_id and week_start = j.week_start and confirmed_at is null;
  else
    update boardon.company_weekly set summary_status = st, summary_at = now(),
      summary = case when st = 'done' then p_output::jsonb else summary end
     where week_start = j.week_start;
  end if;
end $$;

-- 시연 PC가 꺼져 있으면 요청이 쌓이기만 한다 → 2분 넘게 아무도 안 가져간 작업은 실패로(시연 PC 꺼짐 케이스)
create or replace function boardon.expire_stale_jobs() returns int
language plpgsql volatile security definer set search_path = '' as $$
declare j record; n int := 0;
begin
  for j in update boardon.ai_job set state = 'failed', error = 'connector_offline', finished_at = now()
            where state = 'queued' and created_at < now() - interval '2 minutes' returning * loop
    n := n + 1;
    if j.scope = 'team' then
      update boardon.team_weekly set summary_status = 'failed' where team_id = j.org_unit_id and week_start = j.week_start;
    elsif j.scope = 'division' then
      update boardon.division_weekly set summary_status = 'failed' where division_id = j.org_unit_id and week_start = j.week_start;
    else
      update boardon.company_weekly set summary_status = 'failed' where week_start = j.week_start;
    end if;
  end loop;
  return n;
end $$;

-- ───────── MCP 연결 키(11) ─────────
create or replace function boardon.issue_mcp_key() returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); k text;
begin
  if boardon._channel() <> 'web' then raise exception 'WEB_ONLY' using errcode = '42501'; end if;
  update boardon.mcp_key set revoked_at = now() where account_id = me and revoked_at is null;  -- 재발급: 이전 키 즉시 무효
  k := 'swb_' || boardon._token();
  insert into boardon.mcp_key(account_id, key_hash, last4) values (me, boardon._sha(k), right(k, 4));
  return json_build_object('key', k, 'last4', right(k, 4));   -- 전체 키는 이 응답에서 한 번만
end $$;

create or replace function boardon.revoke_mcp_key() returns void
language sql volatile security definer set search_path = '' as $$
  update boardon.mcp_key set revoked_at = now() where account_id = boardon._require() and revoked_at is null
$$;

create or replace function boardon.my_mcp_status() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'key', (select json_build_object('last4', last4, 'issued_at', issued_at) from boardon.mcp_key
             where account_id = boardon._require() and revoked_at is null),
    'uploads', (select coalesce(json_agg(json_build_object('at', created_at, 'tool', tool, 'counts', counts,
                  'sources', sources) order by created_at desc), '[]')
                  from boardon.mcp_upload_log where account_id = boardon._require()
                   and created_at > now() - interval '30 days'))
$$;

create or replace function boardon._log_upload(p_tool text, p_counts json, p_sources json) returns void
language sql volatile set search_path = '' as $$
  insert into boardon.mcp_upload_log(account_id, tool, counts, sources)
  values (boardon.me(), p_tool, p_counts::jsonb, p_sources::jsonb)
$$;

-- ───────── MCP 도구 add_card(11 ④) ─────────
-- 중복(같은 출처 원문 + 같은 구분)이면 만들지 않고 기존 카드를 알려 준다.
-- Jira 완료가 연결된 계획 카드를 가리키면 그 카드를 한 일로 옮긴다(이동 기록 'AI에서 올림').
create or replace function boardon.mcp_add_card(p json) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); dup boardon.card; plan boardon.card; c json; jira text := p->>'jira_key';
begin
  if jira is not null and p->>'kind' = 'done' then
    select c2.* into plan from boardon.card c2 join boardon.card_link l on l.card_id = c2.id
     where c2.owner_id = me and c2.deleted_at is null and l.jira_key = jira
     order by (c2.kind = 'plan') desc limit 1;
    if plan.id is not null then
      if plan.kind = 'done' then
        return json_build_object('result', 'duplicate', 'card', boardon._card_json(plan));
      end if;
      c := boardon.move_card(plan.id, 'done', 'AI에서 올림');
      perform boardon._log_upload('add_card', json_build_object('done', 1), json_build_object('jira', 1));
      return json_build_object('result', 'moved_plan', 'card', c);
    end if;
  end if;

  if p->'source'->>'url' is not null then
    select * into dup from boardon.card
     where owner_id = me and deleted_at is null and source_url = p->'source'->>'url' and kind = p->>'kind' limit 1;
    if dup.id is not null then
      return json_build_object('result', 'duplicate', 'card', boardon._card_json(dup));
    end if;
  end if;

  c := boardon.save_card(null, (p::jsonb || jsonb_build_object('creation_method', 'mcp',
         'work_group', coalesce(p->>'work_group',
            (boardon.my_structure())->>'default_work_group')))::json);
  if jira is not null then
    insert into boardon.card_link(card_id, jira_key, jira_title, jira_status, jira_received_at)
    values ((c->>'id')::uuid, jira, p->>'jira_title', p->>'jira_status', case when p::jsonb ? 'jira_status' then now() end);
  end if;
  perform boardon._log_upload('add_card', json_build_object(p->>'kind', 1),
                              json_build_object(coalesce(p->'source'->>'type', 'none'), 1));
  return json_build_object('result', 'created', 'card', c);
end $$;

create or replace function boardon.mcp_update_card(p_id uuid, p json) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare c json;
begin
  c := boardon.save_card(p_id, (coalesce((select boardon._card_json(x)::jsonb from boardon.card x
          where x.id = p_id and x.owner_id = boardon._require()), '{}'::jsonb) || p::jsonb)::json);
  perform boardon._log_upload('update_card', json_build_object('updated', 1), null);
  return c;
end $$;

-- Jira 제목·상태 올리기 — 기획서 도구 목록에 없음(DESIGN §5). 본인 카드의 링크만
create or replace function boardon.mcp_update_jira(p_jira_key text, p_title text, p_status text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  update boardon.card_link l set jira_title = p_title, jira_status = p_status, jira_received_at = now()
    from boardon.card c where c.id = l.card_id and c.owner_id = boardon._require() and l.jira_key = p_jira_key;
  get diagnostics n = row_count;
  return n;
end $$;

-- 내 위클리 요약 올리기(save_weekly_summary, 검토안). 다시 올리면 이전 것은 이력
create or replace function boardon.mcp_save_weekly_summary(p_week date, p_text text) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  update boardon.my_weekly_summary set is_current = false where account_id = me and week_start = ws and is_current;
  insert into boardon.my_weekly_summary(account_id, week_start, summary) values (me, ws, p_text);
  perform boardon._log_upload('save_weekly_summary', json_build_object('summary', 1), null);
  return json_build_object('week_start', ws, 'saved', true);
end $$;

-- ───────── 사이트 안 AI 창 전달(018, 2026-12-10) ─────────
create or replace function boardon._chat_gc() returns void
language sql volatile set search_path = '' as $$
  delete from boardon.chat_relay where created_at < now() - interval '10 minutes'
$$;

-- 사이트: 내 PC 연결 상태(연결 프로그램이 20초 안에 다녀갔으면 연결됨)
create or replace function boardon.chat_status() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('online', coalesce(p.last_seen_at > now() - interval '20 seconds', false),
           'pc_name', p.pc_name, 'cli', p.cli, 'cli_ok', p.cli_ok, 'last_seen_at', p.last_seen_at)
    from (select 1) one left join boardon.pc_link p on p.account_id = boardon._require()
$$;

-- 사이트: 말 보내기
create or replace function boardon.chat_send(p_conv uuid, p_text text) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require();
begin
  if p_text is null or btrim(p_text) = '' then raise exception 'TEXT_REQUIRED' using errcode = '22023'; end if;
  if length(p_text) > 8000 then raise exception 'TEXT_TOO_LONG' using errcode = '22023'; end if;
  if not coalesce((select last_seen_at > now() - interval '20 seconds' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OFFLINE' using errcode = 'P0001';
  end if;
  perform boardon._chat_gc();
  insert into boardon.chat_relay(account_id, conv, direction, body) values (me, p_conv, 'to_pc', p_text);
  return json_build_object('sent', true);
end $$;

-- 사이트: 이 창의 답 받아 가기 — 받은 것은 바로 지운다
create or replace function boardon.chat_poll(p_conv uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json;
begin
  with d as (delete from boardon.chat_relay where account_id = me and conv = p_conv and direction = 'to_web' returning id, kind, body)
  select coalesce(json_agg(json_build_object('kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

-- 연결 프로그램: 살아 있음 알리기 + 보낸 말 가져가기 — 가져간 것은 바로 지운다
create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json;
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  insert into boardon.pc_link(account_id, pc_name, cli, cli_ok, last_seen_at) values (me, left(p_pc_name, 60), p_cli, p_cli_ok, now())
  on conflict (account_id) do update set pc_name = excluded.pc_name, cli = excluded.cli, cli_ok = excluded.cli_ok, last_seen_at = now();
  with d as (delete from boardon.chat_relay where account_id = me and direction = 'to_pc' returning id, conv, body)
  select coalesce(json_agg(json_build_object('conv', conv, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

-- 연결 프로그램: 답 보내기(kind: text 답 · working 진행 표시 · error 실패 안내)
create or replace function boardon.pc_reply(p_conv uuid, p_kind text, p_text text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require();
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  insert into boardon.chat_relay(account_id, conv, direction, kind, body) values (me, p_conv, 'to_web', p_kind, left(coalesce(p_text, ''), 20000));
end $$;

-- 연결 프로그램: 끌 때 연결 끊김 알리기
create or replace function boardon.pc_bye() returns void
language sql volatile security definer set search_path = '' as $$
  update boardon.pc_link set last_seen_at = now() - interval '1 hour' where account_id = boardon._require()
$$;

