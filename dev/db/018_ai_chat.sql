-- 보드온 추가 018 — 사이트 안 AI 창 전달(2026-12-10 노완순 결정, 정책 세션 전달)
-- 사이트(브라우저) ↔ 이 테이블 ↔ 내 PC 연결 프로그램. 대화 내용은 남기지 않는다:
--   보낸 말은 연결 프로그램이 가져가는 순간, 답은 브라우저가 받아 가는 순간 지운다. 못 가져간 것도 10분 뒤 지운다.
-- 연결 프로그램은 본인 연결 키(x-boardon-key)로 들어온다 — 가 경로와 같은 키.
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안에 테이블 2개·함수 6개 추가
begin;

create table if not exists boardon.chat_relay (
  id          bigint generated always as identity primary key,
  account_id  uuid not null references boardon.account(id),
  conv        uuid not null,                       -- 창 하나의 대화 구분(브라우저가 만듦)
  direction   text not null check (direction in ('to_pc','to_web')),
  kind        text not null default 'text' check (kind in ('text','working','error')),
  body        text not null,
  created_at  timestamptz not null default now()
);
create index if not exists chat_relay_pick on boardon.chat_relay(account_id, direction, id);
alter table boardon.chat_relay enable row level security;

create table if not exists boardon.pc_link (
  account_id   uuid primary key references boardon.account(id),
  pc_name      text,
  cli          text,
  cli_ok       boolean,
  last_seen_at timestamptz not null default now()
);
alter table boardon.pc_link enable row level security;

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

grant execute on function boardon.chat_status(), boardon.chat_send(uuid, text), boardon.chat_poll(uuid),
  boardon.pc_pull(text, text, boolean), boardon.pc_reply(uuid, text, text), boardon.pc_bye() to anon, authenticated;
revoke execute on function boardon._chat_gc() from public;
grant all on boardon.chat_relay, boardon.pc_link to service_role;

commit;
