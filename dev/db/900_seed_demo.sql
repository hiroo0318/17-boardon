-- 보드온 PoC — 가상 조직·가상 데이터(실명·실데이터 없음, 기획서 예시값 기준)
-- 데모 계정 비밀번호는 모두 demo1234 (시연용 가짜 값 — 실제 비밀번호를 넣지 않는다)

do $$
declare
  co uuid; d1 uuid; d2 uuid; t1 uuid; t2 uuid; t3 uuid; t4 uuid;
  a_ceo uuid; a_dh1 uuid; a_dh2 uuid; a_tl1 uuid; a_tl2 uuid; a_tl3 uuid; a_tl4 uuid;
  a_m1 uuid; a_m2 uuid; a_m3 uuid; a_m4 uuid; a_adm uuid;
  k_c1 uuid; k_c2 uuid; k_d1 uuid; k_d2 uuid; k_t1 uuid; k_t2 uuid; k_t3 uuid;
  k_p1 uuid; k_p2 uuid; k_p3 uuid; k_p4 uuid;
  pw text := extensions.crypt('demo1234', extensions.gen_salt('bf'));
  yr int := extract(year from (now() at time zone 'Asia/Seoul'))::int;
  ws date := boardon._week_start((now() at time zone 'Asia/Seoul')::date);
  prof uuid;
begin
  insert into boardon.close_setting(id) values (1) on conflict do nothing;

  insert into boardon.org_unit(name, level) values ('SKMNS(가상)', 'company') returning id into co;
  insert into boardon.org_unit(name, level, parent_id, sort_order, biz_type) values ('플랫폼사업본부', 'division', co, 1, 'biz') returning id into d1;
  insert into boardon.org_unit(name, level, parent_id, sort_order, biz_type) values ('운영지원본부', 'division', co, 2, 'nonbiz') returning id into d2;
  insert into boardon.org_unit(name, level, parent_id, sort_order) values ('서비스기획팀', 'team', d1, 1) returning id into t1;
  insert into boardon.org_unit(name, level, parent_id, sort_order) values ('개발팀', 'team', d1, 2) returning id into t2;
  insert into boardon.org_unit(name, level, parent_id, sort_order, biz_type) values ('정산팀', 'team', d2, 1, 'nonbiz') returning id into t3;
  insert into boardon.org_unit(name, level, parent_id, sort_order, biz_type) values ('고객운영팀', 'team', d2, 2, 'nonbiz') returning id into t4;

  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('ceo',     pw, '임동찬',       'ceo',           co) returning id into a_ceo;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('div1',    pw, '한도윤',       'division_head', d1) returning id into a_dh1;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('div2',    pw, '오세린',       'division_head', d2) returning id into a_dh2;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('lead1',   pw, '박지훈',       'team_lead', t1) returning id into a_tl1;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('lead2',   pw, '이서준',       'team_lead', t2) returning id into a_tl2;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('lead3',   pw, '최민아',       'team_lead', t3) returning id into a_tl3;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('lead4',   pw, '윤태호',       'team_lead', t4) returning id into a_tl4;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('member1', pw, '김하늘',       'member', t1) returning id into a_m1;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('member2', pw, '정유진',       'member', t1) returning id into a_m2;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('member3', pw, '강민수',       'member', t2) returning id into a_m3;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('member4', pw, '서예린',       'member', t3) returning id into a_m4;
  insert into boardon.account(login_id, password_hash, name, role, org_unit_id) values
    ('admin',   pw, '관리자',       'admin', null) returning id into a_adm;

  -- KPI(가상): 전사 → 본부 → 팀 → 개인
  insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target)
    values ('company', co, yr, 1, 'strategy', 'AX 기반 업무 혁신', 40, '전사 적용 2건') returning id into k_c1;
  insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target)
    values ('company', co, yr, 2, 'strategy', '신규 구독 상품 출시', 60, '2건') returning id into k_c2;
  insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('division', d1, yr, 1, 'strategy', '신규 구독 상품 2건 출시', 50, '2건', k_c2) returning id into k_d1;
  insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('division', d1, yr, 2, 'strategy', '업무관리 PoC 완료', 50, '시연 1회', k_c1) returning id into k_d2;
  insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('team', t1, yr, 1, 'strategy', '업무관리 PoC 기획', 40, '기획서 확정', k_d2) returning id into k_t1;
  insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('team', t1, yr, 2, 'strategy', '구독 상품 기획 완료', 60, '요금제 정책 확정 1건', k_d1) returning id into k_t2;
  insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('team', t2, yr, 1, 'strategy', '결제 모듈 개선', 100, '오픈 1건', k_d1) returning id into k_t3;
  insert into boardon.kpi_task(level, account_id, year, seq, task_type, name, weight, target, parent_id)
    values ('personal', a_m1, yr, 1, 'strategy', '구독 상품 B 출시 기획', 90, '요금제 정책 확정', k_t2) returning id into k_p1;
  insert into boardon.kpi_task(level, account_id, year, seq, task_type, name, weight, target)
    values ('personal', a_m1, yr, 2, 'selfdev', 'AI 활용 역량', 10, '사내 교육 1회') returning id into k_p2;
  insert into boardon.kpi_task(level, account_id, year, seq, task_type, name, weight, target, parent_id)
    values ('personal', a_m2, yr, 1, 'strategy', '구독 상품 B 요금제 검토', 90, '경쟁사 비교 완료', k_t2) returning id into k_p3;
  insert into boardon.kpi_task(level, account_id, year, seq, task_type, name, weight, target, parent_id)
    values ('personal', a_m3, yr, 1, 'strategy', '결제 모듈 개선 개발', 90, '오픈', k_t3) returning id into k_p4;
  insert into boardon.kpi_action_item(task_id, text, sort_order) values
    (k_p1, '요금제 정책안 작성', 1), (k_p1, '정책 확정·공유', 2);

  -- 업무 구조: 서비스기획팀 기본(기획·개발)
  insert into boardon.structure_profile(team_id, default_work_group) values (t1, 'plan_dev') returning id into prof;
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

  insert into boardon.user_project(account_id, name) values (a_m1, '업무관리 PoC'), (a_m1, '구독 상품 B'), (a_m2, '구독 상품 B');

  -- 이번 주 카드(가상)
  insert into boardon.card(owner_id, kind, work_group, title, body, done_date, task_id, key_value, creation_method)
  values (a_m1, 'done', 'plan_dev', '구독 상품 B 개선 요건 협력사 회신', '요건 3건 회신.', ws + 1, k_p1, '구독 상품 B', 'direct'),
         (a_m2, 'done', 'plan_dev', '경쟁사 요금 비교', null, ws + 2, k_p3, '구독 상품 B', 'quick'),
         (a_m2, 'done', 'plan_dev', '요금제 화면 검토', null, ws + 2, k_p3, '구독 상품 B', 'direct'),
         (a_m3, 'done', 'plan_dev', '결제 모듈 API 개발', null, ws + 1, k_p4, null, 'direct'),
         (a_tl1, 'done', 'plan_dev', '업무관리 PoC 기획서 공유', null, ws, k_t1, '업무관리 PoC', 'direct'),
         (a_dh1, 'done', 'staff', '본부 주간 회의 진행', null, ws, k_d2, null, 'direct');
  insert into boardon.card(owner_id, kind, work_group, title, body, status, target_date, task_id, key_value)
  values (a_m1, 'plan', 'plan_dev', '요금제 정책 초안 작성', '요금 구간 3안 정리.', '진행중', ws + 8, k_p1, '구독 상품 B'),
         (a_m2, 'plan', 'plan_dev', '요금제 정책 내부 검토', null, '예정', ws + 9, k_p3, '구독 상품 B');
end $$;
