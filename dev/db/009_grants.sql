-- 보드온 PoC — 권한 열기(마지막에 실행)
-- 원칙: 테이블은 아무에게도 열지 않는다(001 에서 RLS 켬·권한 회수). 밑줄 없는 함수만 anon 이 부를 수 있다.
-- 함수 안에서 세션·연결 키·연결 프로그램 토큰으로 사람을 확인하고 권한을 검사한다.

grant usage on schema boardon to anon, authenticated, service_role;

revoke execute on all functions in schema boardon from public, anon, authenticated;

do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'boardon' and left(p.proname, 1) <> '_'
  loop
    execute format('grant execute on function %s to anon, authenticated', f.sig);
  end loop;
end $$;

-- service_role(서버 전용 키)는 시드·점검용으로 전체 사용
grant all on all tables in schema boardon to service_role;
grant all on all sequences in schema boardon to service_role;
grant execute on all functions in schema boardon to service_role;

-- 새로 만드는 함수가 public 에 자동으로 열리지 않게
alter default privileges in schema boardon revoke execute on functions from public;
