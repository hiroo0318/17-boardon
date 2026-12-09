-- 보드온 수정 012 — 본부 위클리 요약 직접 쓰기 보완 (2026-12-09)
-- 원인: 본부 위클리 행이 아직 없는 주(수정·요약 요청 전)에 본부장이 요약을 직접 쓰면 '이미 확정' 오류가 남
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안의 함수 1개만 바꿈(데이터 변경 없음)
begin;

create or replace function boardon.edit_division_summary(p_div uuid, p_week date, p_summary json) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  update boardon.division_weekly set summary = p_summary::jsonb
   where division_id = p_div and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

commit;
