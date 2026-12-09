-- 보드온 추가 011 — 위클리 화면용 조회 함수 (2026-12-09)
-- 1) visible_orgs(): 내가 볼 수 있는 본부·팀 목록(팀 고르기·본부 고르기용, 02 ① 메뉴 규칙)
-- 2) team_members(p_team): 팀원 목록(팀 위클리의 '기록 없음' 표시용)
-- 3) edit_team_summary: 요약이 아직 없던 주에도 직접 쓸 수 있게(팀 위클리 행이 없으면 만든다)
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안에만 만든다(데이터 변경 없음)
begin;

create or replace function boardon.visible_orgs() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object('id', o.id, 'name', o.name, 'level', o.level, 'parent_id', o.parent_id)
                  order by o.level desc, o.name), '[]')
    from boardon.org_unit o
   where (o.level = 'team' and boardon._can_view_team(boardon._require(), o.id))
      or (o.level = 'division' and boardon._can_view_division(boardon._require(), o.id))
$$;

create or replace function boardon.team_members(p_team uuid) returns json
language plpgsql stable security definer set search_path = '' as $$
begin
  if not boardon._can_view_team(boardon._require(), p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return (select coalesce(json_agg(json_build_object('id', a.id, 'name', a.name, 'role', a.role)
                          order by (a.role = 'team_lead') desc, a.name), '[]')
            from boardon.account a
           where a.org_unit_id = p_team and a.role in ('member','team_lead') and a.is_active);
end $$;

create or replace function boardon.edit_team_summary(p_team uuid, p_week date, p_summary json) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  update boardon.team_weekly set summary = p_summary::jsonb
   where team_id = p_team and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

grant execute on function boardon.visible_orgs() to anon, authenticated;
grant execute on function boardon.team_members(uuid) to anon, authenticated;

commit;
