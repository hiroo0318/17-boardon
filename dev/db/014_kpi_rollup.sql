-- 보드온 수정 014 — KPI 연결 기록 수를 하위 과제까지 합산 (2026-12-09)
-- 기획서 08·14·15 ⑤ '아래 레벨 과제에 연결된 기록을 매핑을 따라 합산'. 직접 연결 수는 own_cards로 따로 줌
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안의 내부 함수 1개만 바꿈(데이터 변경 없음)
begin;

create or replace function boardon._task_json(k boardon.kpi_task) returns json
language sql stable set search_path = '' as $$
  select json_build_object('id', k.id, 'level', k.level, 'account_id', k.account_id, 'org_unit_id', k.org_unit_id,
    'year', k.year, 'seq', k.seq, 'task_type', k.task_type, 'name', k.name, 'weight', k.weight,
    'sub_weights', k.sub_weights, 'target', k.target, 'amount_target', k.amount_target, 'basis', k.basis,
    'parent_id', k.parent_id, 'ai_updated_at', k.ai_updated_at,
    'action_items', (select coalesce(json_agg(json_build_object('id', i.id, 'text', i.text) order by i.sort_order), '[]')
                       from boardon.kpi_action_item i where i.task_id = k.id),
    -- 연결 기록 수: 아래 레벨 과제에 연결된 기록을 매핑을 따라 합산(08 ⑤ — 013 이후 추가)
    'linked_cards', (with recursive d(id) as (select k.id union all
                       select t.id from boardon.kpi_task t join d on t.parent_id = d.id)
                     select count(*) from boardon.card c where c.task_id in (select id from d) and c.deleted_at is null),
    'own_cards', (select count(*) from boardon.card c where c.task_id = k.id and c.deleted_at is null))
$$;

commit;
