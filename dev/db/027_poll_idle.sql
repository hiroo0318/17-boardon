-- 보드온 추가 027 — 연결 프로그램 0.2.3(평소 10초마다, 대화·추천 중엔 2초마다 확인)에 맞춘 '켜져 있음' 기록 간격(2026-12-12)
--  026은 10초가 지났을 때만 썼다. 0.2.3이 10초마다 오면 기록이 최대 20초까지 벌어져 사이트 '연결됨'(최근 20초)이 깜빡일 수 있어
--  5초로 줄인다 — 10초마다 오면 매번 쓰고(PC당 10초에 1번), 2초마다 오면 6초에 1번 쓴다.
-- 026 다음에 실행. 스키마 boardon 안만 바꾼다. 여러 번 실행해도 결과가 같다.
begin;

create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json; can_suggest boolean := coalesce(p_caps, '') like '%suggest%';
        v_name text := left(p_pc_name, 60); v_caps text := left(p_caps, 200);
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  perform boardon._chat_gc();
  -- 027: 바뀐 것이 있거나 5초가 지났을 때만 쓴다
  update boardon.pc_link set pc_name = v_name, cli = p_cli, cli_ok = p_cli_ok, caps = v_caps, last_seen_at = now()
   where account_id = me
     and (last_seen_at < now() - interval '5 seconds'
          or pc_name is distinct from v_name or cli is distinct from p_cli
          or cli_ok is distinct from p_cli_ok or caps is distinct from v_caps);
  if not found and not exists (select 1 from boardon.pc_link where account_id = me) then
    insert into boardon.pc_link(account_id, pc_name, cli, cli_ok, caps, last_seen_at)
    values (me, v_name, p_cli, p_cli_ok, v_caps, now())
    on conflict (account_id) do nothing;
  end if;
  with d as (delete from boardon.chat_relay
              where account_id = me and direction = 'to_pc' and (kind = 'text' or can_suggest)
              returning id, conv, kind, body)
  select coalesce(json_agg(json_build_object('conv', conv, 'kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

commit;
