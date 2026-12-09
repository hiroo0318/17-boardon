-- 보드온 PoC — 카드(02)·KPI(08·13·14·15) 함수
-- 규칙: 카드는 본인만 읽고 쓴다(직책자·MCP 포함). 과제는 본인 KPI 과제에만 연결.

-- 본인 KPI 과제인가 — 담당자는 개인 과제, 직책자는 맡은 조직 과제
create or replace function boardon._is_my_task(acc uuid, t uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from boardon.kpi_task k join boardon.account a on a.id = acc
     where k.id = t and (
       (a.role = 'member' and k.level = 'personal' and k.account_id = acc) or
       (a.role in ('team_lead','division_head','ceo') and k.org_unit_id = a.org_unit_id)))
$$;

-- 과제 경로: 개인 → 팀 → 본부 → 전사
create or replace function boardon._task_path(t uuid)
returns table(personal_id uuid, team_id uuid, division_id uuid, company_id uuid)
language sql stable set search_path = '' as $$
  with recursive up as (
    select id, level, parent_id from boardon.kpi_task where id = t
    union all
    select k.id, k.level, k.parent_id from boardon.kpi_task k join up on k.id = up.parent_id
  )
  select max(id::text) filter (where level = 'personal')::uuid,
         max(id::text) filter (where level = 'team')::uuid,
         max(id::text) filter (where level = 'division')::uuid,
         max(id::text) filter (where level = 'company')::uuid
    from up
$$;

create or replace function boardon._card_json(c boardon.card) returns json
language sql stable set search_path = '' as $$
  select json_build_object(
    'id', c.id, 'kind', c.kind, 'work_group', c.work_group, 'title', c.title, 'body', c.body,
    'status', c.status, 'target_date', c.target_date, 'done_date', c.done_date,
    'weekly_include', c.weekly_include, 'task_id', c.task_id, 'action_item_id', c.action_item_id,
    'project_id', c.project_id, 'field_values', c.field_values, 'key_value', c.key_value,
    'creation_method', c.creation_method, 'carry_count', c.carry_count,
    'source', case when c.source_type is null then null else
       json_build_object('type', c.source_type, 'url', c.source_url, 'summary', c.source_summary) end,
    'moved_at', c.moved_at, 'created_at', c.created_at,
    'links', (select coalesce(json_agg(json_build_object('id', l.id, 'url', l.url, 'jira_key', l.jira_key,
                'jira_title', l.jira_title, 'jira_status', l.jira_status, 'jira_received_at', l.jira_received_at)), '[]')
                from boardon.card_link l where l.card_id = c.id),
    'carry_log', (select coalesce(json_agg(json_build_object('old', g.old_date, 'new', g.new_date,
                'reason', g.reason, 'is_carry', g.is_carry, 'at', g.created_at) order by g.created_at), '[]')
                from boardon.card_carry_log g where g.card_id = c.id))
$$;

-- 주별 카드 목록(계획: 목표일, 한 일: 완료일 기준)
create or replace function boardon.list_cards(p_week_start date) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(boardon._card_json(c) order by c.kind desc, coalesce(c.target_date, c.done_date)), '[]')
    from boardon.card c
   where c.owner_id = boardon._require() and c.deleted_at is null
     and ((c.kind = 'plan' and c.target_date between p_week_start and p_week_start + 6)
       or (c.kind = 'done' and c.done_date  between p_week_start and p_week_start + 6))
$$;

-- 검색(02 ㉑) — 전체 기간
create or replace function boardon.search_cards(p_keyword text, p_key text, p_from date, p_to date) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(boardon._card_json(c) order by coalesce(c.done_date, c.target_date) desc), '[]')
    from boardon.card c
   where c.owner_id = boardon._require() and c.deleted_at is null
     and (p_keyword is null or c.title ilike '%'||p_keyword||'%' or c.body ilike '%'||p_keyword||'%')
     and (p_key is null or c.key_value = p_key)
     and (p_from is null or coalesce(c.done_date, c.target_date) >= p_from)
     and (p_to   is null or coalesce(c.done_date, c.target_date) <= p_to)
$$;

-- 카드 저장(새로 만들기·고치기). p 는 json: kind, work_group, title, body, status, target_date, done_date,
-- weekly_include, task_id, action_item_id, project_id, field_values, key_value, creation_method, source{type,url,summary}
create or replace function boardon.save_card(p_id uuid, p json) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); c boardon.card; old boardon.card; v_task uuid;
begin
  if coalesce(btrim(p->>'title'), '') = '' then raise exception 'TITLE_REQUIRED' using errcode = '22023'; end if;
  v_task := nullif(p->>'task_id', '')::uuid;
  if v_task is not null and not boardon._is_my_task(me, v_task) then
    raise exception 'TASK_NOT_MINE' using errcode = '42501';
  end if;

  if p_id is null then
    insert into boardon.card(owner_id, kind, work_group, title, body, status, target_date, done_date,
      weekly_include, task_id, action_item_id, project_id, field_values, key_value, creation_method,
      source_type, source_url, source_summary)
    values (me, p->>'kind', p->>'work_group', btrim(p->>'title'), p->>'body',
      case when p->>'kind' = 'plan' then coalesce(p->>'status', '예정') end,
      coalesce((p->>'target_date')::date, case when p->>'kind' = 'plan' then boardon._today() end),
      coalesce((p->>'done_date')::date,   case when p->>'kind' = 'done' then boardon._today() end),
      coalesce((p->>'weekly_include')::boolean, true), v_task,
      nullif(p->>'action_item_id', '')::uuid, nullif(p->>'project_id', '')::uuid,
      coalesce(p->'field_values', '{}'::json)::jsonb, p->>'key_value',
      coalesce(p->>'creation_method', 'direct'),
      p->'source'->>'type', p->'source'->>'url', p->'source'->>'summary')
    returning * into c;
    return boardon._card_json(c);
  end if;

  select * into old from boardon.card where id = p_id and owner_id = me and deleted_at is null for update;
  if old.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;

  -- 계획 → 한 일은 move_card 와 같은 처리(모바일 구분 전환, 02 ⑬)
  if old.kind = 'plan' and p->>'kind' = 'done' then
    perform boardon.move_card(p_id, 'done', '계획에서 이동');
    select * into old from boardon.card where id = p_id;
  end if;

  -- 목표일을 직접 바꾸면 기존 목표일 기록(02 ⑮ — 이월 횟수는 늘리지 않음: 미확인, DESIGN §5)
  if old.kind = 'plan' and (p->>'target_date')::date is distinct from old.target_date and p::jsonb ? 'target_date' then
    insert into boardon.card_carry_log(card_id, old_date, new_date, reason, is_carry)
    values (p_id, old.target_date, (p->>'target_date')::date, p->>'date_reason', false);
  end if;

  update boardon.card set
    work_group     = coalesce(p->>'work_group', work_group),
    -- 업무군을 바꾸면 이전 업무군 항목 값은 버린다(02 ㉓)
    field_values   = case when p->>'work_group' is distinct from work_group and p::jsonb ? 'work_group'
                          then coalesce(p->'field_values', '{}'::json)::jsonb
                          else coalesce(p->'field_values', field_values::json)::jsonb end,
    title          = btrim(p->>'title'),
    body           = case when p::jsonb ? 'body' then p->>'body' else body end,
    status         = case when kind = 'plan' then coalesce(p->>'status', status) end,
    target_date    = case when p::jsonb ? 'target_date' then (p->>'target_date')::date else target_date end,
    done_date      = case when kind = 'done' and p::jsonb ? 'done_date' then (p->>'done_date')::date else done_date end,
    weekly_include = coalesce((p->>'weekly_include')::boolean, weekly_include),
    task_id        = case when p::jsonb ? 'task_id' then v_task else task_id end,
    action_item_id = case when p::jsonb ? 'action_item_id' then nullif(p->>'action_item_id', '')::uuid else action_item_id end,
    project_id     = case when p::jsonb ? 'project_id' then nullif(p->>'project_id', '')::uuid else project_id end,
    key_value      = case when p::jsonb ? 'key_value' then p->>'key_value' else key_value end,
    updated_at     = now()
  where id = p_id
  returning * into c;
  return boardon._card_json(c);
end $$;

-- 계획 ↔ 한 일 이동. 계획→한 일: 완료일 오늘, 상태 제거, 시각 기록, 주간 반영 유지
create or replace function boardon.move_card(p_id uuid, p_to text, p_source text default '계획에서 이동') returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); c boardon.card;
begin
  select * into c from boardon.card where id = p_id and owner_id = me and deleted_at is null for update;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if c.kind = p_to then return boardon._card_json(c); end if;
  if p_to = 'done' then
    update boardon.card set kind = 'done', status = null, done_date = boardon._today(),
           moved_at = now(), updated_at = now() where id = p_id returning * into c;
  else  -- 되돌리기(한 일 → 계획)
    update boardon.card set kind = 'plan', status = '예정', done_date = null,
           target_date = coalesce(target_date, boardon._today()), updated_at = now()
     where id = p_id returning * into c;
    p_source := '되돌림';
  end if;
  insert into boardon.card_move_log(card_id, from_kind, to_kind, source)
  values (p_id, case p_to when 'done' then 'plan' else 'done' end, p_to, p_source);
  return boardon._card_json(c);
end $$;

create or replace function boardon.delete_card(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  update boardon.card set deleted_at = now(), updated_at = now()
   where id = p_id and owner_id = boardon._require() and deleted_at is null;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
end $$;

-- 이월(02 ㉚): 고른 카드의 목표일을 오늘로, 기존 목표일·사유·횟수 기록
create or replace function boardon.carry_over(p_ids uuid[], p_reason text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); n int;
begin
  if coalesce(array_length(p_ids, 1), 0) = 0 then raise exception 'NOTHING_SELECTED' using errcode = '22023'; end if;
  insert into boardon.card_carry_log(card_id, old_date, new_date, reason)
  select id, target_date, boardon._today(), nullif(p_reason, '')
    from boardon.card where id = any(p_ids) and owner_id = me and kind = 'plan' and deleted_at is null
     and target_date < boardon._week_start(boardon._today());
  update boardon.card set target_date = boardon._today(), carry_count = carry_count + 1, updated_at = now()
   where id = any(p_ids) and owner_id = me and kind = 'plan' and deleted_at is null
     and target_date < boardon._week_start(boardon._today());
  get diagnostics n = row_count;
  return n;
end $$;

-- 이월 안내(02 ㉗): 지난 주까지의 미완료 계획
create or replace function boardon.carry_candidates() returns json
language sql stable security definer set search_path = '' as $$
  select case when exists (select 1 from boardon.carry_dismiss d where d.account_id = boardon._require()
                            and d.week_start = boardon._week_start(boardon._today())) then '[]'::json
  else (select coalesce(json_agg(boardon._card_json(c) order by c.target_date), '[]')
          from boardon.card c
         where c.owner_id = boardon._require() and c.kind = 'plan' and c.deleted_at is null
           and c.target_date < boardon._week_start(boardon._today())) end
$$;

create or replace function boardon.dismiss_carry() returns void
language sql volatile security definer set search_path = '' as $$
  insert into boardon.carry_dismiss values (boardon._require(), boardon._week_start(boardon._today()))
  on conflict do nothing
$$;

create or replace function boardon.add_card_link(p_card uuid, p_url text, p_jira_key text) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare l boardon.card_link;
begin
  if not exists (select 1 from boardon.card where id = p_card and owner_id = boardon._require()) then
    raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  insert into boardon.card_link(card_id, url, jira_key) values (p_card, nullif(p_url, ''), nullif(p_jira_key, ''))
  returning * into l;
  return row_to_json(l);
end $$;

create or replace function boardon.remove_card_link(p_link uuid) returns void
language sql volatile security definer set search_path = '' as $$
  delete from boardon.card_link l using boardon.card c
   where l.id = p_link and c.id = l.card_id and c.owner_id = boardon._require()
$$;

create or replace function boardon.set_view_mode(p_mode text) returns void
language sql volatile security definer set search_path = '' as $$
  update boardon.account set view_mode = p_mode where id = boardon._require()
$$;

create or replace function boardon.my_projects() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object('id', id, 'name', name) order by name), '[]')
    from boardon.user_project where account_id = boardon._require()
$$;

create or replace function boardon.add_project(p_name text) returns json
language sql volatile security definer set search_path = '' as $$
  insert into boardon.user_project(account_id, name) values (boardon._require(), btrim(p_name))
  on conflict (account_id, name) do update set name = excluded.name
  returning json_build_object('id', id, 'name', name)
$$;

-- 내 업무 구조(개인 우선, 없으면 팀 기본, 09 ④)
create or replace function boardon.my_structure() returns json
language sql stable security definer set search_path = '' as $$
  with p as (
    select sp.* from boardon.structure_profile sp
     where sp.account_id = boardon._require()
        or sp.team_id = boardon._team_of(boardon._require())
     order by (sp.account_id is not null) desc limit 1)
  select json_build_object('profile_id', p.id, 'personal', p.account_id is not null,
           'default_work_group', coalesce(p.default_work_group, 'plan_dev'),
           'fields', (select coalesce(json_agg(json_build_object('id', f.id, 'work_group', f.work_group,
                       'name', f.name, 'input_type', f.input_type, 'options', f.options, 'is_key', f.is_key)
                       order by f.work_group, f.sort_order), '[]')
                      from boardon.structure_field f where f.profile_id = p.id and f.deleted_at is null))
    from (select 1) one left join p on true
$$;

-- ───────── KPI ─────────
-- KPI 열람(08 ②): 담당자 — 본인 개인 + 소속 팀·본부·전사 / 직책자 — 본인 조직 + 상위 + 관리 하위 / 관리자 전체
create or replace function boardon._can_view_task(acc uuid, t boardon.kpi_task) returns boolean
language sql stable set search_path = '' as $$
  select case
    when boardon._role(acc) in ('admin','ceo') then true
    when t.level = 'company' then true
    when t.level = 'division' then boardon._division_of(acc) = t.org_unit_id
    when t.level = 'team' then boardon._team_of(acc) = t.org_unit_id
         or (boardon._role(acc) = 'division_head' and boardon._division_of_org(t.org_unit_id) = boardon._division_of(acc))
    when t.level = 'personal' then t.account_id = acc
         or (boardon._role(acc) = 'team_lead' and boardon._team_of(t.account_id) = boardon._team_of(acc))
         or (boardon._role(acc) = 'division_head' and boardon._division_of(t.account_id) = boardon._division_of(acc))
    else false end
$$;

-- 과제 내용 수정 권한: 개인=본인, 팀=그 팀 팀장, 본부=그 본부장, 전사=대표, 관리자 전체(13 은 '본인만' — DESIGN §5)
create or replace function boardon._can_edit_task(acc uuid, lvl text, acc_owner uuid, org uuid) returns boolean
language sql stable set search_path = '' as $$
  select boardon._role(acc) = 'admin' or case lvl
    when 'personal' then acc_owner = acc
    when 'team'     then boardon._role(acc) = 'team_lead'     and boardon._team_of(acc) = org
    when 'division' then boardon._role(acc) = 'division_head' and boardon._division_of(acc) = org
    when 'company'  then boardon._role(acc) = 'ceo'
    else false end
$$;

create or replace function boardon._task_json(k boardon.kpi_task) returns json
language sql stable set search_path = '' as $$
  select json_build_object('id', k.id, 'level', k.level, 'account_id', k.account_id, 'org_unit_id', k.org_unit_id,
    'year', k.year, 'seq', k.seq, 'task_type', k.task_type, 'name', k.name, 'weight', k.weight,
    'sub_weights', k.sub_weights, 'target', k.target, 'amount_target', k.amount_target, 'basis', k.basis,
    'parent_id', k.parent_id, 'ai_updated_at', k.ai_updated_at,
    'action_items', (select coalesce(json_agg(json_build_object('id', i.id, 'text', i.text) order by i.sort_order), '[]')
                       from boardon.kpi_action_item i where i.task_id = k.id),
    -- 연결 기록 수: 아래 레벨 과제에 연결된 기록을 매핑을 따라 합산(08 ⑤ — 013 이후 추가)
    'linked_cards', (with recursive d(id) as (select k.id union all
                       select t.id from boardon.kpi_task t join d on t.parent_id = d.id)
                     select count(*) from boardon.card c where c.task_id in (select id from d) and c.deleted_at is null),
    'own_cards', (select count(*) from boardon.card c where c.task_id = k.id and c.deleted_at is null))
$$;

-- 레벨·대상별 과제 목록. 볼 수 없는 하위 과제는 건수만(08 ⑱㉔)
create or replace function boardon.list_tasks(p_level text, p_owner uuid, p_year int) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(
           case when boardon._can_view_task(boardon._require(), k) then boardon._task_json(k)
                else json_build_object('id', k.id, 'level', k.level, 'hidden', true, 'parent_id', k.parent_id) end
           order by k.seq), '[]')
    from boardon.kpi_task k
   where k.level = p_level and k.year = p_year
     and (p_owner is null or k.account_id = p_owner or k.org_unit_id = p_owner)
$$;

-- 본인 KPI 과제(카드 과제 선택지·MCP list_my_tasks)
create or replace function boardon.my_tasks(p_year int default null) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(boardon._task_json(k) order by k.seq), '[]')
    from boardon.kpi_task k
   where k.year = coalesce(p_year, extract(year from boardon._today())::int)
     and boardon._is_my_task(boardon._require(), k.id)
$$;

create or replace function boardon.save_task(p_id uuid, p json) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); k boardon.kpi_task; lvl text; own uuid; org uuid; i json; n int := 0;
begin
  if coalesce(btrim(p->>'name'), '') = '' then raise exception 'NAME_REQUIRED' using errcode = '22023'; end if;
  if p_id is null then
    lvl := p->>'level'; own := nullif(p->>'account_id', '')::uuid; org := nullif(p->>'org_unit_id', '')::uuid;
  else
    select level, account_id, org_unit_id into lvl, own, org from boardon.kpi_task where id = p_id;
  end if;
  if not boardon._can_edit_task(me, lvl, own, org) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;

  if p_id is null then
    insert into boardon.kpi_task(level, account_id, org_unit_id, year, seq, task_type, name, weight,
      sub_weights, target, amount_target, basis, parent_id)
    values (lvl, own, org, (p->>'year')::int,
      coalesce((p->>'seq')::int, (select coalesce(max(seq), 0) + 1 from boardon.kpi_task
               where level = lvl and year = (p->>'year')::int
                 and coalesce(account_id, org_unit_id) = coalesce(own, org))),
      p->>'task_type', btrim(p->>'name'), (p->>'weight')::numeric, (p->'sub_weights')::jsonb,
      p->>'target', p->>'amount_target', p->>'basis', nullif(p->>'parent_id', '')::uuid)
    returning * into k;
  else
    update boardon.kpi_task set task_type = p->>'task_type', name = btrim(p->>'name'),
      weight = (p->>'weight')::numeric, sub_weights = (p->'sub_weights')::jsonb, target = p->>'target',
      amount_target = p->>'amount_target', basis = p->>'basis', updated_at = now(),
      ai_updated_at = case when boardon._channel() = 'mcp' then now() else ai_updated_at end
    where id = p_id returning * into k;
  end if;

  if p::jsonb ? 'action_items' then
    delete from boardon.kpi_action_item where task_id = k.id
      and id not in (select (x->>'id')::uuid from json_array_elements(p->'action_items') x where x->>'id' is not null);
    for i in select * from json_array_elements(p->'action_items') loop
      n := n + 1;
      if i->>'id' is null then
        insert into boardon.kpi_action_item(task_id, text, sort_order) values (k.id, i->>'text', n);
      else
        update boardon.kpi_action_item set text = i->>'text', sort_order = n where id = (i->>'id')::uuid and task_id = k.id;
      end if;
    end loop;
  end if;
  return boardon._task_json(k);
end $$;

-- 연결된 카드나 하위 과제가 있으면 삭제 불가(08 케이스)
create or replace function boardon.delete_task(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare k boardon.kpi_task;
begin
  select * into k from boardon.kpi_task where id = p_id;
  if not boardon._can_edit_task(boardon._require(), k.level, k.account_id, k.org_unit_id) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if exists (select 1 from boardon.card where task_id = p_id)
     or exists (select 1 from boardon.kpi_task where parent_id = p_id) then
    raise exception 'TASK_IN_USE' using errcode = '23503';
  end if;
  delete from boardon.kpi_task where id = p_id;
end $$;

-- 상위 매핑 지정·변경: 본인 + 바로 위 직책자(전략과제·재무실적), 설정근거 갱신, 작성자 알림
create or replace function boardon.set_task_mapping(p_task uuid, p_parent uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); k boardon.kpi_task; par boardon.kpi_task; ok boolean; owner_acc uuid;
begin
  select * into k from boardon.kpi_task where id = p_task for update;
  if p_parent is not null then
    select * into par from boardon.kpi_task where id = p_parent;
    if par.level <> (case k.level when 'personal' then 'team' when 'team' then 'division' when 'division' then 'company' end) then
      raise exception 'BAD_PARENT_LEVEL' using errcode = '22023'; end if;
  end if;
  ok := boardon._can_edit_task(me, k.level, k.account_id, k.org_unit_id)
     or (k.task_type in ('strategy','finance') and case k.level
          when 'personal' then boardon._role(me) = 'team_lead' and boardon._team_of(me) = boardon._team_of(k.account_id)
          when 'team'     then boardon._role(me) = 'division_head' and boardon._division_of(me) = boardon._division_of_org(k.org_unit_id)
          when 'division' then boardon._role(me) = 'ceo'
          else false end);
  if not ok then raise exception 'FORBIDDEN' using errcode = '42501'; end if;

  update boardon.kpi_task set parent_id = p_parent, updated_at = now(),
    basis = case when p_parent is null then basis else
              coalesce(par.name, '') || ' (' || extract(year from boardon._today())::int || '년 과제 ' || par.seq || ')' end,
    ai_updated_at = case when boardon._channel() = 'mcp' then now() else ai_updated_at end
  where id = p_task returning * into k;

  owner_acc := case when k.level = 'personal' then k.account_id
                    else (select id from boardon.account where org_unit_id = k.org_unit_id
                            and role in ('team_lead','division_head','ceo') and is_active limit 1) end;
  if owner_acc is not null and owner_acc <> me then
    insert into boardon.notification(account_id, type, message, task_id)
    values (owner_acc, 'mapping_changed', '과제 ''' || k.name || '''의 상위 과제가 바뀌었습니다.', k.id);
  end if;
  return boardon._task_json(k);
end $$;

create or replace function boardon.my_notifications() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(row_to_json(n) order by n.created_at desc), '[]')
    from boardon.notification n where n.account_id = boardon._require()
$$;
