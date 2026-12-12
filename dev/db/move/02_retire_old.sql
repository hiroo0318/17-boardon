-- 보드온 옮기기 3/3 — 새 Supabase로 옮기고 사이트가 새 주소로 바뀐 뒤, 옛 Supabase SQL Editor에서 실행한다.
-- 옛 주소로 계속 묻는 예전 연결 프로그램(0.2.2 이하)이 옛 DB에 쓰지 않게, 확인 요청을 바로 거절한다(DB에 쓰지 않음).
-- 예전 연결 프로그램은 '업데이트 필요'로 보이고, 새 버전(0.2.3)을 설치하면 새 주소로 붙는다.
-- 스키마 boardon 안만 바꾼다. 옛 데이터는 지우지 않는다(되돌릴 수 있게) — 지우는 것은 따로 정한다.
begin;

create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  raise exception 'UPDATE_REQUIRED' using errcode = '42501', hint = '보드온이 새 서버로 옮겼어요 — 연결 프로그램을 새 버전으로 설치하세요';
end $$;

create or replace function boardon.connector_claim_job() returns json
language plpgsql stable security definer set search_path = '' as $$
begin
  raise exception 'UPDATE_REQUIRED' using errcode = '42501', hint = '보드온이 새 서버로 옮겼어요';
end $$;

commit;
