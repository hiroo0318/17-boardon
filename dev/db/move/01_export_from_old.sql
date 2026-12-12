-- 보드온 옮기기 1/2 — 옛 Supabase(가계부와 같이 쓰던 프로젝트)의 SQL Editor에서 실행한다. 아무것도 바꾸지 않고 읽기만 한다.
-- 결과는 'import_sql' 칸 하나. 그 칸의 내용 전체를 복사해 새 Supabase의 SQL Editor에 붙여 넣고 실행한다(2/2).
-- 나온 내용에는 계정·비밀번호 해시·연결 키 해시가 들어 있다 — 파일로 저장·커밋하지 않는다.
-- 옮기지 않는 것: PC 연결 상태(pc_link)·AI 창 대화 중계(chat_relay)·요약 작업(ai_job) — 모두 잠깐 쓰는 값이다.
with t(ord, name, j, n) as (values
  (1, 'org_unit', (select json_agg(x)::text from boardon.org_unit x), (select count(*) from boardon.org_unit)),
  (2, 'account', (select json_agg(x)::text from boardon.account x), (select count(*) from boardon.account)),
  (3, 'session', (select json_agg(x)::text from boardon.session x), (select count(*) from boardon.session)),
  (4, 'close_setting', (select json_agg(x)::text from boardon.close_setting x), (select count(*) from boardon.close_setting)),
  (5, 'structure_profile', (select json_agg(x)::text from boardon.structure_profile x), (select count(*) from boardon.structure_profile)),
  (6, 'structure_field', (select json_agg(x)::text from boardon.structure_field x), (select count(*) from boardon.structure_field)),
  (7, 'user_project', (select json_agg(x)::text from boardon.user_project x), (select count(*) from boardon.user_project)),
  (8, 'kpi_task', (select json_agg(x)::text from boardon.kpi_task x), (select count(*) from boardon.kpi_task)),
  (9, 'kpi_action_item', (select json_agg(x)::text from boardon.kpi_action_item x), (select count(*) from boardon.kpi_action_item)),
  (10, 'card', (select json_agg(x)::text from boardon.card x), (select count(*) from boardon.card)),
  (11, 'card_move_log', (select json_agg(x)::text from boardon.card_move_log x), (select count(*) from boardon.card_move_log)),
  (12, 'card_carry_log', (select json_agg(x)::text from boardon.card_carry_log x), (select count(*) from boardon.card_carry_log)),
  (13, 'card_link', (select json_agg(x)::text from boardon.card_link x), (select count(*) from boardon.card_link)),
  (14, 'carry_dismiss', (select json_agg(x)::text from boardon.carry_dismiss x), (select count(*) from boardon.carry_dismiss)),
  (15, 'team_weekly', (select json_agg(x)::text from boardon.team_weekly x), (select count(*) from boardon.team_weekly)),
  (16, 'team_weekly_edit', (select json_agg(x)::text from boardon.team_weekly_edit x), (select count(*) from boardon.team_weekly_edit)),
  (17, 'team_weekly_item', (select json_agg(x)::text from boardon.team_weekly_item x), (select count(*) from boardon.team_weekly_item)),
  (18, 'division_weekly', (select json_agg(x)::text from boardon.division_weekly x), (select count(*) from boardon.division_weekly)),
  (19, 'division_weekly_edit', (select json_agg(x)::text from boardon.division_weekly_edit x), (select count(*) from boardon.division_weekly_edit)),
  (20, 'division_weekly_item', (select json_agg(x)::text from boardon.division_weekly_item x), (select count(*) from boardon.division_weekly_item)),
  (21, 'company_weekly', (select json_agg(x)::text from boardon.company_weekly x), (select count(*) from boardon.company_weekly)),
  (22, 'my_weekly_summary', (select json_agg(x)::text from boardon.my_weekly_summary x), (select count(*) from boardon.my_weekly_summary)),
  (23, 'mcp_key', (select json_agg(x)::text from boardon.mcp_key x), (select count(*) from boardon.mcp_key)),
  (24, 'mcp_upload_log', (select json_agg(x)::text from boardon.mcp_upload_log x), (select count(*) from boardon.mcp_upload_log)),
  (25, 'connector', (select json_agg(x)::text from boardon.connector x), (select count(*) from boardon.connector)),
  (26, 'notification', (select json_agg(x)::text from boardon.notification x), (select count(*) from boardon.notification))
)
select
  E'-- 보드온 옮기기 2/2 — 새 Supabase SQL Editor에서 실행(apply_all.sql·027 다음). 새 DB의 boardon 데이터(시드)를 지우고 옛 데이터로 채운다.\n'
  || E'begin;\n'
  || 'truncate ' || (select string_agg('boardon.' || name, ', ' order by ord) from t) || E', boardon.chat_relay, boardon.pc_link, boardon.ai_job cascade;\n'
  || (select string_agg(format('insert into boardon.%I overriding system value select * from json_populate_recordset(null::boardon.%I, %L::json);', name, name, j), E'\n' order by ord) from t where j is not null)
  || E'\n'
  || (select string_agg(format('select setval(pg_get_serial_sequence(%L, ''id''), coalesce((select max(id) from boardon.%I), 0) + 1, false);', 'boardon.' || x, x), E'\n') from unnest(array['card_move_log', 'card_carry_log', 'mcp_upload_log', 'notification']::text[]) x)
  || E'\ndo $chk$ begin\n'
  || (select string_agg(format('  if (select count(*) from boardon.%I) <> %s then raise exception ''옮기기 실패: %s 건수가 다름 — 아무것도 바뀌지 않았어요''; end if;', name, n, name), E'\n' order by ord) from t)
  || E'\nend $chk$;\ncommit;\nselect ''옮기기 끝'' as result, (select count(*) from boardon.account) as accounts, (select count(*) from boardon.card) as cards;\n'
  as import_sql;
