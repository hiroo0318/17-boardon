-- 보드온 추가 015 — 본인 비밀번호 변경 (2026-12-10 노완순 결정, 최소 범위)
-- 현재 비밀번호 확인 → 새 비밀번호 8자 이상 → 저장. 로그인 상태(세션)는 그대로 둠
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안에 함수 1개 추가(데이터 변경 없음)
begin;

create or replace function boardon.change_password(p_current text, p_new text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); h text;
begin
  select password_hash into h from boardon.account where id = me;
  if h is null or h <> extensions.crypt(coalesce(p_current, ''), h) then
    raise exception 'WRONG_PASSWORD' using errcode = '28P01'; end if;
  if char_length(coalesce(p_new, '')) < 8 then
    raise exception 'PASSWORD_TOO_SHORT' using errcode = '22023'; end if;
  update boardon.account set password_hash = extensions.crypt(p_new, extensions.gen_salt('bf')) where id = me;
end $$;

grant execute on function boardon.change_password(text, text) to anon, authenticated;

commit;
