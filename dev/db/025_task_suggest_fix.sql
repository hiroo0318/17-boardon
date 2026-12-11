-- 보드온 추가 025 — 과제 AI 추천 보완(2026-12-11 Codex 코드 리뷰 1·2·4·9번, 노완순 확인)
--  1) 추천 저장은 과제 연결만 바꾼다(set_card_task). 그사이 다른 화면에서 과제를 붙였으면 덮지 않고 CARD_LINKED.
--     카드 제목·내용은 건드리지 않는다.
--  2) 10분 지난 요청·결과는 넘기지 않고 지운다 — 연결 프로그램이 다녀갈 때(2초마다)와 브라우저가 받아 갈 때마다 정리.
--  4) 추천 결과는 6만 자까지 받는다. 넘으면 잘라 넣지 않고 실패 안내로 바꾼다(AI 창 답은 지금처럼 2만 자).
--  9) 연결 프로그램이 Claude Code를 쓸 수 없다고 알린 상태면 추천 요청을 받지 않는다(PC_NO_CLI).
-- 024 다음에 실행. 스키마 boardon 안만 바꾼다. 여러 번 실행해도 결과가 같다.
begin;

-- 2) 받아 가기 전에 만료분 정리
create or replace function boardon.chat_poll(p_conv uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json;
begin
  perform boardon._chat_gc();
  with d as (delete from boardon.chat_relay where account_id = me and conv = p_conv and direction = 'to_web' returning id, kind, body)
  select coalesce(json_agg(json_build_object('kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json; can_suggest boolean := coalesce(p_caps, '') like '%suggest%';
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  perform boardon._chat_gc();
  insert into boardon.pc_link(account_id, pc_name, cli, cli_ok, caps, last_seen_at)
  values (me, left(p_pc_name, 60), p_cli, p_cli_ok, left(p_caps, 200), now())
  on conflict (account_id) do update set pc_name = excluded.pc_name, cli = excluded.cli, cli_ok = excluded.cli_ok,
                                         caps = excluded.caps, last_seen_at = now();
  with d as (delete from boardon.chat_relay
              where account_id = me and direction = 'to_pc' and (kind = 'text' or can_suggest)
              returning id, conv, kind, body)
  select coalesce(json_agg(json_build_object('conv', conv, 'kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

-- 4) 추천 결과는 6만 자까지, 넘으면 실패 안내
create or replace function boardon.pc_reply(p_conv uuid, p_kind text, p_text text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); k text := p_kind; t text := coalesce(p_text, '');
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  if k = 'suggest' and length(t) > 60000 then
    k := 'error'; t := 'AI 결과가 너무 길어 받지 못했어요. 몇 건은 직접 과제를 골라 저장한 뒤 다시 눌러 주세요.';
  end if;
  insert into boardon.chat_relay(account_id, conv, direction, kind, body)
  values (me, p_conv, 'to_web', k, left(t, case when k = 'suggest' then 60000 else 20000 end));
end $$;

-- 9) Claude Code를 못 쓰는 PC면 요청 거절 — 024의 suggest_tasks에 검사 한 줄 추가
create or replace function boardon.suggest_tasks(p_conv uuid, p_cards uuid[]) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require_web(); cards json; tasks json; n int; prompt text;
begin
  if not coalesce((select last_seen_at > now() - interval '20 seconds' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OFFLINE' using errcode = 'P0001'; end if;
  if not coalesce((select caps like '%suggest%' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OLD' using errcode = 'P0001'; end if;
  if coalesce((select cli_ok = false from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_NO_CLI' using errcode = 'P0001'; end if;
  select count(*), coalesce(json_agg(json_build_object('card_id', c.id, 'title', c.title, 'body', left(coalesce(c.body, ''), 600))
                                     order by c.id), '[]')
    into n, cards
    from (select * from boardon.card
           where id = any(coalesce(p_cards, '{}')) and owner_id = me and task_id is null and deleted_at is null
           limit 40) c;
  if n = 0 then raise exception 'NO_CARDS' using errcode = '22023'; end if;
  select coalesce(json_agg(json_build_object('task_id', k.id, 'name', k.name,
           'action_plans', (select coalesce(json_agg(i.text order by i.sort_order), '[]') from boardon.kpi_action_item i where i.task_id = k.id))
           order by k.seq), '[]')
    into tasks
    from boardon.kpi_task k
   where k.year = extract(year from boardon._today())::int and boardon._is_my_task(me, k.id);
  if json_array_length(tasks) = 0 then raise exception 'NO_TASKS' using errcode = '22023'; end if;
  prompt := concat_ws(E'\n',
    '아래 JSON은 보드온 사용자의 업무 카드(cards)와 그 사람의 과제 목록(tasks)이다.',
    '- 카드마다 내용이 가장 잘 맞는 과제를 tasks에서 하나 고른다. 과제 이름과 Action plan을 보고 판단한다.',
    '- 분명히 맞는 과제가 없으면 억지로 고르지 말고 task_id를 null로 둔다. 애매하면 null이 낫다.',
    '- tasks에 없는 id를 만들지 않는다. 도구를 쓰지 않고 이 입력만으로 판단한다.',
    '- reason은 고른 까닭(또는 맞는 과제가 없는 까닭)을 한국어 한 문장으로 짧게.',
    '- 답은 다른 말 없이 JSON 하나만: [{"card_id": "<cards의 card_id>", "task_id": "<tasks의 task_id 또는 null>", "reason": "..."}]',
    '',
    json_build_object('cards', cards, 'tasks', tasks)::text);
  perform boardon._chat_gc();
  insert into boardon.chat_relay(account_id, conv, direction, kind, body) values (me, p_conv, 'to_pc', 'suggest', prompt);
  return json_build_object('sent', true, 'cards', n);
end $$;

-- 1) 추천 저장: 본인의 미연결 카드에 과제만 붙인다. 이미 과제가 붙어 있으면 CARD_LINKED
create or replace function boardon.set_card_task(p_id uuid, p_task uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require_web(); c boardon.card;
begin
  if p_task is null then raise exception 'TASK_REQUIRED' using errcode = '22023'; end if;
  if not boardon._is_my_task(me, p_task) then raise exception 'TASK_NOT_MINE' using errcode = '42501'; end if;
  select * into c from boardon.card where id = p_id and owner_id = me and deleted_at is null for update;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if c.task_id is not null then
    if c.task_id = p_task then return boardon._card_json(c); end if;
    raise exception 'CARD_LINKED' using errcode = 'P0001';
  end if;
  update boardon.card set task_id = p_task, action_item_id = null, updated_at = now() where id = p_id returning * into c;
  return boardon._card_json(c);
end $$;

grant execute on function boardon.chat_poll(uuid), boardon.pc_pull(text, text, boolean, text),
  boardon.pc_reply(uuid, text, text), boardon.suggest_tasks(uuid, uuid[]), boardon.set_card_task(uuid, uuid)
  to anon, authenticated;

commit;
