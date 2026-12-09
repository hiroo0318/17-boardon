-- 보드온 추가 013 — 전사 정리 조회 보완 (2026-12-09)
-- 기록마다 팀 이름(본부장 본인 기록은 '본부장'), 정리 시점, 요약 요청 가능 여부를 더함
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안의 함수 1개만 바꿈(데이터 변경 없음)
begin;

create or replace function boardon.get_company_weekly(p_week date) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); cw boardon.company_weekly;
begin
  select * into cw from boardon.company_weekly where week_start = ws;
  return json_build_object('week_start', ws,
    'divisions', (select coalesce(json_agg(json_build_object('division_id', o.id, 'name', o.name,
                    'confirmed_at', dw.confirmed_at,
                    'can_open', boardon._role(me) in ('ceo','admin') or boardon._division_of(me) = o.id)
                    order by o.sort_order), '[]')
                    from boardon.org_unit o
                    left join boardon.division_weekly dw on dw.division_id = o.id and dw.week_start = ws
                   where o.level = 'division'),
    'tasks', (select coalesce(json_agg(json_build_object('company_task_id', t.company_task_id, 'count', t.n)), '[]')
                from (select i.company_task_id, count(*) n from boardon.division_weekly_item i
                        join boardon.division_weekly dw on dw.division_id = i.division_id and dw.week_start = i.week_start
                       where i.week_start = ws and dw.confirmed_at is not null and not i.excluded and i.section = 'done'
                       group by i.company_task_id) t),
    'items', (select coalesce(json_agg(json_build_object('division_id', i.division_id, 'section', i.section,
                'title', i.title, 'team_name', coalesce(t.name, '본부장'),
                'division_task_id', i.division_task_id, 'company_task_id', i.company_task_id)), '[]')
                from boardon.division_weekly_item i
                join boardon.division_weekly dw on dw.division_id = i.division_id and dw.week_start = i.week_start
                left join boardon.org_unit t on t.id = i.team_id
               where i.week_start = ws and dw.confirmed_at is not null and not i.excluded),
    'close_at', boardon._close_at(ws), 'closed', boardon._is_closed(ws),
    -- 전사 요약 요청 주체: 기획서에 없음 — 임시로 대표·관리자(DESIGN §5)
    'can_request', boardon._role(me) in ('ceo','admin'),
    'summary', cw.summary, 'summary_status', coalesce(cw.summary_status, 'none'));
end $$;

commit;
