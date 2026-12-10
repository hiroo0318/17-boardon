-- 보드온 추가 017 — 관리자 비밀번호 초기화 (2026-12-10 노완순 결정)
-- 계정 수정에서 '비밀번호 초기화' → 무작위 10자리 새 비밀번호를 만들어 관리자에게 한 번만 돌려줌. 로그인 상태는 건드리지 않음
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안에 함수 1개 추가(데이터 변경 없음)
begin;

create or replace function boardon.admin_reset_password(p_id uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare pw text := substr(boardon._token(), 1, 10);
begin
  perform boardon._require_admin();
  update boardon.account set password_hash = extensions.crypt(pw, extensions.gen_salt('bf')) where id = p_id;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return json_build_object('id', p_id, 'initial_password', pw);
end $$;

grant execute on function boardon.admin_reset_password(uuid) to anon, authenticated;

commit;
