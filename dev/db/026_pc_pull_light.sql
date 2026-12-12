-- 보드온 추가 026 — 연결 프로그램 확인 요청(pc_pull·connector_claim_job)의 DB 쓰기 줄이기(2026-12-12 노완순 결정)
-- 배경: 연결 프로그램은 켜져 있는 동안 2초마다 pc_pull(요약 토큰이 있으면 connector_claim_job도)을 부르고,
--       부를 때마다 '켜져 있음' 시각을 DB에 썼다. PC 두 대만 켜도 초당 1건이 넘는 쓰기가 생겨
--       무료 플랜(Nano) DB에 부담이 됐다(12/12 새벽 DB 멈춤 — 직접 원인인지는 확인 못 함).
-- 바꾸는 것:
--  1) pc_pull — '켜져 있음' 시각은 10초가 지났을 때만 쓴다. PC 이름·CLI·Claude Code 상태·버전(caps)이
--     바뀌면 바로 쓴다. 사이트의 '연결됨' 기준(최근 20초)은 그대로라 화면 동작은 같다.
--  2) _connector()(요약 토큰 확인) — 마지막 확인 시각은 1분이 지났을 때만 쓴다(이 값을 화면에서 쓰지 않음).
--  나머지(받을 요청 가져가기·10분 지난 대화 정리)는 그대로다 — 지울 것이 없으면 DB에 쓰지 않는다.
-- 연결 프로그램·사이트는 바꾸지 않는다(다시 설치 없음). 025 다음에 실행. 스키마 boardon 안만 바꾼다. 여러 번 실행해도 결과가 같다.
begin;

create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json; can_suggest boolean := coalesce(p_caps, '') like '%suggest%';
        v_name text := left(p_pc_name, 60); v_caps text := left(p_caps, 200);
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  perform boardon._chat_gc();
  -- 026: 바뀐 것이 있거나 10초가 지났을 때만 쓴다
  update boardon.pc_link set pc_name = v_name, cli = p_cli, cli_ok = p_cli_ok, caps = v_caps, last_seen_at = now()
   where account_id = me
     and (last_seen_at < now() - interval '10 seconds'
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

-- 연결 프로그램 확인(헤더 x-boardon-connector) — 026: 마지막 확인 시각은 1분이 지났을 때만 쓴다
create or replace function boardon._connector() returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v uuid; seen timestamptz;
begin
  select id, last_seen_at into v, seen from boardon.connector
   where token_hash = boardon._sha(boardon._hdr('x-boardon-connector')) and revoked_at is null;
  if v is null then raise exception 'CONNECTOR_AUTH' using errcode = '28000'; end if;
  if seen is null or seen < now() - interval '1 minute' then
    update boardon.connector set last_seen_at = now() where id = v;
  end if;
  return v;
end $$;

commit;
