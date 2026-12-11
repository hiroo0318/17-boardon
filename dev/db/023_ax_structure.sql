-- 보드온 추가 023 — AX기획팀 업무 구조(카드 항목) 시연용 기본값 (2026-12-11)
-- 업무 구조 설정 화면이 개발되기 전까지, 카드 패널의 업무군별 항목(프로젝트·서비스 구분·이슈·리스크 등)이
-- AX기획팀에도 보이도록 데모 팀(서비스기획팀)과 같은 항목을 넣는다. 설정 화면이 개발되면 거기서 바꾼다.
-- 이미 AX기획팀 팀 기본 설정이 있으면 아무것도 하지 않는다. 스키마 boardon 안의 데이터만 바꾼다.
do $$
declare team uuid; prof uuid;
begin
  select id into team from boardon.org_unit where name = 'AX기획팀' and level = 'team' limit 1;
  if team is null then raise exception 'AX기획팀을 찾지 못했어요'; end if;
  if exists (select 1 from boardon.structure_profile where team_id = team and account_id is null) then
    raise notice 'AX기획팀 팀 기본 설정이 이미 있어 건너뜀'; return;
  end if;
  insert into boardon.structure_profile(team_id, default_work_group) values (team, 'plan_dev') returning id into prof;
  insert into boardon.structure_field(profile_id, work_group, name, input_type, options, sort_order, is_key) values
    (prof, 'plan_dev', '프로젝트', 'select', null, 1, true),
    (prof, 'plan_dev', '서비스 구분', 'select', '["AX 과제","구독 서비스","제휴 서비스","공통"]', 2, false),
    (prof, 'plan_dev', '이슈·리스크', 'longtext', null, 3, false),
    (prof, 'sales', '고객사·제휴사', 'text', null, 1, true),
    (prof, 'sales', '진행 단계', 'select', '["제안","협상","계약","오픈"]', 2, false),
    (prof, 'sales', '다음 액션일', 'date', null, 3, false),
    (prof, 'ops', '대상', 'text', null, 1, true),
    (prof, 'ops', '처리 건수', 'number', null, 2, false),
    (prof, 'staff', '요청 부서', 'text', null, 1, true),
    (prof, 'staff', '요청자', 'text', null, 2, false),
    (prof, 'staff', '처리 결과', 'longtext', null, 3, false);
  raise notice 'AX기획팀 카드 항목 11개를 넣음';
end $$;
