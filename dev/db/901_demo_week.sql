-- 보드온 데모 업무 내역·위클리 채우기(가상 데이터) — 데모 계정만 건드린다. 실제 계정·AX기획팀은 손대지 않는다.
-- 지난 주(이번 주 월요일 - 7일): 한 일 카드 + 4개 데모 팀 위클리 확정 + 플랫폼사업본부 위클리 확정 + 요약
-- 이번 주: 오늘까지 한 일 몇 건 + 이번·다음 주 계획 카드
-- 다시 실행해도 된다: 이 파일이 넣은 카드(import_request_id 표시)와 데모 팀·본부의 지난 주 위클리를 지우고 다시 만든다.
-- 운영지원본부는 AX기획팀(실제 팀)이 지난 주를 확정하지 않아 본부 확정을 하지 않는다(규칙 그대로).

do $$
declare
  mk  uuid := 'de300000-0000-4000-8000-000000001214';   -- 이 파일이 넣은 카드 표시
  w1  date := boardon._week_start((now() at time zone 'Asia/Seoul')::date);  -- 이번 주 월
  w0  date := w1 - 7;                                                         -- 지난 주 월
  yr  int  := extract(year from w0)::int;
  co uuid; d1 uuid; d2 uuid; t1 uuid; t2 uuid; t3 uuid; t4 uuid;
  c1 uuid; d2k1 uuid; d2k2 uuid; t3k uuid; t4k uuid;
  conf timestamptz;
  t record;
begin
  select id into co from boardon.org_unit where level = 'company' order by created_at limit 1;
  select org_unit_id into d1 from boardon.account where login_id = 'div1';
  select org_unit_id into d2 from boardon.account where login_id = 'div2';
  select org_unit_id into t1 from boardon.account where login_id = 'lead1';
  select org_unit_id into t2 from boardon.account where login_id = 'lead2';
  select org_unit_id into t3 from boardon.account where login_id = 'lead3';
  select org_unit_id into t4 from boardon.account where login_id = 'lead4';
  if d1 is null or d2 is null or t1 is null or t2 is null or t3 is null or t4 is null then
    raise exception '데모 계정(div1·div2·lead1~4)을 찾지 못했어요 — 아무것도 바뀌지 않았어요';
  end if;
  conf := ((w0 + 4) + time '17:30') at time zone 'Asia/Seoul';   -- 지난 주 금 17:30 확정

  -- ① 운영지원본부 쪽 KPI(없을 때만): 전사 'AX 기반 업무 혁신' 아래로
  select id into c1 from boardon.kpi_task where level = 'company' and year = yr and name = 'AX 기반 업무 혁신' limit 1;
  select id into d2k1 from boardon.kpi_task where level = 'division' and org_unit_id = d2 and year = yr and name = '운영 업무 자동화';
  if d2k1 is null then
    insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('division', d2, yr, coalesce((select max(seq) from boardon.kpi_task where level='division' and org_unit_id=d2 and year=yr),0)+1,
            'strategy', '운영 업무 자동화', 60, '자동화 3건', c1) returning id into d2k1;
  end if;
  select id into d2k2 from boardon.kpi_task where level = 'division' and org_unit_id = d2 and year = yr and name = '고객 VOC 대응 개선';
  if d2k2 is null then
    insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('division', d2, yr, coalesce((select max(seq) from boardon.kpi_task where level='division' and org_unit_id=d2 and year=yr),0)+1,
            'strategy', '고객 VOC 대응 개선', 40, '처리 시간 20% 단축', c1) returning id into d2k2;
  end if;
  select id into t3k from boardon.kpi_task where level = 'team' and org_unit_id = t3 and year = yr and name = '정산 대사 자동화';
  if t3k is null then
    insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('team', t3, yr, coalesce((select max(seq) from boardon.kpi_task where level='team' and org_unit_id=t3 and year=yr),0)+1,
            'strategy', '정산 대사 자동화', 100, '월 정산 자동화 1건', d2k1) returning id into t3k;
  end if;
  select id into t4k from boardon.kpi_task where level = 'team' and org_unit_id = t4 and year = yr and name = 'VOC 처리 시간 단축';
  if t4k is null then
    insert into boardon.kpi_task(level, org_unit_id, year, seq, task_type, name, weight, target, parent_id)
    values ('team', t4, yr, coalesce((select max(seq) from boardon.kpi_task where level='team' and org_unit_id=t4 and year=yr),0)+1,
            'strategy', 'VOC 처리 시간 단축', 100, '평균 처리 시간 20% 단축', d2k2) returning id into t4k;
  end if;
  if not exists (select 1 from boardon.kpi_task k join boardon.account a on a.id = k.account_id
                  where a.login_id = 'member4' and k.year = yr and k.name = '정산 대사 자동화 스크립트') then
    insert into boardon.kpi_task(level, account_id, year, seq, task_type, name, weight, target, parent_id)
    select 'personal', a.id, yr, coalesce((select max(seq) from boardon.kpi_task where account_id=a.id and year=yr),0)+1,
           'strategy', '정산 대사 자동화 스크립트', 90, '12월 정산부터 적용', t3k
      from boardon.account a where a.login_id = 'member4';
  end if;

  -- ② 다시 실행 대비: 지난 주 데모 위클리·이 파일의 카드 지우기
  delete from boardon.team_weekly where week_start = w0 and team_id in (t1, t2, t3, t4);
  delete from boardon.division_weekly where week_start = w0 and division_id in (d1, d2);
  delete from boardon.company_weekly where week_start = w0;
  delete from boardon.my_weekly_summary where week_start = w0
     and account_id in (select id from boardon.account where login_id in ('member1','member2','member3','member4'));
  delete from boardon.card_link where card_id in (select id from boardon.card where import_request_id = mk);
  delete from boardon.card where import_request_id = mk;

  -- 데모 계정에 남은 시험용 카드는 숨김(소프트 삭제)
  update boardon.card c set deleted_at = now()
    from boardon.account a
   where a.id = c.owner_id and a.is_demo and c.deleted_at is null
     and c.title in ('테스트 계획', '수정 확인용(고침)', '되돌림 확인용', '[MCP 시험] 고친 제목');

  -- ③ 카드: (계정, 종류, 업무 구분, 제목, 업무 내역, 날짜(주 시작 기준 일수), 지난주/이번주, 상태, 과제명, 대표 항목)
  with v(login, kind, wg, title, body, wk, dd, st, task, keyv) as (values
    -- 서비스기획팀
    ('member1','done','plan_dev','구독 상품 B 요금제 3안 비교표 작성','월·연 구독, 번들형 3안의 가격·혜택·예상 가입 비교.',0,1,null,'구독 상품 B 출시 기획','구독 상품 B'),
    ('member1','done','plan_dev','제휴사 미팅 — 번들 조건 협의','제휴 혜택 2종 제공 조건 합의, 정산 비율은 다음 주 회신.',0,2,null,'구독 상품 B 출시 기획','구독 상품 B'),
    ('member1','done','plan_dev','사내 AI 활용 교육 수강','업무 자동화 실습 과정 4시간.',0,3,null,'AI 활용 역량',null),
    ('member1','done','plan_dev','구독 상품 B 가입·해지 화면 흐름 초안','가입 4단계, 해지 방어 화면 1개 포함.',0,4,null,'구독 상품 B 출시 기획','구독 상품 B'),
    ('member1','done','plan_dev','요금제 정책 초안 팀 리뷰','팀장 의견 3건 반영 예정.',1,0,null,'구독 상품 B 출시 기획','구독 상품 B'),
    ('member1','plan','plan_dev','구독 상품 B 약관 변경안 법무 검토 요청','해지·환불 조항 변경분.',1,3,'회신대기','구독 상품 B 출시 기획','구독 상품 B'),
    ('member1','plan','plan_dev','해지 방어 프로모션 기획',null,1,4,'예정','구독 상품 B 출시 기획','구독 상품 B'),
    ('member2','done','plan_dev','경쟁사 3사 요금제 조사 정리','가격·약정·부가 혜택 비교표.',0,0,null,'구독 상품 B 요금제 검토','구독 상품 B'),
    ('member2','done','plan_dev','요금 시뮬레이션 엑셀 작성','가입자 1만·3만·5만 구간별 매출 추정.',0,3,null,'구독 상품 B 요금제 검토','구독 상품 B'),
    ('member2','done','plan_dev','고객 설문 문항 초안','선호 가격대·혜택 12문항.',0,4,null,'구독 상품 B 요금제 검토','구독 상품 B'),
    ('member2','done','plan_dev','설문 문항 팀장 검토 반영',null,1,0,null,'구독 상품 B 요금제 검토','구독 상품 B'),
    ('member2','plan','plan_dev','고객 설문 발송','기존 가입자 2,000명 대상.',1,2,'진행중','구독 상품 B 요금제 검토','구독 상품 B'),
    ('member2','plan','plan_dev','요금 시뮬레이션 2차',null,1,4,'예정','구독 상품 B 요금제 검토','구독 상품 B'),
    ('lead1','done','plan_dev','업무관리 PoC 기획서 v1.8 확정','AI 과제 찾기·업무 구조 설정 반영.',0,1,null,'업무관리 PoC 기획','업무관리 PoC'),
    ('lead1','done','plan_dev','대표 시연 시나리오 정리','팀원 → 팀장 → 본부장 → 대표 순서 15분.',0,3,null,'업무관리 PoC 기획','업무관리 PoC'),
    ('lead1','done','plan_dev','구독 상품 B 일정 점검 회의','출시 목표 1월 말 유지.',0,4,null,'구독 상품 기획 완료','구독 상품 B'),
    ('lead1','done','plan_dev','대표 시연 리허설',null,1,0,null,'업무관리 PoC 기획','업무관리 PoC'),
    ('lead1','plan','plan_dev','업무관리 PoC 대표 시연',null,1,1,'진행중','업무관리 PoC 기획','업무관리 PoC'),
    ('lead1','plan','plan_dev','구독 상품 B 출시 일정 확정',null,1,4,'검토중','구독 상품 기획 완료','구독 상품 B'),
    -- 개발팀
    ('member3','done','plan_dev','결제 모듈 정기결제 API 개발','월 자동결제·카드 변경 API 2종.',0,1,null,'결제 모듈 개선 개발','결제 모듈'),
    ('member3','done','plan_dev','결제 실패 재시도 로직 수정','재시도 3회·간격 1시간으로 변경.',0,2,null,'결제 모듈 개선 개발','결제 모듈'),
    ('member3','done','plan_dev','결제 모듈 단위 테스트 작성','테스트 48건, 통과율 100%.',0,4,null,'결제 모듈 개선 개발','결제 모듈'),
    ('member3','done','plan_dev','결제 모듈 개발 서버 배포',null,1,0,null,'결제 모듈 개선 개발','결제 모듈'),
    ('member3','plan','plan_dev','QA 결함 수정','결함 5건 중 3건 처리.',1,2,'진행중','결제 모듈 개선 개발','결제 모듈'),
    ('member3','plan','plan_dev','결제 모듈 운영 배포 준비','PG사 인증서 갱신 대기 중.',1,4,'이슈','결제 모듈 개선 개발','결제 모듈'),
    ('lead2','done','plan_dev','결제 모듈 코드 리뷰',null,0,2,null,'결제 모듈 개선','결제 모듈'),
    ('lead2','done','plan_dev','PG사 연동 일정 협의','인증서 갱신 후 12/18 연동 시험.',0,3,null,'결제 모듈 개선','결제 모듈'),
    ('lead2','plan','plan_dev','운영 배포 승인 회의',null,1,3,'예정','결제 모듈 개선','결제 모듈'),
    -- 정산팀
    ('member4','done','ops','11월 제휴 정산 마감','제휴사 14곳 정산 완료.',0,1,null,'정산 대사 자동화 스크립트',null),
    ('member4','done','ops','정산 대사 자동화 스크립트 1차','대사 시간 4시간 → 40분.',0,3,null,'정산 대사 자동화 스크립트',null),
    ('member4','done','ops','정산 오류 3건 원인 분석','중복 청구 2건·누락 1건.',0,4,null,'정산 대사 자동화 스크립트',null),
    ('member4','plan','ops','정산 대사 자동화 2차',null,1,3,'진행중','정산 대사 자동화 스크립트',null),
    ('member4','plan','ops','12월 정산 일정 공지',null,1,1,'예정',null,null),
    ('lead3','done','staff','정산 자동화 범위 확정','대사·검증 2단계부터 적용.',0,2,null,'정산 대사 자동화',null),
    ('lead3','done','staff','회계팀 정산 기준 협의',null,0,4,null,null,null),
    ('lead3','plan','staff','자동화 결과 본부 보고',null,1,4,'예정','정산 대사 자동화',null),
    -- 고객운영팀
    ('lead4','done','ops','VOC 주간 분석 리포트','VOC 312건, 해지 문의 18% 증가.',0,1,null,'VOC 처리 시간 단축',null),
    ('lead4','done','ops','상담 매뉴얼 개정','해지·환불 응대 문구 정리.',0,3,null,'VOC 처리 시간 단축',null),
    ('lead4','done','ops','챗봇 FAQ 20건 갱신',null,0,4,null,'VOC 처리 시간 단축',null),
    ('lead4','plan','ops','상담 품질 점검',null,1,2,'진행중','VOC 처리 시간 단축',null),
    ('lead4','plan','ops','VOC 처리 시간 측정',null,1,4,'예정','VOC 처리 시간 단축',null),
    -- 본부장
    ('div1','done','staff','신규 구독 상품 투자 검토 보고',null,0,3,null,'신규 구독 상품 2건 출시',null),
    ('div1','plan','staff','업무관리 PoC 대표 시연 참석',null,1,1,'예정','업무관리 PoC 완료',null),
    ('div2','done','staff','운영지원본부 KPI 점검 회의',null,0,2,null,null,null),
    ('div2','done','staff','정산 자동화 예산 승인',null,0,4,null,'운영 업무 자동화',null),
    ('div2','plan','staff','본부 내년 운영 계획 수립',null,1,4,'검토중',null,null)
  ), r as (
    select v.*, a.id acc, (case when v.wk = 0 then w0 else w1 end) + v.dd as d,
           (select k.id from boardon.kpi_task k
             where k.year = yr and k.name = v.task
               and (k.account_id = a.id or k.org_unit_id in (a.org_unit_id))
             order by (k.account_id = a.id) desc nulls last limit 1) as kid
      from v join boardon.account a on a.login_id = v.login and a.is_demo
  )
  insert into boardon.card(owner_id, kind, work_group, title, body, status, target_date, done_date, task_id, key_value,
                           creation_method, import_request_id, created_at, updated_at)
  select acc, kind, wg, title, body, st,
         case when kind = 'plan' then d end, case when kind = 'done' then d end, kid, keyv,
         'direct', mk, ts, ts
    from (select r.*, case when kind = 'plan' and d >= w1 and r.wk = 1 and r.dd > 0
                            then ((w0 + 4) + time '10:00') at time zone 'Asia/Seoul'
                           else (d + time '09:30') at time zone 'Asia/Seoul' end as ts from r) x;

  -- ④ 지난 주 팀 위클리 확정(데모 4개 팀) — confirm_team_weekly 와 같은 방식
  for t in select o.id, (select id from boardon.account where org_unit_id = o.id and role = 'team_lead' and is_demo limit 1) lead
             from boardon.org_unit o where o.id in (t1, t2, t3, t4) loop
    insert into boardon.team_weekly(team_id, week_start) values (t.id, w0);
    insert into boardon.team_weekly_item(team_id, week_start, card_id, author_id, section, title, excluded, detail,
      personal_task_id, team_task_id, division_task_id, company_task_id, post_close_changed)
    select t.id, w0, l.card_id, l.author_id, l.section, l.title, false, l.detail,
           l.personal_task_id, l.team_task_id, l.division_task_id, l.company_task_id, false
      from boardon._team_live(t.id, w0) l;
    update boardon.team_weekly set confirmed_at = conf, confirmed_by = t.lead where team_id = t.id and week_start = w0;
  end loop;

  -- 팀 요약(AI 요약을 받은 상태로)
  update boardon.team_weekly set summary_status = 'done', summary_at = conf + interval '20 minutes',
    summary = s, summary_original = s
  from (values
    (t1, jsonb_build_array(
      jsonb_build_object('task_id', (select id from boardon.kpi_task where level='team' and org_unit_id=t1 and year=yr and name='업무관리 PoC 기획'),
        'text', 'PoC 기획서 v1.8을 확정하고 대표 시연 시나리오(15분)를 정리했습니다. 이번 주 시연을 진행합니다.'),
      jsonb_build_object('task_id', (select id from boardon.kpi_task where level='team' and org_unit_id=t1 and year=yr and name='구독 상품 기획 완료'),
        'text', '구독 상품 B 요금제 3안 비교와 경쟁사 3사 조사를 마치고 제휴사와 번들 조건을 협의했습니다. 다음은 고객 설문과 약관 법무 검토입니다.'),
      jsonb_build_object('task_id', null, 'text', '사내 AI 활용 교육을 수강했습니다.'))),
    (t2, jsonb_build_array(
      jsonb_build_object('task_id', (select id from boardon.kpi_task where level='team' and org_unit_id=t2 and year=yr and name='결제 모듈 개선'),
        'text', '정기결제 API 개발과 결제 실패 재시도 로직 수정을 마치고 단위 테스트 48건을 통과했습니다. PG사 인증서 갱신을 기다려 운영 배포를 준비합니다.'))),
    (t3, jsonb_build_array(
      jsonb_build_object('task_id', t3k, 'text', '11월 제휴 정산을 마감하고 대사 자동화 1차로 대사 시간을 4시간에서 40분으로 줄였습니다. 정산 오류 3건의 원인을 찾았습니다.'),
      jsonb_build_object('task_id', null, 'text', '회계팀과 정산 기준을 협의했습니다.'))),
    (t4, jsonb_build_array(
      jsonb_build_object('task_id', t4k, 'text', 'VOC 312건을 분석해 해지 문의 18% 증가를 확인하고, 상담 매뉴얼 개정과 챗봇 FAQ 20건 갱신을 마쳤습니다.')))
  ) as x(tid, s)
  where team_id = x.tid and week_start = w0;

  -- ⑤ 플랫폼사업본부 위클리 확정 — confirm_division_weekly 와 같은 방식
  insert into boardon.division_weekly(division_id, week_start) values (d1, w0);
  insert into boardon.division_weekly_item(division_id, week_start, item_ref, team_id, section, title, excluded,
    division_task_id, company_task_id)
  select d1, w0, l.item_ref, l.team_id, l.section, l.title, false, l.division_task_id, l.company_task_id
    from boardon._division_live(d1, w0) l;
  update boardon.division_weekly set confirmed_at = conf + interval '2 hours',
    confirmed_by = (select id from boardon.account where login_id = 'div1'),
    summary_status = 'done', summary_at = conf + interval '2 hours 20 minutes',
    summary = s, summary_original = s
  from (select jsonb_build_array(
      jsonb_build_object('task_id', (select id from boardon.kpi_task where level='division' and org_unit_id=d1 and year=yr and name='신규 구독 상품 2건 출시'),
        'text', '구독 상품 B는 요금제·제휴 조건을 협의 중이고 출시 목표(1월 말)를 유지합니다. 결제 모듈 정기결제 개발을 마쳐 운영 배포를 준비하고 있습니다.'),
      jsonb_build_object('task_id', (select id from boardon.kpi_task where level='division' and org_unit_id=d1 and year=yr and name='업무관리 PoC 완료'),
        'text', '업무관리 PoC 기획서를 확정했고 이번 주 대표 시연을 진행합니다.')) s) x
  where division_id = d1 and week_start = w0;

  -- 운영지원본부: 확정하지 않고 열어만 둠(AX기획팀 미확정)
  insert into boardon.division_weekly(division_id, week_start) values (d2, w0);

  -- ⑥ 전사 요약(확정된 본부만 보임)
  insert into boardon.company_weekly(week_start, summary, summary_status, summary_at)
  values (w0, jsonb_build_object(
    'divisions', jsonb_build_array(
      jsonb_build_object('division_id', d1, 'text', '구독 상품 B 요금제·제휴 조건 협의가 진행 중이며 1월 말 출시 목표를 유지합니다. 결제 모듈 정기결제 개발을 마쳤고, 업무관리 PoC는 이번 주 대표 시연을 합니다.'),
      jsonb_build_object('division_id', d2, 'text', '정산 대사 자동화 1차로 대사 시간을 90% 줄였고, VOC 분석에서 해지 문의 증가를 확인해 상담 매뉴얼을 개정했습니다.')),
    'issues', jsonb_build_array(
      jsonb_build_object('text', '결제 모듈 운영 배포 — PG사 인증서 갱신 대기', 'note', '개발팀 · 12/18 연동 시험 목표'),
      jsonb_build_object('text', '해지 문의 18% 증가', 'note', '고객운영팀 · 구독 상품 B 해지 방어 프로모션과 연계'))),
    'done', conf + interval '3 hours');

  -- ⑦ 내 위클리 요약(팀원 1명 예시)
  insert into boardon.my_weekly_summary(account_id, week_start, summary, uploaded_at)
  select id, w0, '구독 상품 B 요금제 3안 비교표를 만들고 제휴사와 번들 조건을 협의했습니다. 가입·해지 화면 흐름 초안을 정리했고, 사내 AI 활용 교육을 수강했습니다. 이번 주는 요금제 정책 초안을 확정하고 약관 법무 검토를 요청합니다.',
         conf - interval '1 hour'
    from boardon.account where login_id = 'member1';
end $$;

select '데모 채우기 끝' as 결과,
  (select count(*) from boardon.card where import_request_id = 'de300000-0000-4000-8000-000000001214') as 카드,
  (select count(*) from boardon.team_weekly where confirmed_at is not null
     and week_start = boardon._week_start((now() at time zone 'Asia/Seoul')::date) - 7) as 확정된_팀위클리;
