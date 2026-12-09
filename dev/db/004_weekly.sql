-- 보드온 PoC — 위클리(04 내·05 팀·06 본부·07 전사) 함수
-- 확정 체인(2026-12-09 결정):
--   팀 확정: 팀장만, 정리 시점 뒤. 팀장 수정 반영본을 스냅숏으로 남김
--   팀 확정 취소: 소속 본부 위클리가 확정된 동안은 막힘
--   본부 확정: 본부장만, 본부 안 모든 팀 확정 뒤(미확정 팀 있으면 막음). 본부장 본인 기록은 팀 단계 없이 바로
--   본부 확정 취소: 본부장 가능 — 전사 정리에서 바로 빠지고, 팀 확정 취소가 다시 가능
--   전사 정리: 확정 단계 없음, 확정된 본부만 자동 집계

-- ───────── 팀 위클리 기록(확정 전에는 카드에서 바로 계산) ─────────
create or replace function boardon._team_live(p_team uuid, ws date)
returns table(card_id uuid, author_id uuid, author_name text, section text, title text, detail jsonb,
              personal_task_id uuid, team_task_id uuid, division_task_id uuid, company_task_id uuid,
              post_close_changed boolean)
language sql stable set search_path = '' as $$
  with members as (
    select a.id, a.name from boardon.account a
     where a.org_unit_id = p_team and a.role in ('member','team_lead')),
  prev as (select confirmed_at from boardon.team_weekly where team_id = p_team and week_start = ws - 7),
  picked as (
    select c.*, 'done'::text sec from boardon.card c join members m on m.id = c.owner_id
     where c.deleted_at is null and c.weekly_include and c.kind = 'done' and c.done_date between ws and ws + 6
    union all
    select c.*, 'next' from boardon.card c join members m on m.id = c.owner_id
     where c.deleted_at is null and c.weekly_include and c.kind = 'plan' and c.target_date between ws and ws + 13
    union all  -- 지난 주 추가분: 지난 주 확정 뒤 새로 만들거나 한 일로 옮긴 지난 주 한 일(확정본에 없던 것)
    select c.*, 'late' from boardon.card c join members m on m.id = c.owner_id, prev
     where prev.confirmed_at is not null and c.deleted_at is null and c.weekly_include and c.kind = 'done'
       and c.done_date between ws - 7 and ws - 1
       and greatest(c.created_at, coalesce(c.moved_at, c.created_at)) > prev.confirmed_at
       and not exists (select 1 from boardon.team_weekly_item i
                        where i.team_id = p_team and i.week_start = ws - 7 and i.card_id = c.id))
  select p.id, p.owner_id, m.name, p.sec, p.title,
    jsonb_build_object('body', p.body, 'key_value', p.key_value, 'target_date', p.target_date,
      'done_date', p.done_date, 'status', p.status, 'carry_count', p.carry_count,
      'carry_log', (select coalesce(jsonb_agg(jsonb_build_object('old', g.old_date, 'new', g.new_date, 'reason', g.reason)
                     order by g.created_at), '[]') from boardon.card_carry_log g where g.card_id = p.id and g.is_carry),
      'links', (select coalesce(jsonb_agg(jsonb_build_object('url', l.url, 'jira_key', l.jira_key,
                  'jira_title', l.jira_title, 'jira_status', l.jira_status)), '[]')
                  from boardon.card_link l where l.card_id = p.id),
      -- 기록 경위: 종류만(기록 시각·메일 원문 링크는 넣지 않음, 05 ⑯)
      'creation_method', p.creation_method, 'source_type', p.source_type),
    tp.personal_id, tp.team_id, tp.division_id, tp.company_id,
    boardon._is_closed(ws) and p.updated_at > boardon._close_at(ws)
  from picked p join members m on m.id = p.owner_id
  left join lateral boardon._task_path(p.task_id) tp on true
$$;

create or replace function boardon._ensure_team_weekly(p_team uuid, ws date) returns void
language sql volatile set search_path = '' as $$
  insert into boardon.team_weekly(team_id, week_start) values (p_team, ws) on conflict do nothing
$$;

create or replace function boardon._division_confirmed(p_div uuid, ws date) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select confirmed_at is not null from boardon.division_weekly
                    where division_id = p_div and week_start = ws), false)
$$;

-- 팀 위클리 조회. 담당자는 동료 항목 정리 내용까지만(상세·건수 없음)
create or replace function boardon.get_team_weekly(p_team uuid, p_week date) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require(); tw boardon.team_weekly; v_detail boolean; items json; ws date := boardon._week_start(p_week);
begin
  if not boardon._can_view_team(me, p_team) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  v_detail := boardon._can_view_team_detail(me, p_team);
  select * into tw from boardon.team_weekly where team_id = p_team and week_start = ws;

  if tw.confirmed_at is not null then
    select json_agg(json_build_object('id', i.id, 'card_id', i.card_id, 'author', a.name, 'section', i.section,
             'title', i.title, 'original_title', i.original_title, 'excluded', i.excluded,
             'team_task_id', i.team_task_id, 'post_close_changed', i.post_close_changed,
             'detail', case when v_detail then i.detail end))
      into items from boardon.team_weekly_item i join boardon.account a on a.id = i.author_id
     where i.team_id = p_team and i.week_start = ws and (v_detail or not i.excluded);
  else
    select json_agg(json_build_object('card_id', l.card_id, 'author', l.author_name, 'section', l.section,
             'title', coalesce(e.edited_text, l.title),
             'original_title', case when e.edited_text is not null then l.title end,
             'excluded', coalesce(e.excluded, false),
             'team_task_id', case when e.moved_task = 'etc' then null
                                  when e.moved_task is not null then e.moved_task::uuid else l.team_task_id end,
             'post_close_changed', l.post_close_changed,
             'detail', case when v_detail then l.detail end))
      into items from boardon._team_live(p_team, ws) l
      left join boardon.team_weekly_edit e on e.team_id = p_team and e.week_start = ws
           and e.card_id = l.card_id and e.section = case l.section when 'late' then 'done' else l.section end
     where v_detail or not coalesce(e.excluded, false);
  end if;

  return json_build_object(
    'team_id', p_team, 'week_start', ws,
    'state', case when tw.confirmed_at is not null then 'confirmed'
                  when boardon._is_closed(ws) then 'closed' else 'open' end,
    'close_at', boardon._close_at(ws),
    'confirmed_at', tw.confirmed_at,
    'confirmed_by', (select name from boardon.account where id = tw.confirmed_by),
    'division_confirmed', boardon._division_confirmed(boardon._division_of_org(p_team), ws),
    'summary', tw.summary, 'summary_original', case when v_detail then tw.summary_original end,
    'summary_status', coalesce(tw.summary_status, 'none'),
    'can_edit', boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team,
    'show_detail', v_detail,
    'items', coalesce(items, '[]'));
end $$;

-- 팀장 수정(확정 전): 문장 고치기·과제 옮기기·빼기
create or replace function boardon.edit_team_item(p_team uuid, p_week date, p_card uuid, p_section text,
  p_text text, p_moved_task text, p_excluded boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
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

-- 요약 문장 고치기(팀장, 확정 전)
create or replace function boardon.edit_team_summary(p_team uuid, p_week date, p_summary json) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  update boardon.team_weekly set summary = p_summary::jsonb
   where team_id = p_team and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

create or replace function boardon.confirm_team_weekly(p_team uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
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

-- ───────── 본부 위클리 ─────────
-- 재료: 확정된 팀 스냅숏(뺀 항목 제외) + 본부장 본인 카드(본부 과제에 바로)
create or replace function boardon._division_live(p_div uuid, ws date)
returns table(item_ref uuid, team_id uuid, team_name text, section text, title text,
              division_task_id uuid, company_task_id uuid)
language sql stable set search_path = '' as $$
  select i.id, i.team_id, o.name, i.section, i.title, i.division_task_id, i.company_task_id
    from boardon.team_weekly_item i
    join boardon.team_weekly tw on tw.team_id = i.team_id and tw.week_start = i.week_start and tw.confirmed_at is not null
    join boardon.org_unit o on o.id = i.team_id
   where o.parent_id = p_div and i.week_start = ws and not i.excluded
  union all
  select c.id, null, '본부장', case when c.kind = 'done' then 'done' else 'next' end, c.title,
         tp.division_id, tp.company_id
    from boardon.card c
    join boardon.account a on a.id = c.owner_id and a.role = 'division_head' and a.org_unit_id = p_div
    left join lateral boardon._task_path(c.task_id) tp on true
   where c.deleted_at is null and c.weekly_include
     and ((c.kind = 'done' and c.done_date between ws and ws + 6)
       or (c.kind = 'plan' and c.target_date between ws and ws + 13))
$$;

create or replace function boardon.get_division_weekly(p_div uuid, p_week date) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); dw boardon.division_weekly;
        items json; teams json; is_head boolean;
begin
  if not boardon._can_view_division(me, p_div) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  is_head := boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div;
  select * into dw from boardon.division_weekly where division_id = p_div and week_start = ws;

  select json_agg(json_build_object('team_id', o.id, 'name', o.name, 'confirmed_at', tw.confirmed_at) order by o.sort_order)
    into teams from boardon.org_unit o
    left join boardon.team_weekly tw on tw.team_id = o.id and tw.week_start = ws
   where o.parent_id = p_div and o.level = 'team';

  if dw.confirmed_at is not null then
    select json_agg(json_build_object('item_ref', i.item_ref, 'team_id', i.team_id, 'section', i.section,
             'title', i.title, 'original_title', i.original_title, 'excluded', i.excluded,
             'division_task_id', i.division_task_id))
      into items from boardon.division_weekly_item i
     where i.division_id = p_div and i.week_start = ws and (is_head or not i.excluded);
  else
    select json_agg(json_build_object('item_ref', l.item_ref, 'team_id', l.team_id, 'team_name', l.team_name,
             'section', l.section, 'title', coalesce(e.edited_text, l.title),
             'original_title', case when e.edited_text is not null then l.title end,
             'excluded', coalesce(e.excluded, false),
             'division_task_id', case when e.moved_task = 'etc' then null
                                      when e.moved_task is not null then e.moved_task::uuid else l.division_task_id end))
      into items from boardon._division_live(p_div, ws) l
      left join boardon.division_weekly_edit e on e.division_id = p_div and e.week_start = ws and e.item_ref = l.item_ref
     where is_head or not coalesce(e.excluded, false);
  end if;

  return json_build_object('division_id', p_div, 'week_start', ws,
    'state', case when dw.confirmed_at is not null then 'confirmed'
                  when exists (select 1 from json_array_elements(coalesce(teams, '[]')) t where t->>'confirmed_at' is null)
                  then 'teams_pending' else 'ready' end,
    'teams', coalesce(teams, '[]'), 'confirmed_at', dw.confirmed_at,
    'confirmed_by', (select name from boardon.account where id = dw.confirmed_by),
    'summary', dw.summary, 'summary_original', case when is_head then dw.summary_original end,
    'summary_status', coalesce(dw.summary_status, 'none'),
    'can_edit', is_head, 'my_team_id', boardon._team_of(me),
    'items', coalesce(items, '[]'));
end $$;

create or replace function boardon.edit_division_item(p_div uuid, p_week date, p_ref uuid,
  p_text text, p_moved_task text, p_excluded boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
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
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  update boardon.division_weekly set summary = p_summary::jsonb
   where division_id = p_div and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

create or replace function boardon.confirm_division_weekly(p_div uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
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

-- 본부장 확정 취소 — 전사 정리에서 바로 빠짐(스냅숏 삭제), 팀 확정 취소가 다시 가능
create or replace function boardon.unconfirm_division_weekly(p_div uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  delete from boardon.division_weekly_item where division_id = p_div and week_start = ws;
  update boardon.division_weekly set confirmed_at = null, confirmed_by = null where division_id = p_div and week_start = ws;
  return boardon.get_division_weekly(p_div, ws);
end $$;

-- ───────── 전사 정리 — 전 직원 조회, 확정된 본부만 ─────────
create or replace function boardon.get_company_weekly(p_week date) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); cw boardon.company_weekly;
begin
  select * into cw from boardon.company_weekly where week_start = ws;
  return json_build_object('week_start', ws,
    'divisions', (select coalesce(json_agg(json_build_object('division_id', o.id, 'name', o.name,
                    'confirmed_at', dw.confirmed_at,
                    'can_open', boardon._role(me) in ('ceo','admin') or boardon._division_of(me) = o.id)
                    order by o.sort_order), '[]')
                    from boardon.org_unit o
                    left join boardon.division_weekly dw on dw.division_id = o.id and dw.week_start = ws
                   where o.level = 'division'),
    'tasks', (select coalesce(json_agg(json_build_object('company_task_id', t.company_task_id, 'count', t.n)), '[]')
                from (select i.company_task_id, count(*) n from boardon.division_weekly_item i
                        join boardon.division_weekly dw on dw.division_id = i.division_id and dw.week_start = i.week_start
                       where i.week_start = ws and dw.confirmed_at is not null and not i.excluded and i.section = 'done'
                       group by i.company_task_id) t),
    'items', (select coalesce(json_agg(json_build_object('division_id', i.division_id, 'section', i.section,
                'title', i.title, 'team_name', coalesce(t.name, '본부장'),
                'division_task_id', i.division_task_id, 'company_task_id', i.company_task_id)), '[]')
                from boardon.division_weekly_item i
                join boardon.division_weekly dw on dw.division_id = i.division_id and dw.week_start = i.week_start
                left join boardon.org_unit t on t.id = i.team_id
               where i.week_start = ws and dw.confirmed_at is not null and not i.excluded),
    'close_at', boardon._close_at(ws), 'closed', boardon._is_closed(ws),
    -- 전사 요약 요청 주체: 기획서에 없음 — 임시로 대표·관리자(DESIGN §5)
    'can_request', boardon._role(me) in ('ceo','admin'),
    'summary', cw.summary, 'summary_status', coalesce(cw.summary_status, 'none'));
end $$;

-- ───────── 내 위클리(04) — 본인 것만 ─────────
create or replace function boardon.get_my_weekly(p_week date) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); t uuid := boardon._team_of(me);
begin
  return json_build_object('week_start', ws,
    'state', case when exists (select 1 from boardon.team_weekly where team_id = t and week_start = ws and confirmed_at is not null)
                  then 'confirmed' when boardon._is_closed(ws) then 'closed' else 'open' end,
    'close_at', boardon._close_at(ws),
    -- 팀원·팀장은 팀 위클리와 같은 계산(지난 주 추가분 포함), 본부장·대표는 본인 카드에서 바로
    'items', case when t is not null then
               (select coalesce(json_agg(json_build_object('card_id', l.card_id, 'section', l.section, 'title', l.title,
                   'task_id', (select c.task_id from boardon.card c where c.id = l.card_id),
                   'target_date', l.detail->>'target_date', 'carry_count', l.detail->'carry_count')), '[]')
                  from boardon._team_live(t, ws) l where l.author_id = me)
             else
               (select coalesce(json_agg(json_build_object('card_id', c.id,
                   'section', case c.kind when 'done' then 'done' else 'next' end, 'title', c.title,
                   'task_id', c.task_id, 'target_date', c.target_date, 'carry_count', c.carry_count)), '[]')
                  from boardon.card c
                 where c.owner_id = me and c.deleted_at is null and c.weekly_include
                   and ((c.kind = 'done' and c.done_date between ws and ws + 6)
                     or (c.kind = 'plan' and c.target_date between ws and ws + 13)))
             end,
    'summary', (select json_build_object('text', s.summary, 'uploaded_at', s.uploaded_at)
                  from boardon.my_weekly_summary s where s.account_id = me and s.week_start = ws and s.is_current));
end $$;
