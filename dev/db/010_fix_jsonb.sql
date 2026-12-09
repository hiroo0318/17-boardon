-- 보드온 수정 010 — 카드·과제 고치기 오류 수정 (2026-12-09)
-- 원인: json 값에 jsonb 전용 연산자(?)를 써서 카드 고치기·과제 저장·AI 카드 올리기가 실패함
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안의 함수 3개만 바꿈(데이터 변경 없음)
begin;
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
commit;
