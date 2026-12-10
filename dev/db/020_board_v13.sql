-- 보드온 추가 020 — 기획서 v1.7.0 · Front 1.3.0 맞춤 (2026-12-10)
-- 1) 한 일 → 계획 되돌리기(02 ⑦): 원래 목표일·상태로. 처음부터 한 일이던 카드는 그 날짜의 '예정' 계획으로
-- 2) 대표 데모 계정 이름 '임동찬'(01, 디자인 v2) — 로그인 버튼은 '대표이사 · 임동찬'
-- 스키마 boardon 안에서만 바꾼다. 여러 번 실행해도 결과가 같다.
begin;

-- 한 일로 옮기기 전 상태를 남겨 둘 칸(되돌릴 때만 씀)
alter table boardon.card add column if not exists prev_status text
  check (prev_status in ('예정','진행중','회신대기','확인필요','검토중','보류','이슈'));

create or replace function boardon.move_card(p_id uuid, p_to text, p_source text default '계획에서 이동') returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); c boardon.card;
begin
  select * into c from boardon.card where id = p_id and owner_id = me and deleted_at is null for update;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if c.kind = p_to then return boardon._card_json(c); end if;
  if p_to = 'done' then
    -- 계획 → 한 일: 완료일 오늘, 상태는 prev_status에 남기고 지움, 목표일은 그대로 둠
    update boardon.card set kind = 'done', prev_status = status, status = null, done_date = boardon._today(),
           moved_at = now(), updated_at = now() where id = p_id returning * into c;
  else
    -- 되돌리기(한 일 → 계획): 계획이던 카드는 원래 목표일·상태, 처음부터 한 일이던 카드는 완료일을 목표일로 '예정'
    update boardon.card set kind = 'plan',
           status = coalesce(prev_status, '예정'),
           target_date = coalesce(target_date, done_date, boardon._today()),
           done_date = null, moved_at = null, prev_status = null, updated_at = now()
     where id = p_id returning * into c;
    p_source := '되돌림';
  end if;
  insert into boardon.card_move_log(card_id, from_kind, to_kind, source)
  values (p_id, case p_to when 'done' then 'plan' else 'done' end, p_to, p_source);
  return boardon._card_json(c);
end $$;

update boardon.account set name = '임동찬' where login_id = 'ceo' and role = 'ceo' and name = '대표(가상)';

commit;

-- 확인: 대표 계정 이름
select login_id, name, role from boardon.account where role = 'ceo';
