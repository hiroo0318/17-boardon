-- 보드온 추가 024 — 과제 AI 추천(2026-12-11 기획자 결정, 정책 세션 전달)
-- 내 업무 보드의 미연결 카드를 내 PC 연결 프로그램 → 본인 계정 Claude Code로 보내 과제를 고르게 한다.
--   AI 창과 같은 전달 테이블(chat_relay)을 쓴다. 요청은 연결 프로그램이 가져가는 순간, 결과는 브라우저가 받아 가는 순간 지운다.
--   추천 결과는 따로 저장하지 않는다. 사용자가 카드마다 저장을 눌러야 카드에 반영된다(save_card).
--   AI에게 넘기는 것은 본인 카드의 제목·업무 내역과 본인 과제 목록(과제 이름·Action plan)뿐이다. 요청 글은 이 DB 함수가 만든다.
-- 연결 프로그램은 이 기능을 아는지 pc_pull의 p_caps로 알린다(이전 버전 연결 프로그램에는 추천 요청을 보내지 않음).
-- 스키마 boardon 안만 바꾼다. 여러 번 실행해도 결과가 같다.
begin;

alter table boardon.chat_relay drop constraint if exists chat_relay_kind_check;
alter table boardon.chat_relay add constraint chat_relay_kind_check
  check (kind in ('text','working','error','suggest'));
alter table boardon.pc_link add column if not exists caps text;

-- 사이트: 내 PC 연결 상태 + 연결 프로그램이 할 수 있는 일(caps)
create or replace function boardon.chat_status() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('online', coalesce(p.last_seen_at > now() - interval '20 seconds', false),
           'pc_name', p.pc_name, 'cli', p.cli, 'cli_ok', p.cli_ok, 'last_seen_at', p.last_seen_at,
           'caps', coalesce(p.caps, ''))
    from (select 1) one left join boardon.pc_link p on p.account_id = boardon._require()
$$;

-- 연결 프로그램: 살아 있음 알리기 + 할 일 가져가기. p_caps에 'suggest'가 있어야 추천 요청도 가져간다
drop function if exists boardon.pc_pull(text, text, boolean);
create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json; can_suggest boolean := coalesce(p_caps, '') like '%suggest%';
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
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

-- 사이트: 미연결 카드의 과제 추천 요청 — 사이트 로그인으로만. 본인의 미연결 카드만, 최대 40건
create or replace function boardon.suggest_tasks(p_conv uuid, p_cards uuid[]) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require_web(); cards json; tasks json; n int; prompt text;
begin
  if not coalesce((select last_seen_at > now() - interval '20 seconds' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OFFLINE' using errcode = 'P0001'; end if;
  if not coalesce((select caps like '%suggest%' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OLD' using errcode = 'P0001'; end if;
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

grant execute on function boardon.pc_pull(text, text, boolean, text), boardon.suggest_tasks(uuid, uuid[]),
  boardon.chat_status() to anon, authenticated;

commit;
