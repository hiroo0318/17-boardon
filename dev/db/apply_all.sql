-- 보드온 PoC 전체 적용 — 새로 설치할 때는 이 파일 하나만 실행한다(스키마 boardon 이 이미 있어야 함, 한 번만).
-- 001~005·009·011 은 이후 변경(010·012~018)이 반영된 최신본이고, 끝에 900 시드·020·022·024·025·026·027 을 붙였다.
-- 번호 파일(010~022)은 이미 운영 중인 DB에 더하는 변경분이다 — 새 설치에 따로 실행하지 않는다(019·021 은 필요할 때만).
begin;

-- ===== 001_tables.sql =====
-- 보드온 PoC — 테이블 (기준: 기획서 v1.5.0 · Front 1.1.0)
-- 스키마 이름은 임시로 boardon. 노완순이 스키마 이름을 주면 이 폴더의 모든 sql에서
-- "boardon." 과 "schema boardon" 을 바꾼다 (DESIGN.md §6).
-- 스키마 자체는 노완순이 만든다 — 이 파일은 CREATE SCHEMA 를 하지 않는다.
-- 스키마 밖(public 등)은 건드리지 않는다.

-- ───────── 조직·계정 ─────────
create table boardon.org_unit (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  level       text not null check (level in ('company','division','team')),
  parent_id   uuid references boardon.org_unit(id),
  biz_type    text not null default 'biz' check (biz_type in ('biz','nonbiz')),  -- 사업/비사업 조직(가중치 규칙 안내용, 08 ㉓)
  sort_order  int  not null default 0,
  created_at  timestamptz not null default now(),
  check ((level = 'company') = (parent_id is null))
);

create table boardon.account (
  id            uuid primary key default gen_random_uuid(),
  login_id      text not null unique,
  password_hash text not null,                         -- extensions.crypt(bf)
  name          text not null,                         -- 가상 이름만
  role          text not null check (role in ('member','team_lead','division_head','ceo','admin')),
  org_unit_id   uuid references boardon.org_unit(id),  -- member·team_lead=팀, division_head=본부, ceo=전사, admin=없어도 됨
  is_active     boolean not null default true,
  is_demo       boolean not null default true,         -- 로그인 화면 데모 계정 선택(01 ④)
  view_mode     text not null default 'card' check (view_mode in ('card','list')), -- 보드 마지막 보기(02 ㊱)
  created_at    timestamptz not null default now()
);
-- 팀장 팀당 1명, 본부장 본부당 1명 (10 ⑧)
create unique index account_one_lead_per_org on boardon.account(org_unit_id)
  where role in ('team_lead','division_head','ceo') and is_active;

create table boardon.session (
  token_hash  text primary key,                        -- sha256(토큰) — 원문 토큰은 저장하지 않음
  account_id  uuid not null references boardon.account(id),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);

-- 위클리 정리 시점(전사 하나, 10 ⑤). 바꾸면 이번 주부터 적용.
create table boardon.close_setting (
  id          int primary key default 1 check (id = 1),
  weekday     int  not null default 5 check (weekday between 1 and 7),  -- ISO 요일, 5=금
  close_time  time not null default '17:00',
  updated_at  timestamptz not null default now()
);

-- ───────── 업무 구조 (09) ─────────
create table boardon.structure_profile (
  id                 uuid primary key default gen_random_uuid(),
  team_id            uuid references boardon.org_unit(id),
  account_id         uuid references boardon.account(id),
  default_work_group text not null default 'plan_dev'
    check (default_work_group in ('plan_dev','sales','ops','staff')),
  check ((team_id is null) <> (account_id is null))
);
create unique index structure_profile_team on boardon.structure_profile(team_id) where team_id is not null;
create unique index structure_profile_acc  on boardon.structure_profile(account_id) where account_id is not null;

create table boardon.structure_field (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references boardon.structure_profile(id) on delete cascade,
  work_group  text not null check (work_group in ('plan_dev','sales','ops','staff')),
  name        text not null,
  input_type  text not null check (input_type in ('text','longtext','number','date','select','multiselect','checkbox','link')),
  options     jsonb,                 -- 선택·여러 선택의 선택지
  sort_order  int  not null default 0,
  is_key      boolean not null default false,  -- 대표 항목 '프로젝트·대상'(02 ㉑)
  deleted_at  timestamptz            -- 지워도 기존 카드 값은 남김(09 ⑫)
);

create table boardon.user_project (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references boardon.account(id),
  name        text not null,
  unique (account_id, name)
);

-- ───────── KPI (08·13·14·15) ─────────
create table boardon.kpi_task (
  id            uuid primary key default gen_random_uuid(),
  level         text not null check (level in ('personal','team','division','company')),
  account_id    uuid references boardon.account(id),   -- 개인 과제
  org_unit_id   uuid references boardon.org_unit(id),  -- 팀·본부·전사 과제
  year          int  not null,
  seq           int  not null,                          -- '과제 n', 위클리 묶음 순서
  task_type     text not null check (task_type in ('strategy','finance','selfdev','support')),
  name          text not null check (length(btrim(name)) between 1 and 50),
  weight        numeric(5,2),
  sub_weights   jsonb,                -- 재무실적: {"매출":60,"이익":40}
  target        text,
  amount_target text,
  basis         text,                 -- 설정근거
  parent_id     uuid references boardon.kpi_task(id),
  ai_updated_at timestamptz,          -- MCP로 바꾼 시각('AI에서 올림')
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((level = 'personal') = (account_id is not null)),
  check ((level = 'personal') = (org_unit_id is null))
);

create table boardon.kpi_action_item (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references boardon.kpi_task(id) on delete cascade,
  text        text not null,
  sort_order  int  not null default 0
);

-- ───────── 카드 (02) ─────────
create table boardon.card (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references boardon.account(id),
  kind            text not null check (kind in ('plan','done')),
  work_group      text not null check (work_group in ('plan_dev','sales','ops','staff')),
  title           text not null check (length(btrim(title)) > 0),
  body            text,
  status          text check (status in ('예정','진행중','회신대기','확인필요','검토중','보류','이슈')),
  target_date     date,
  done_date       date,
  weekly_include  boolean not null default true,
  task_id         uuid references boardon.kpi_task(id),
  action_item_id  uuid references boardon.kpi_action_item(id),
  project_id      uuid references boardon.user_project(id),
  field_values    jsonb not null default '{}'::jsonb,   -- {structure_field.id: 값}
  key_value       text,                                 -- 대표 항목 값(검색·표시)
  creation_method text not null default 'direct'
    check (creation_method in ('direct','quick','mcp','import','recurring')),
  carry_count     int  not null default 0,
  source_type     text check (source_type in ('sent_mail','recv_mail','jira','wiki')),
  source_url      text,
  source_summary  text,                                 -- 원문 대신 한 줄 요약
  import_request_id uuid,
  moved_at        timestamptz,                          -- 계획 → 한 일 시각(고칠 수 없음)
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,                          -- 소프트 삭제('지난 주 추가분' 판정용)
  check (kind = 'done' or status is not null),
  check (kind = 'plan' or status is null),
  check (kind = 'plan' and target_date is not null or kind = 'done' and done_date is not null)
);
create index card_owner_dates on boardon.card(owner_id, target_date, done_date) where deleted_at is null;

create table boardon.card_move_log (
  id          bigint generated always as identity primary key,
  card_id     uuid not null references boardon.card(id),
  from_kind   text not null,
  to_kind     text not null,
  source      text not null check (source in ('계획에서 이동','AI에서 올림','업무 가져오기','되돌림')),
  moved_at    timestamptz not null default now()
);

create table boardon.card_carry_log (
  id          bigint generated always as identity primary key,
  card_id     uuid not null references boardon.card(id),
  old_date    date not null,
  new_date    date not null,
  reason      text,
  is_carry    boolean not null default true,   -- false = 패널에서 목표일만 바꿈(02 ⑮)
  created_at  timestamptz not null default now()
);

create table boardon.card_link (
  id                uuid primary key default gen_random_uuid(),
  card_id           uuid not null references boardon.card(id) on delete cascade,
  url               text,
  jira_key          text,
  jira_title        text,
  jira_status       text,
  jira_received_at  timestamptz,
  check (url is not null or jira_key is not null)
);

-- '지난 주에 두기'를 고른 주(그 주에는 이월 안내를 다시 보이지 않음, 02 ㉗)
create table boardon.carry_dismiss (
  account_id  uuid not null references boardon.account(id),
  week_start  date not null,
  primary key (account_id, week_start)
);

-- ───────── 위클리 (04·05·06·07) ─────────
-- 확정 전 내용은 카드에서 바로 계산하고, 확정 때 항목을 스냅숏으로 남긴다.
create table boardon.team_weekly (
  team_id          uuid not null references boardon.org_unit(id),
  week_start       date not null,                      -- 월요일
  confirmed_at     timestamptz,
  confirmed_by     uuid references boardon.account(id),
  summary          jsonb,                              -- 과제별 요약 문장(직책자 수정 반영)
  summary_original jsonb,                              -- AI가 만든 원문('원래 내용')
  summary_status   text not null default 'none' check (summary_status in ('none','pending','done','failed')),
  summary_at       timestamptz,
  primary key (team_id, week_start)
);

-- 팀장 수정(확정 전 덮개). item_key = card id
create table boardon.team_weekly_edit (
  team_id      uuid not null,
  week_start   date not null,
  card_id      uuid not null references boardon.card(id),
  section      text not null check (section in ('done','next')),
  edited_text  text,
  moved_task   text,                 -- 옮긴 팀 과제 id 또는 'etc'(기타·일상 업무)
  excluded     boolean not null default false,
  edited_by    uuid references boardon.account(id),
  edited_at    timestamptz not null default now(),
  primary key (team_id, week_start, card_id, section),
  foreign key (team_id, week_start) references boardon.team_weekly(team_id, week_start) on delete cascade
);

-- 팀 확정 스냅숏 — 확정 취소하면 지우고, 다시 확정하면 다시 만든다
create table boardon.team_weekly_item (
  id               uuid primary key default gen_random_uuid(),
  team_id          uuid not null,
  week_start       date not null,
  card_id          uuid,
  author_id        uuid not null references boardon.account(id),
  section          text not null check (section in ('done','next','late')),  -- late = 지난 주 추가분
  title            text not null,       -- 팀장 수정 반영 문장
  original_title   text,                -- 수정 전(수정했을 때만)
  excluded         boolean not null default false,
  detail           jsonb not null,      -- 업무 내역·프로젝트·날짜·상태·이월·링크·기록 경위(시각·메일 원문 제외)
  personal_task_id uuid,
  team_task_id     uuid,                -- null = 기타·일상 업무
  division_task_id uuid,
  company_task_id  uuid,
  post_close_changed boolean not null default false,
  foreign key (team_id, week_start) references boardon.team_weekly(team_id, week_start) on delete cascade
);

create table boardon.division_weekly (
  division_id      uuid not null references boardon.org_unit(id),
  week_start       date not null,
  confirmed_at     timestamptz,
  confirmed_by     uuid references boardon.account(id),
  summary          jsonb,
  summary_original jsonb,
  summary_status   text not null default 'none' check (summary_status in ('none','pending','done','failed')),
  summary_at       timestamptz,
  primary key (division_id, week_start)
);

-- 본부장 수정 덮개. item_ref = team_weekly_item.id 또는 본부장 본인 카드 id
create table boardon.division_weekly_edit (
  division_id  uuid not null,
  week_start   date not null,
  item_ref     uuid not null,
  edited_text  text,
  moved_task   text,                 -- 본부 과제 id 또는 'etc'
  excluded     boolean not null default false,
  edited_by    uuid references boardon.account(id),
  edited_at    timestamptz not null default now(),
  primary key (division_id, week_start, item_ref),
  foreign key (division_id, week_start) references boardon.division_weekly(division_id, week_start) on delete cascade
);

create table boardon.division_weekly_item (
  id               uuid primary key default gen_random_uuid(),
  division_id      uuid not null,
  week_start       date not null,
  item_ref         uuid not null,
  team_id          uuid,                -- null = 본부장 본인 기록
  section          text not null check (section in ('done','next','late')),
  title            text not null,
  original_title   text,
  excluded         boolean not null default false,
  division_task_id uuid,                -- null = 기타·일상 업무
  company_task_id  uuid,
  foreign key (division_id, week_start) references boardon.division_weekly(division_id, week_start) on delete cascade
);

-- 전사 정리: 확정 단계 없음. AI 요약만 저장
create table boardon.company_weekly (
  week_start      date primary key,
  summary         jsonb,
  summary_status  text not null default 'none' check (summary_status in ('none','pending','done','failed')),
  summary_at      timestamptz
);

-- 내 위클리 요약(MCP save_weekly_summary — 검토안). 다시 올리면 이전 것은 이력으로
create table boardon.my_weekly_summary (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references boardon.account(id),
  week_start  date not null,
  summary     text not null,
  is_current  boolean not null default true,
  uploaded_at timestamptz not null default now()
);
create unique index my_weekly_summary_current on boardon.my_weekly_summary(account_id, week_start) where is_current;

-- ───────── AI 연동 ─────────
create table boardon.mcp_key (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references boardon.account(id),
  key_hash    text not null unique,
  last4       text not null,
  issued_at   timestamptz not null default now(),
  revoked_at  timestamptz
);
create unique index mcp_key_one_active on boardon.mcp_key(account_id) where revoked_at is null;

create table boardon.mcp_upload_log (
  id          bigint generated always as identity primary key,
  account_id  uuid not null references boardon.account(id),
  tool        text not null,
  counts      jsonb,          -- {"done":3,"plan":1}
  sources     jsonb,          -- {"sent_mail":2,"jira":1}
  created_at  timestamptz not null default now()
);

-- 위클리 AI 요약 작업 — 시연용 PC 한 대의 연결 프로그램이 가져가 처리(시연 한정)
create table boardon.ai_job (
  id           uuid primary key default gen_random_uuid(),
  scope        text not null check (scope in ('team','division','company')),
  org_unit_id  uuid,
  week_start   date not null,
  requested_by uuid not null references boardon.account(id),
  input        jsonb not null,        -- 요약 재료(사이트가 만든 과제별 기록)
  state        text not null default 'queued' check (state in ('queued','running','done','failed')),
  output       jsonb,
  error        text,
  claimed_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz not null default now()
);

-- 연결 프로그램 토큰(시연 PC용). 관리자가 발급
create table boardon.connector (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  token_hash  text not null unique,
  purpose     text not null default 'summary' check (purpose in ('summary','import')),
  last_seen_at timestamptz,
  revoked_at  timestamptz
);

-- ───────── 알림 (08·13·14·15) ─────────
create table boardon.notification (
  id          bigint generated always as identity primary key,
  account_id  uuid not null references boardon.account(id),
  type        text not null,
  message     text not null,
  task_id     uuid,
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- ───────── 접근 차단 ─────────
-- 모든 테이블 RLS 켬, 정책 없음 = 브라우저 키로는 테이블을 직접 못 읽고 못 쓴다.
-- 화면·MCP는 002·003 의 DB 함수로만 쓴다.
-- ───────── 사이트 안 AI 창 전달(018, 2026-12-10) ─────────
create table boardon.chat_relay (
  id          bigint generated always as identity primary key,
  account_id  uuid not null references boardon.account(id),
  conv        uuid not null,                       -- 창 하나의 대화 구분(브라우저가 만듦)
  direction   text not null check (direction in ('to_pc','to_web')),
  kind        text not null default 'text' check (kind in ('text','working','error')),
  body        text not null,
  created_at  timestamptz not null default now()
);
create index chat_relay_pick on boardon.chat_relay(account_id, direction, id);
alter table boardon.chat_relay enable row level security;

create table boardon.pc_link (
  account_id   uuid primary key references boardon.account(id),
  pc_name      text,
  cli          text,
  cli_ok       boolean,
  last_seen_at timestamptz not null default now()
);
alter table boardon.pc_link enable row level security;


do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'boardon' loop
    execute format('alter table boardon.%I enable row level security', t.tablename);
    execute format('revoke all on boardon.%I from anon, authenticated', t.tablename);
  end loop;
end $$;

-- ===== 002_auth.sql =====
-- 보드온 PoC — 로그인·세션·관계 함수
-- 브라우저: supabase-js 를 받은 스키마로 열고, 로그인 뒤 요청 헤더 x-boardon-session 에 세션 토큰을 붙인다.
-- MCP 서버(Vercel): 요청자의 연결 키를 헤더 x-boardon-key 로 넘긴다.
-- 연결 프로그램(시연 PC): 헤더 x-boardon-connector 로 연결 프로그램 토큰을 넘긴다.
-- 암호 함수는 Supabase 기본 extensions 스키마의 pgcrypto 를 쓴다(스키마 밖을 바꾸지 않음 — 이미 켜져 있는지 확인 필요).

create or replace function boardon._hdr(name text) returns text
language sql stable set search_path = '' as $$
  select nullif(current_setting('request.headers', true), '')::json ->> name
$$;

create or replace function boardon._sha(v text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(v, 'sha256'), 'hex')
$$;

create or replace function boardon._token() returns text
language sql volatile set search_path = '' as $$
  select encode(extensions.gen_random_bytes(32), 'hex')
$$;

-- 지금 요청한 사람. 세션 → 연결 키 순서. 없으면 null
create or replace function boardon.me() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid; s text; k text;
begin
  s := boardon._hdr('x-boardon-session');
  if s is not null then
    select a.id into v from boardon.session x join boardon.account a on a.id = x.account_id
     where x.token_hash = boardon._sha(s) and x.expires_at > now() and a.is_active;
    if v is not null then return v; end if;
  end if;
  k := boardon._hdr('x-boardon-key');
  if k is not null then
    select a.id into v from boardon.mcp_key m join boardon.account a on a.id = m.account_id
     where m.key_hash = boardon._sha(k) and m.revoked_at is null and a.is_active;
  end if;
  return v;
end $$;

create or replace function boardon._require() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := boardon.me();
begin
  if v is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  return v;
end $$;

-- 호출 경로: 'web' | 'mcp'
create or replace function boardon._channel() returns text
language sql stable set search_path = '' as $$
  select case when boardon._hdr('x-boardon-session') is not null then 'web' else 'mcp' end
$$;

-- ───────── 로그인 (01) ─────────
create or replace function boardon.login(p_login_id text, p_password text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare a boardon.account; t text;
begin
  select * into a from boardon.account where login_id = p_login_id and is_active;
  if a.id is null or a.password_hash <> extensions.crypt(p_password, a.password_hash) then
    raise exception 'LOGIN_FAILED' using errcode = '28P01';
  end if;
  t := boardon._token();
  insert into boardon.session(token_hash, account_id, expires_at)
  values (boardon._sha(t), a.id, now() + interval '12 hours');   -- 만료 시간: 기획서 미명시, 임시 12시간
  return json_build_object('token', t, 'account', boardon._account_json(a.id));
end $$;

create or replace function boardon.logout() returns void
language sql volatile security definer set search_path = '' as $$
  delete from boardon.session where token_hash = boardon._sha(boardon._hdr('x-boardon-session'))
$$;

-- 로그인 화면 데모 계정 목록(01 ④) — 비밀번호는 주지 않는다
create or replace function boardon.demo_accounts() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object('login_id', a.login_id, 'name', a.name, 'role', a.role, 'org', o.name)
                           order by a.role, a.name), '[]')
    from boardon.account a left join boardon.org_unit o on o.id = a.org_unit_id
   where a.is_demo and a.is_active
$$;

-- ───────── 조직 관계 ─────────
create or replace function boardon._team_of(acc uuid) returns uuid
language sql stable set search_path = '' as $$
  select o.id from boardon.account a join boardon.org_unit o on o.id = a.org_unit_id
   where a.id = acc and o.level = 'team'
$$;

create or replace function boardon._division_of_org(org uuid) returns uuid
language sql stable set search_path = '' as $$
  select case o.level when 'division' then o.id when 'team' then o.parent_id end
    from boardon.org_unit o where o.id = org
$$;

create or replace function boardon._division_of(acc uuid) returns uuid
language sql stable set search_path = '' as $$
  select boardon._division_of_org(a.org_unit_id) from boardon.account a where a.id = acc
$$;

create or replace function boardon._role(acc uuid) returns text
language sql stable set search_path = '' as $$ select role from boardon.account where id = acc $$;

create or replace function boardon._account_json(acc uuid) returns json
language sql stable set search_path = '' as $$
  select json_build_object('id', a.id, 'login_id', a.login_id, 'name', a.name, 'role', a.role,
           'org_unit_id', a.org_unit_id, 'org_name', o.name,
           'team_id', boardon._team_of(a.id), 'division_id', boardon._division_of(a.id),
           'view_mode', a.view_mode)
    from boardon.account a left join boardon.org_unit o on o.id = a.org_unit_id where a.id = acc
$$;

create or replace function boardon.whoami() returns json
language sql stable security definer set search_path = '' as $$
  select boardon._account_json(boardon._require())
$$;

-- ───────── 위클리 열람 규칙 ─────────
-- 팀 위클리 조회: 그 팀 담당자·팀장, 그 본부 본부장, 대표, 관리자
create or replace function boardon._can_view_team(acc uuid, team uuid) returns boolean
language sql stable set search_path = '' as $$
  select case boardon._role(acc)
    when 'member'        then boardon._team_of(acc) = team
    when 'team_lead'     then boardon._team_of(acc) = team
    when 'division_head' then boardon._division_of(acc) = boardon._division_of_org(team)
    when 'ceo'   then true
    when 'admin' then true
    else false end
$$;

-- 팀 위클리 상세(업무 내역) 열람: 같은 팀 담당자 제외
create or replace function boardon._can_view_team_detail(acc uuid, team uuid) returns boolean
language sql stable set search_path = '' as $$
  select boardon._can_view_team(acc, team) and boardon._role(acc) <> 'member'
$$;

-- 본부 위클리 조회: 그 본부 소속 전원, 대표, 관리자 — 다른 본부 불가
create or replace function boardon._can_view_division(acc uuid, div uuid) returns boolean
language sql stable set search_path = '' as $$
  select boardon._role(acc) in ('ceo','admin') or boardon._division_of(acc) = div
$$;

-- ───────── 주(week) 계산 — 서울 기준 ─────────
create or replace function boardon._today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Asia/Seoul')::date $$;

create or replace function boardon._week_start(d date) returns date
language sql immutable set search_path = '' as $$ select (d - (extract(isodow from d)::int - 1)) $$;

-- 그 주의 정리 시점(서울 시각 → timestamptz)
create or replace function boardon._close_at(ws date) returns timestamptz
language sql stable set search_path = '' as $$
  select ((ws + (c.weekday - 1)) + c.close_time) at time zone 'Asia/Seoul' from boardon.close_setting c
$$;

create or replace function boardon._is_closed(ws date) returns boolean
language sql stable set search_path = '' as $$ select now() >= boardon._close_at(ws) $$;

-- ───────── 관리자: 계정 만들기(초기 비밀번호 한 번만 돌려줌, 10 ④) ─────────
-- 계정·조직 관리 관리자 함수 (016, 2026-12-10)
create or replace function boardon._require_admin() returns uuid
language plpgsql stable set search_path = '' as $$
declare me uuid := boardon._require();
begin
  if boardon._role(me) <> 'admin' then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return me;
end $$;

-- ① ② ⑤ 화면 전체 조회
create or replace function boardon.admin_overview() returns json
language plpgsql stable security definer set search_path = '' as $$
begin
  perform boardon._require_admin();
  return json_build_object(
    'orgs', (select coalesce(json_agg(json_build_object('id', o.id, 'name', o.name, 'level', o.level,
               'parent_id', o.parent_id, 'biz_type', o.biz_type) order by o.level, o.sort_order, o.name), '[]')
               from boardon.org_unit o),
    'accounts', (select coalesce(json_agg(json_build_object('id', a.id, 'login_id', a.login_id, 'name', a.name,
                   'role', a.role, 'org_unit_id', a.org_unit_id, 'is_active', a.is_active, 'is_demo', a.is_demo)
                   order by a.is_active desc, array_position(array['division_head','team_lead','member','ceo','admin'], a.role), a.name), '[]')
                   from boardon.account a),
    'close', (select json_build_object('weekday', c.weekday, 'close_time', to_char(c.close_time, 'HH24:MI'))
                from boardon.close_setting c where c.id = 1));
end $$;

-- ④ ⑥ ⑦ ⑧ ⑨ 계정 저장. 새 계정이면 초기 비밀번호를 한 번만 돌려줌
create or replace function boardon.admin_save_account(
  p_id uuid, p_login_id text, p_name text, p_role text, p_org uuid,
  p_active boolean default true, p_replace_lead boolean default false)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare lvl text; need text; cur uuid; cur_name text; pw text; nid uuid;
begin
  perform boardon._require_admin();
  if coalesce(btrim(p_name), '') = '' then raise exception 'NAME_REQUIRED' using errcode = '22023'; end if;
  if coalesce(btrim(p_login_id), '') = '' then raise exception 'LOGIN_ID_REQUIRED' using errcode = '22023'; end if;
  if exists (select 1 from boardon.account where login_id = btrim(p_login_id) and id is distinct from p_id) then
    raise exception 'LOGIN_ID_TAKEN' using errcode = '23505'; end if;

  -- 소속과 역할 맞춤: 담당자·팀장=팀, 본부장=본부, 대표=전사, 관리자=어디든(없어도 됨)
  select level into lvl from boardon.org_unit where id = p_org;
  need := case p_role when 'member' then 'team' when 'team_lead' then 'team'
                      when 'division_head' then 'division' when 'ceo' then 'company' else null end;
  if p_role not in ('member','team_lead','division_head','ceo','admin') then raise exception 'BAD_ROLE' using errcode = '22023'; end if;
  if need is not null and lvl is distinct from need then raise exception 'ROLE_ORG_MISMATCH' using errcode = '22023'; end if;

  -- 팀장은 팀마다, 본부장은 본부마다 한 명 — 있으면 확인 뒤 기존 사람을 담당자로(본부장은 팀이 없어 바꿀 수 없음)
  if p_role in ('team_lead','division_head') and p_active then
    select id, name into cur, cur_name from boardon.account
     where org_unit_id = p_org and role = p_role and is_active and id is distinct from p_id limit 1;
    if cur is not null then
      if not p_replace_lead or p_role = 'division_head' then
        raise exception 'LEAD_EXISTS' using errcode = '23505', hint = cur_name; end if;
      update boardon.account set role = 'member' where id = cur;
    end if;
  end if;

  if p_id is null then
    pw := substr(boardon._token(), 1, 10);
    insert into boardon.account(login_id, password_hash, name, role, org_unit_id, is_demo)
    values (btrim(p_login_id), extensions.crypt(pw, extensions.gen_salt('bf')), btrim(p_name), p_role, p_org, false)
    returning id into nid;
    return json_build_object('id', nid, 'initial_password', pw);
  end if;
  update boardon.account set login_id = btrim(p_login_id), name = btrim(p_name), role = p_role,
         org_unit_id = p_org, is_active = p_active where id = p_id;
  if not p_active then delete from boardon.session where account_id = p_id; end if;  -- 비활성화하면 바로 로그아웃
  return json_build_object('id', p_id);
end $$;

-- ① 조직 추가·이름 변경(삭제는 두지 않음)
create or replace function boardon.admin_save_org(p_id uuid, p_name text, p_level text, p_parent uuid)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare o boardon.org_unit; plvl text;
begin
  perform boardon._require_admin();
  if coalesce(btrim(p_name), '') = '' then raise exception 'NAME_REQUIRED' using errcode = '22023'; end if;
  if p_id is not null then
    update boardon.org_unit set name = btrim(p_name) where id = p_id returning * into o;
    return json_build_object('id', o.id);
  end if;
  select level into plvl from boardon.org_unit where id = p_parent;
  if not ((p_level = 'division' and plvl = 'company') or (p_level = 'team' and plvl = 'division')) then
    raise exception 'BAD_PARENT_LEVEL' using errcode = '22023'; end if;
  insert into boardon.org_unit(name, level, parent_id, sort_order, biz_type)
  values (btrim(p_name), p_level, p_parent,
          (select coalesce(max(sort_order), 0) + 1 from boardon.org_unit where parent_id = p_parent),
          (select biz_type from boardon.org_unit where id = p_parent))
  returning * into o;
  return json_build_object('id', o.id);
end $$;

-- ⑤ 위클리 정리 시점(전사 하나)
create or replace function boardon.admin_set_close(p_weekday int, p_time text)
returns json language plpgsql volatile security definer set search_path = '' as $$
begin
  perform boardon._require_admin();
  update boardon.close_setting set weekday = p_weekday, close_time = p_time::time, updated_at = now() where id = 1;
  return json_build_object('weekday', p_weekday, 'close_time', p_time);
end $$;

-- 외부에 열 함수: anon 이 부를 수 있게. 밑줄로 시작하는 내부 함수는 열지 않는다.
-- (적용 순서상 003 이후에도 한 번 더 실행 — 004_grants.sql)

-- 본인 비밀번호 변경 (015, 2026-12-10)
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

-- 관리자 비밀번호 초기화 (017, 2026-12-10)
create or replace function boardon.admin_reset_password(p_id uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare pw text := substr(boardon._token(), 1, 10);
begin
  perform boardon._require_admin();
  update boardon.account set password_hash = extensions.crypt(pw, extensions.gen_salt('bf')) where id = p_id;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return json_build_object('id', p_id, 'initial_password', pw);
end $$;

-- ===== 003_cards_kpi.sql =====
-- 보드온 PoC — 카드(02)·KPI(08·13·14·15) 함수
-- 규칙: 카드는 본인만 읽고 쓴다(직책자·MCP 포함). 과제는 본인 KPI 과제에만 연결.

-- 본인 KPI 과제인가 — 담당자는 개인 과제, 직책자는 맡은 조직 과제
create or replace function boardon._is_my_task(acc uuid, t uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from boardon.kpi_task k join boardon.account a on a.id = acc
     where k.id = t and (
       (a.role = 'member' and k.level = 'personal' and k.account_id = acc) or
       (a.role in ('team_lead','division_head','ceo') and k.org_unit_id = a.org_unit_id)))
$$;

-- 과제 경로: 개인 → 팀 → 본부 → 전사
create or replace function boardon._task_path(t uuid)
returns table(personal_id uuid, team_id uuid, division_id uuid, company_id uuid)
language sql stable set search_path = '' as $$
  with recursive up as (
    select id, level, parent_id from boardon.kpi_task where id = t
    union all
    select k.id, k.level, k.parent_id from boardon.kpi_task k join up on k.id = up.parent_id
  )
  select max(id::text) filter (where level = 'personal')::uuid,
         max(id::text) filter (where level = 'team')::uuid,
         max(id::text) filter (where level = 'division')::uuid,
         max(id::text) filter (where level = 'company')::uuid
    from up
$$;

create or replace function boardon._card_json(c boardon.card) returns json
language sql stable set search_path = '' as $$
  select json_build_object(
    'id', c.id, 'kind', c.kind, 'work_group', c.work_group, 'title', c.title, 'body', c.body,
    'status', c.status, 'target_date', c.target_date, 'done_date', c.done_date,
    'weekly_include', c.weekly_include, 'task_id', c.task_id, 'action_item_id', c.action_item_id,
    'project_id', c.project_id, 'field_values', c.field_values, 'key_value', c.key_value,
    'creation_method', c.creation_method, 'carry_count', c.carry_count,
    'source', case when c.source_type is null then null else
       json_build_object('type', c.source_type, 'url', c.source_url, 'summary', c.source_summary) end,
    'moved_at', c.moved_at, 'created_at', c.created_at,
    'links', (select coalesce(json_agg(json_build_object('id', l.id, 'url', l.url, 'jira_key', l.jira_key,
                'jira_title', l.jira_title, 'jira_status', l.jira_status, 'jira_received_at', l.jira_received_at)), '[]')
                from boardon.card_link l where l.card_id = c.id),
    'carry_log', (select coalesce(json_agg(json_build_object('old', g.old_date, 'new', g.new_date,
                'reason', g.reason, 'is_carry', g.is_carry, 'at', g.created_at) order by g.created_at), '[]')
                from boardon.card_carry_log g where g.card_id = c.id))
$$;

-- 주별 카드 목록(계획: 목표일, 한 일: 완료일 기준)
create or replace function boardon.list_cards(p_week_start date) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(boardon._card_json(c) order by c.kind desc, coalesce(c.target_date, c.done_date)), '[]')
    from boardon.card c
   where c.owner_id = boardon._require() and c.deleted_at is null
     and ((c.kind = 'plan' and c.target_date between p_week_start and p_week_start + 6)
       or (c.kind = 'done' and c.done_date  between p_week_start and p_week_start + 6))
$$;

-- 검색(02 ㉑) — 전체 기간
create or replace function boardon.search_cards(p_keyword text, p_key text, p_from date, p_to date) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(boardon._card_json(c) order by coalesce(c.done_date, c.target_date) desc), '[]')
    from boardon.card c
   where c.owner_id = boardon._require() and c.deleted_at is null
     and (p_keyword is null or c.title ilike '%'||p_keyword||'%' or c.body ilike '%'||p_keyword||'%')
     and (p_key is null or c.key_value = p_key)
     and (p_from is null or coalesce(c.done_date, c.target_date) >= p_from)
     and (p_to   is null or coalesce(c.done_date, c.target_date) <= p_to)
$$;

-- 카드 저장(새로 만들기·고치기). p 는 json: kind, work_group, title, body, status, target_date, done_date,
-- weekly_include, task_id, action_item_id, project_id, field_values, key_value, creation_method, source{type,url,summary}
create or replace function boardon.save_card(p_id uuid, p json) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); c boardon.card; old boardon.card; v_task uuid;
begin
  if coalesce(btrim(p->>'title'), '') = '' then raise exception 'TITLE_REQUIRED' using errcode = '22023'; end if;
  v_task := nullif(p->>'task_id', '')::uuid;
  if v_task is not null and not boardon._is_my_task(me, v_task) then
    raise exception 'TASK_NOT_MINE' using errcode = '42501';
  end if;

  if p_id is null then
    insert into boardon.card(owner_id, kind, work_group, title, body, status, target_date, done_date,
      weekly_include, task_id, action_item_id, project_id, field_values, key_value, creation_method,
      source_type, source_url, source_summary)
    values (me, p->>'kind', p->>'work_group', btrim(p->>'title'), p->>'body',
      case when p->>'kind' = 'plan' then coalesce(p->>'status', '예정') end,
      coalesce((p->>'target_date')::date, case when p->>'kind' = 'plan' then boardon._today() end),
      coalesce((p->>'done_date')::date,   case when p->>'kind' = 'done' then boardon._today() end),
      coalesce((p->>'weekly_include')::boolean, true), v_task,
      nullif(p->>'action_item_id', '')::uuid, nullif(p->>'project_id', '')::uuid,
      coalesce(p->'field_values', '{}'::json)::jsonb, p->>'key_value',
      coalesce(p->>'creation_method', 'direct'),
      p->'source'->>'type', p->'source'->>'url', p->'source'->>'summary')
    returning * into c;
    return boardon._card_json(c);
  end if;

  select * into old from boardon.card where id = p_id and owner_id = me and deleted_at is null for update;
  if old.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;

  -- 계획 → 한 일은 move_card 와 같은 처리(모바일 구분 전환, 02 ⑬)
  if old.kind = 'plan' and p->>'kind' = 'done' then
    perform boardon.move_card(p_id, 'done', '계획에서 이동');
    select * into old from boardon.card where id = p_id;
  end if;

  -- 목표일을 직접 바꾸면 기존 목표일 기록(02 ⑮ — 이월 횟수는 늘리지 않음: 미확인, DESIGN §5)
  if old.kind = 'plan' and (p->>'target_date')::date is distinct from old.target_date and p::jsonb ? 'target_date' then
    insert into boardon.card_carry_log(card_id, old_date, new_date, reason, is_carry)
    values (p_id, old.target_date, (p->>'target_date')::date, p->>'date_reason', false);
  end if;

  update boardon.card set
    work_group     = coalesce(p->>'work_group', work_group),
    -- 업무군을 바꾸면 이전 업무군 항목 값은 버린다(02 ㉓)
    field_values   = case when p->>'work_group' is distinct from work_group and p::jsonb ? 'work_group'
                          then coalesce(p->'field_values', '{}'::json)::jsonb
                          else coalesce(p->'field_values', field_values::json)::jsonb end,
    title          = btrim(p->>'title'),
    body           = case when p::jsonb ? 'body' then p->>'body' else body end,
    status         = case when kind = 'plan' then coalesce(p->>'status', status) end,
    target_date    = case when p::jsonb ? 'target_date' then (p->>'target_date')::date else target_date end,
    done_date      = case when kind = 'done' and p::jsonb ? 'done_date' then (p->>'done_date')::date else done_date end,
    weekly_include = coalesce((p->>'weekly_include')::boolean, weekly_include),
    task_id        = case when p::jsonb ? 'task_id' then v_task else task_id end,
    action_item_id = case when p::jsonb ? 'action_item_id' then nullif(p->>'action_item_id', '')::uuid else action_item_id end,
    project_id     = case when p::jsonb ? 'project_id' then nullif(p->>'project_id', '')::uuid else project_id end,
    key_value      = case when p::jsonb ? 'key_value' then p->>'key_value' else key_value end,
    updated_at     = now()
  where id = p_id
  returning * into c;
  return boardon._card_json(c);
end $$;

-- 계획 ↔ 한 일 이동. 계획→한 일: 완료일 오늘, 상태 제거, 시각 기록, 주간 반영 유지
create or replace function boardon.move_card(p_id uuid, p_to text, p_source text default '계획에서 이동') returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); c boardon.card;
begin
  select * into c from boardon.card where id = p_id and owner_id = me and deleted_at is null for update;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if c.kind = p_to then return boardon._card_json(c); end if;
  if p_to = 'done' then
    update boardon.card set kind = 'done', status = null, done_date = boardon._today(),
           moved_at = now(), updated_at = now() where id = p_id returning * into c;
  else  -- 되돌리기(한 일 → 계획)
    update boardon.card set kind = 'plan', status = '예정', done_date = null,
           target_date = coalesce(target_date, boardon._today()), updated_at = now()
     where id = p_id returning * into c;
    p_source := '되돌림';
  end if;
  insert into boardon.card_move_log(card_id, from_kind, to_kind, source)
  values (p_id, case p_to when 'done' then 'plan' else 'done' end, p_to, p_source);
  return boardon._card_json(c);
end $$;

create or replace function boardon.delete_card(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  update boardon.card set deleted_at = now(), updated_at = now()
   where id = p_id and owner_id = boardon._require() and deleted_at is null;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
end $$;

-- 이월(02 ㉚): 고른 카드의 목표일을 오늘로, 기존 목표일·사유·횟수 기록
create or replace function boardon.carry_over(p_ids uuid[], p_reason text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); n int;
begin
  if coalesce(array_length(p_ids, 1), 0) = 0 then raise exception 'NOTHING_SELECTED' using errcode = '22023'; end if;
  insert into boardon.card_carry_log(card_id, old_date, new_date, reason)
  select id, target_date, boardon._today(), nullif(p_reason, '')
    from boardon.card where id = any(p_ids) and owner_id = me and kind = 'plan' and deleted_at is null
     and target_date < boardon._week_start(boardon._today());
  update boardon.card set target_date = boardon._today(), carry_count = carry_count + 1, updated_at = now()
   where id = any(p_ids) and owner_id = me and kind = 'plan' and deleted_at is null
     and target_date < boardon._week_start(boardon._today());
  get diagnostics n = row_count;
  return n;
end $$;

-- 이월 안내(02 ㉗): 지난 주까지의 미완료 계획
create or replace function boardon.carry_candidates() returns json
language sql stable security definer set search_path = '' as $$
  select case when exists (select 1 from boardon.carry_dismiss d where d.account_id = boardon._require()
                            and d.week_start = boardon._week_start(boardon._today())) then '[]'::json
  else (select coalesce(json_agg(boardon._card_json(c) order by c.target_date), '[]')
          from boardon.card c
         where c.owner_id = boardon._require() and c.kind = 'plan' and c.deleted_at is null
           and c.target_date < boardon._week_start(boardon._today())) end
$$;

create or replace function boardon.dismiss_carry() returns void
language sql volatile security definer set search_path = '' as $$
  insert into boardon.carry_dismiss values (boardon._require(), boardon._week_start(boardon._today()))
  on conflict do nothing
$$;

create or replace function boardon.add_card_link(p_card uuid, p_url text, p_jira_key text) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare l boardon.card_link;
begin
  if not exists (select 1 from boardon.card where id = p_card and owner_id = boardon._require()) then
    raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  insert into boardon.card_link(card_id, url, jira_key) values (p_card, nullif(p_url, ''), nullif(p_jira_key, ''))
  returning * into l;
  return row_to_json(l);
end $$;

create or replace function boardon.remove_card_link(p_link uuid) returns void
language sql volatile security definer set search_path = '' as $$
  delete from boardon.card_link l using boardon.card c
   where l.id = p_link and c.id = l.card_id and c.owner_id = boardon._require()
$$;

create or replace function boardon.set_view_mode(p_mode text) returns void
language sql volatile security definer set search_path = '' as $$
  update boardon.account set view_mode = p_mode where id = boardon._require()
$$;

create or replace function boardon.my_projects() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object('id', id, 'name', name) order by name), '[]')
    from boardon.user_project where account_id = boardon._require()
$$;

create or replace function boardon.add_project(p_name text) returns json
language sql volatile security definer set search_path = '' as $$
  insert into boardon.user_project(account_id, name) values (boardon._require(), btrim(p_name))
  on conflict (account_id, name) do update set name = excluded.name
  returning json_build_object('id', id, 'name', name)
$$;

-- 내 업무 구조(개인 우선, 없으면 팀 기본, 09 ④)
create or replace function boardon.my_structure() returns json
language sql stable security definer set search_path = '' as $$
  with p as (
    select sp.* from boardon.structure_profile sp
     where sp.account_id = boardon._require()
        or sp.team_id = boardon._team_of(boardon._require())
     order by (sp.account_id is not null) desc limit 1)
  select json_build_object('profile_id', p.id, 'personal', p.account_id is not null,
           'default_work_group', coalesce(p.default_work_group, 'plan_dev'),
           'fields', (select coalesce(json_agg(json_build_object('id', f.id, 'work_group', f.work_group,
                       'name', f.name, 'input_type', f.input_type, 'options', f.options, 'is_key', f.is_key)
                       order by f.work_group, f.sort_order), '[]')
                      from boardon.structure_field f where f.profile_id = p.id and f.deleted_at is null))
    from (select 1) one left join p on true
$$;

-- ───────── KPI ─────────
-- KPI 열람(08 ②): 담당자 — 본인 개인 + 소속 팀·본부·전사 / 직책자 — 본인 조직 + 상위 + 관리 하위 / 관리자 전체
create or replace function boardon._can_view_task(acc uuid, t boardon.kpi_task) returns boolean
language sql stable set search_path = '' as $$
  select case
    when boardon._role(acc) in ('admin','ceo') then true
    when t.level = 'company' then true
    when t.level = 'division' then boardon._division_of(acc) = t.org_unit_id
    when t.level = 'team' then boardon._team_of(acc) = t.org_unit_id
         or (boardon._role(acc) = 'division_head' and boardon._division_of_org(t.org_unit_id) = boardon._division_of(acc))
    when t.level = 'personal' then t.account_id = acc
         or (boardon._role(acc) = 'team_lead' and boardon._team_of(t.account_id) = boardon._team_of(acc))
         or (boardon._role(acc) = 'division_head' and boardon._division_of(t.account_id) = boardon._division_of(acc))
    else false end
$$;

-- 과제 내용 수정 권한: 개인=본인, 팀=그 팀 팀장, 본부=그 본부장, 전사=대표, 관리자 전체(13 은 '본인만' — DESIGN §5)
create or replace function boardon._can_edit_task(acc uuid, lvl text, acc_owner uuid, org uuid) returns boolean
language sql stable set search_path = '' as $$
  select boardon._role(acc) = 'admin' or case lvl
    when 'personal' then acc_owner = acc
    when 'team'     then boardon._role(acc) = 'team_lead'     and boardon._team_of(acc) = org
    when 'division' then boardon._role(acc) = 'division_head' and boardon._division_of(acc) = org
    when 'company'  then boardon._role(acc) = 'ceo'
    else false end
$$;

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

-- 레벨·대상별 과제 목록. 볼 수 없는 하위 과제는 건수만(08 ⑱㉔)
create or replace function boardon.list_tasks(p_level text, p_owner uuid, p_year int) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(
           case when boardon._can_view_task(boardon._require(), k) then boardon._task_json(k)
                else json_build_object('id', k.id, 'level', k.level, 'hidden', true, 'parent_id', k.parent_id) end
           order by k.seq), '[]')
    from boardon.kpi_task k
   where k.level = p_level and k.year = p_year
     and (p_owner is null or k.account_id = p_owner or k.org_unit_id = p_owner)
$$;

-- 본인 KPI 과제(카드 과제 선택지·MCP list_my_tasks)
create or replace function boardon.my_tasks(p_year int default null) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(boardon._task_json(k) order by k.seq), '[]')
    from boardon.kpi_task k
   where k.year = coalesce(p_year, extract(year from boardon._today())::int)
     and boardon._is_my_task(boardon._require(), k.id)
$$;

create or replace function boardon.save_task(p_id uuid, p json) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); k boardon.kpi_task; lvl text; own uuid; org uuid; i json; n int := 0;
begin
  if coalesce(btrim(p->>'name'), '') = '' then raise exception 'NAME_REQUIRED' using errcode = '22023'; end if;
  if p_id is null then
    lvl := p->>'level'; own := nullif(p->>'account_id', '')::uuid; org := nullif(p->>'org_unit_id', '')::uuid;
  else
    select level, account_id, org_unit_id into lvl, own, org from boardon.kpi_task where id = p_id;
  end if;
  if not boardon._can_edit_task(me, lvl, own, org) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;

  if p_id is null then
    insert into boardon.kpi_task(level, account_id, org_unit_id, year, seq, task_type, name, weight,
      sub_weights, target, amount_target, basis, parent_id)
    values (lvl, own, org, (p->>'year')::int,
      coalesce((p->>'seq')::int, (select coalesce(max(seq), 0) + 1 from boardon.kpi_task
               where level = lvl and year = (p->>'year')::int
                 and coalesce(account_id, org_unit_id) = coalesce(own, org))),
      p->>'task_type', btrim(p->>'name'), (p->>'weight')::numeric, (p->'sub_weights')::jsonb,
      p->>'target', p->>'amount_target', p->>'basis', nullif(p->>'parent_id', '')::uuid)
    returning * into k;
  else
    update boardon.kpi_task set task_type = p->>'task_type', name = btrim(p->>'name'),
      weight = (p->>'weight')::numeric, sub_weights = (p->'sub_weights')::jsonb, target = p->>'target',
      amount_target = p->>'amount_target', basis = p->>'basis', updated_at = now(),
      ai_updated_at = case when boardon._channel() = 'mcp' then now() else ai_updated_at end
    where id = p_id returning * into k;
  end if;

  if p::jsonb ? 'action_items' then
    delete from boardon.kpi_action_item where task_id = k.id
      and id not in (select (x->>'id')::uuid from json_array_elements(p->'action_items') x where x->>'id' is not null);
    for i in select * from json_array_elements(p->'action_items') loop
      n := n + 1;
      if i->>'id' is null then
        insert into boardon.kpi_action_item(task_id, text, sort_order) values (k.id, i->>'text', n);
      else
        update boardon.kpi_action_item set text = i->>'text', sort_order = n where id = (i->>'id')::uuid and task_id = k.id;
      end if;
    end loop;
  end if;
  return boardon._task_json(k);
end $$;

-- 연결된 카드나 하위 과제가 있으면 삭제 불가(08 케이스)
create or replace function boardon.delete_task(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare k boardon.kpi_task;
begin
  select * into k from boardon.kpi_task where id = p_id;
  if not boardon._can_edit_task(boardon._require(), k.level, k.account_id, k.org_unit_id) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if exists (select 1 from boardon.card where task_id = p_id)
     or exists (select 1 from boardon.kpi_task where parent_id = p_id) then
    raise exception 'TASK_IN_USE' using errcode = '23503';
  end if;
  delete from boardon.kpi_task where id = p_id;
end $$;

-- 상위 매핑 지정·변경: 본인 + 바로 위 직책자(전략과제·재무실적), 설정근거 갱신, 작성자 알림
create or replace function boardon.set_task_mapping(p_task uuid, p_parent uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); k boardon.kpi_task; par boardon.kpi_task; ok boolean; owner_acc uuid;
begin
  select * into k from boardon.kpi_task where id = p_task for update;
  if p_parent is not null then
    select * into par from boardon.kpi_task where id = p_parent;
    if par.level <> (case k.level when 'personal' then 'team' when 'team' then 'division' when 'division' then 'company' end) then
      raise exception 'BAD_PARENT_LEVEL' using errcode = '22023'; end if;
  end if;
  ok := boardon._can_edit_task(me, k.level, k.account_id, k.org_unit_id)
     or (k.task_type in ('strategy','finance') and case k.level
          when 'personal' then boardon._role(me) = 'team_lead' and boardon._team_of(me) = boardon._team_of(k.account_id)
          when 'team'     then boardon._role(me) = 'division_head' and boardon._division_of(me) = boardon._division_of_org(k.org_unit_id)
          when 'division' then boardon._role(me) = 'ceo'
          else false end);
  if not ok then raise exception 'FORBIDDEN' using errcode = '42501'; end if;

  update boardon.kpi_task set parent_id = p_parent, updated_at = now(),
    basis = case when p_parent is null then basis else
              coalesce(par.name, '') || ' (' || extract(year from boardon._today())::int || '년 과제 ' || par.seq || ')' end,
    ai_updated_at = case when boardon._channel() = 'mcp' then now() else ai_updated_at end
  where id = p_task returning * into k;

  owner_acc := case when k.level = 'personal' then k.account_id
                    else (select id from boardon.account where org_unit_id = k.org_unit_id
                            and role in ('team_lead','division_head','ceo') and is_active limit 1) end;
  if owner_acc is not null and owner_acc <> me then
    insert into boardon.notification(account_id, type, message, task_id)
    values (owner_acc, 'mapping_changed', '과제 ''' || k.name || '''의 상위 과제가 바뀌었습니다.', k.id);
  end if;
  return boardon._task_json(k);
end $$;

create or replace function boardon.my_notifications() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(row_to_json(n) order by n.created_at desc), '[]')
    from boardon.notification n where n.account_id = boardon._require()
$$;

-- ===== 004_weekly.sql =====
-- 보드온 PoC — 위클리(04 내·05 팀·06 본부·07 전사) 함수
-- 확정 체인(2026-12-09 결정):
--   팀 확정: 팀장만, 정리 시점 뒤. 팀장 수정 반영본을 스냅숏으로 남김
--   팀 확정 취소: 소속 본부 위클리가 확정된 동안은 막힘
--   본부 확정: 본부장만, 본부 안 모든 팀 확정 뒤(미확정 팀 있으면 막음). 본부장 본인 기록은 팀 단계 없이 바로
--   본부 확정 취소: 본부장 가능 — 전사 정리에서 바로 빠지고, 팀 확정 취소가 다시 가능
--   전사 정리: 확정 단계 없음, 확정된 본부만 자동 집계

-- ───────── 팀 위클리 기록(확정 전에는 카드에서 바로 계산) ─────────
create or replace function boardon._team_live(p_team uuid, ws date)
returns table(card_id uuid, author_id uuid, author_name text, section text, title text, detail jsonb,
              personal_task_id uuid, team_task_id uuid, division_task_id uuid, company_task_id uuid,
              post_close_changed boolean)
language sql stable set search_path = '' as $$
  with members as (
    select a.id, a.name from boardon.account a
     where a.org_unit_id = p_team and a.role in ('member','team_lead')),
  prev as (select confirmed_at from boardon.team_weekly where team_id = p_team and week_start = ws - 7),
  picked as (
    select c.*, 'done'::text sec from boardon.card c join members m on m.id = c.owner_id
     where c.deleted_at is null and c.weekly_include and c.kind = 'done' and c.done_date between ws and ws + 6
    union all
    select c.*, 'next' from boardon.card c join members m on m.id = c.owner_id
     where c.deleted_at is null and c.weekly_include and c.kind = 'plan' and c.target_date between ws and ws + 13
    union all  -- 지난 주 추가분: 지난 주 확정 뒤 새로 만들거나 한 일로 옮긴 지난 주 한 일(확정본에 없던 것)
    select c.*, 'late' from boardon.card c join members m on m.id = c.owner_id, prev
     where prev.confirmed_at is not null and c.deleted_at is null and c.weekly_include and c.kind = 'done'
       and c.done_date between ws - 7 and ws - 1
       and greatest(c.created_at, coalesce(c.moved_at, c.created_at)) > prev.confirmed_at
       and not exists (select 1 from boardon.team_weekly_item i
                        where i.team_id = p_team and i.week_start = ws - 7 and i.card_id = c.id))
  select p.id, p.owner_id, m.name, p.sec, p.title,
    jsonb_build_object('body', p.body, 'key_value', p.key_value, 'target_date', p.target_date,
      'done_date', p.done_date, 'status', p.status, 'carry_count', p.carry_count,
      'carry_log', (select coalesce(jsonb_agg(jsonb_build_object('old', g.old_date, 'new', g.new_date, 'reason', g.reason)
                     order by g.created_at), '[]') from boardon.card_carry_log g where g.card_id = p.id and g.is_carry),
      'links', (select coalesce(jsonb_agg(jsonb_build_object('url', l.url, 'jira_key', l.jira_key,
                  'jira_title', l.jira_title, 'jira_status', l.jira_status)), '[]')
                  from boardon.card_link l where l.card_id = p.id),
      -- 기록 경위: 종류만(기록 시각·메일 원문 링크는 넣지 않음, 05 ⑯)
      'creation_method', p.creation_method, 'source_type', p.source_type),
    tp.personal_id, tp.team_id, tp.division_id, tp.company_id,
    boardon._is_closed(ws) and p.updated_at > boardon._close_at(ws)
  from picked p join members m on m.id = p.owner_id
  left join lateral boardon._task_path(p.task_id) tp on true
$$;

create or replace function boardon._ensure_team_weekly(p_team uuid, ws date) returns void
language sql volatile set search_path = '' as $$
  insert into boardon.team_weekly(team_id, week_start) values (p_team, ws) on conflict do nothing
$$;

create or replace function boardon._division_confirmed(p_div uuid, ws date) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select confirmed_at is not null from boardon.division_weekly
                    where division_id = p_div and week_start = ws), false)
$$;

-- 팀 위클리 조회. 담당자는 동료 항목 정리 내용까지만(상세·건수 없음)
create or replace function boardon.get_team_weekly(p_team uuid, p_week date) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require(); tw boardon.team_weekly; v_detail boolean; items json; ws date := boardon._week_start(p_week);
begin
  if not boardon._can_view_team(me, p_team) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  v_detail := boardon._can_view_team_detail(me, p_team);
  select * into tw from boardon.team_weekly where team_id = p_team and week_start = ws;

  if tw.confirmed_at is not null then
    select json_agg(json_build_object('id', i.id, 'card_id', i.card_id, 'author', a.name, 'section', i.section,
             'title', i.title, 'original_title', i.original_title, 'excluded', i.excluded,
             'team_task_id', i.team_task_id, 'post_close_changed', i.post_close_changed,
             'detail', case when v_detail then i.detail end))
      into items from boardon.team_weekly_item i join boardon.account a on a.id = i.author_id
     where i.team_id = p_team and i.week_start = ws and (v_detail or not i.excluded);
  else
    select json_agg(json_build_object('card_id', l.card_id, 'author', l.author_name, 'section', l.section,
             'title', coalesce(e.edited_text, l.title),
             'original_title', case when e.edited_text is not null then l.title end,
             'excluded', coalesce(e.excluded, false),
             'team_task_id', case when e.moved_task = 'etc' then null
                                  when e.moved_task is not null then e.moved_task::uuid else l.team_task_id end,
             'post_close_changed', l.post_close_changed,
             'detail', case when v_detail then l.detail end))
      into items from boardon._team_live(p_team, ws) l
      left join boardon.team_weekly_edit e on e.team_id = p_team and e.week_start = ws
           and e.card_id = l.card_id and e.section = case l.section when 'late' then 'done' else l.section end
     where v_detail or not coalesce(e.excluded, false);
  end if;

  return json_build_object(
    'team_id', p_team, 'week_start', ws,
    'state', case when tw.confirmed_at is not null then 'confirmed'
                  when boardon._is_closed(ws) then 'closed' else 'open' end,
    'close_at', boardon._close_at(ws),
    'confirmed_at', tw.confirmed_at,
    'confirmed_by', (select name from boardon.account where id = tw.confirmed_by),
    'division_confirmed', boardon._division_confirmed(boardon._division_of_org(p_team), ws),
    'summary', tw.summary, 'summary_original', case when v_detail then tw.summary_original end,
    'summary_status', coalesce(tw.summary_status, 'none'),
    'can_edit', boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team,
    'show_detail', v_detail,
    'items', coalesce(items, '[]'));
end $$;

-- 팀장 수정(확정 전): 문장 고치기·과제 옮기기·빼기
create or replace function boardon.edit_team_item(p_team uuid, p_week date, p_card uuid, p_section text,
  p_text text, p_moved_task text, p_excluded boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  if exists (select 1 from boardon.team_weekly where team_id = p_team and week_start = ws and confirmed_at is not null) then
    raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
  insert into boardon.team_weekly_edit(team_id, week_start, card_id, section, edited_text, moved_task, excluded, edited_by)
  values (p_team, ws, p_card, p_section, nullif(p_text, ''), nullif(p_moved_task, ''), coalesce(p_excluded, false), me)
  on conflict (team_id, week_start, card_id, section) do update
    set edited_text = excluded.edited_text, moved_task = excluded.moved_task,
        excluded = excluded.excluded, edited_by = me, edited_at = now();
end $$;

-- 요약 문장 고치기(팀장, 확정 전)
create or replace function boardon.edit_team_summary(p_team uuid, p_week date, p_summary json) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  update boardon.team_weekly set summary = p_summary::jsonb
   where team_id = p_team and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

create or replace function boardon.confirm_team_weekly(p_team uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if not boardon._is_closed(ws) then raise exception 'NOT_CLOSED_YET' using errcode = '55000'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  perform 1 from boardon.team_weekly where team_id = p_team and week_start = ws for update;
  if exists (select 1 from boardon.team_weekly where team_id = p_team and week_start = ws and confirmed_at is not null) then
    raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;

  insert into boardon.team_weekly_item(team_id, week_start, card_id, author_id, section, title, original_title,
    excluded, detail, personal_task_id, team_task_id, division_task_id, company_task_id, post_close_changed)
  select p_team, ws, l.card_id, l.author_id, l.section, coalesce(e.edited_text, l.title),
    case when e.edited_text is not null then l.title end, coalesce(e.excluded, false), l.detail,
    l.personal_task_id,
    case when e.moved_task = 'etc' then null when e.moved_task is not null then e.moved_task::uuid else l.team_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select division_id from boardon._task_path(e.moved_task::uuid)) else l.division_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select company_id from boardon._task_path(e.moved_task::uuid)) else l.company_task_id end,
    l.post_close_changed
  from boardon._team_live(p_team, ws) l
  left join boardon.team_weekly_edit e on e.team_id = p_team and e.week_start = ws
       and e.card_id = l.card_id and e.section = case l.section when 'late' then 'done' else l.section end;

  update boardon.team_weekly set confirmed_at = now(), confirmed_by = me where team_id = p_team and week_start = ws;
  return boardon.get_team_weekly(p_team, ws);
end $$;

create or replace function boardon.unconfirm_team_weekly(p_team uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if boardon._division_confirmed(boardon._division_of_org(p_team), ws) then
    raise exception 'DIVISION_CONFIRMED' using errcode = '55000',
      hint = '본부 위클리가 확정돼 있어 취소할 수 없습니다. 본부장이 본부 확정을 취소하면 다시 할 수 있습니다.';
  end if;
  delete from boardon.team_weekly_item where team_id = p_team and week_start = ws;
  update boardon.team_weekly set confirmed_at = null, confirmed_by = null where team_id = p_team and week_start = ws;
  return boardon.get_team_weekly(p_team, ws);
end $$;

-- ───────── 본부 위클리 ─────────
-- 재료: 확정된 팀 스냅숏(뺀 항목 제외) + 본부장 본인 카드(본부 과제에 바로)
create or replace function boardon._division_live(p_div uuid, ws date)
returns table(item_ref uuid, team_id uuid, team_name text, section text, title text,
              division_task_id uuid, company_task_id uuid)
language sql stable set search_path = '' as $$
  select i.id, i.team_id, o.name, i.section, i.title, i.division_task_id, i.company_task_id
    from boardon.team_weekly_item i
    join boardon.team_weekly tw on tw.team_id = i.team_id and tw.week_start = i.week_start and tw.confirmed_at is not null
    join boardon.org_unit o on o.id = i.team_id
   where o.parent_id = p_div and i.week_start = ws and not i.excluded
  union all
  select c.id, null, '본부장', case when c.kind = 'done' then 'done' else 'next' end, c.title,
         tp.division_id, tp.company_id
    from boardon.card c
    join boardon.account a on a.id = c.owner_id and a.role = 'division_head' and a.org_unit_id = p_div
    left join lateral boardon._task_path(c.task_id) tp on true
   where c.deleted_at is null and c.weekly_include
     and ((c.kind = 'done' and c.done_date between ws and ws + 6)
       or (c.kind = 'plan' and c.target_date between ws and ws + 13))
$$;

create or replace function boardon.get_division_weekly(p_div uuid, p_week date) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); dw boardon.division_weekly;
        items json; teams json; is_head boolean;
begin
  if not boardon._can_view_division(me, p_div) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  is_head := boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div;
  select * into dw from boardon.division_weekly where division_id = p_div and week_start = ws;

  select json_agg(json_build_object('team_id', o.id, 'name', o.name, 'confirmed_at', tw.confirmed_at) order by o.sort_order)
    into teams from boardon.org_unit o
    left join boardon.team_weekly tw on tw.team_id = o.id and tw.week_start = ws
   where o.parent_id = p_div and o.level = 'team';

  if dw.confirmed_at is not null then
    select json_agg(json_build_object('item_ref', i.item_ref, 'team_id', i.team_id, 'section', i.section,
             'title', i.title, 'original_title', i.original_title, 'excluded', i.excluded,
             'division_task_id', i.division_task_id))
      into items from boardon.division_weekly_item i
     where i.division_id = p_div and i.week_start = ws and (is_head or not i.excluded);
  else
    select json_agg(json_build_object('item_ref', l.item_ref, 'team_id', l.team_id, 'team_name', l.team_name,
             'section', l.section, 'title', coalesce(e.edited_text, l.title),
             'original_title', case when e.edited_text is not null then l.title end,
             'excluded', coalesce(e.excluded, false),
             'division_task_id', case when e.moved_task = 'etc' then null
                                      when e.moved_task is not null then e.moved_task::uuid else l.division_task_id end))
      into items from boardon._division_live(p_div, ws) l
      left join boardon.division_weekly_edit e on e.division_id = p_div and e.week_start = ws and e.item_ref = l.item_ref
     where is_head or not coalesce(e.excluded, false);
  end if;

  return json_build_object('division_id', p_div, 'week_start', ws,
    'state', case when dw.confirmed_at is not null then 'confirmed'
                  when exists (select 1 from json_array_elements(coalesce(teams, '[]')) t where t->>'confirmed_at' is null)
                  then 'teams_pending' else 'ready' end,
    'teams', coalesce(teams, '[]'), 'confirmed_at', dw.confirmed_at,
    'confirmed_by', (select name from boardon.account where id = dw.confirmed_by),
    'summary', dw.summary, 'summary_original', case when is_head then dw.summary_original end,
    'summary_status', coalesce(dw.summary_status, 'none'),
    'can_edit', is_head, 'my_team_id', boardon._team_of(me),
    'items', coalesce(items, '[]'));
end $$;

create or replace function boardon.edit_division_item(p_div uuid, p_week date, p_ref uuid,
  p_text text, p_moved_task text, p_excluded boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  if boardon._division_confirmed(p_div, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
  insert into boardon.division_weekly_edit(division_id, week_start, item_ref, edited_text, moved_task, excluded, edited_by)
  values (p_div, ws, p_ref, nullif(p_text, ''), nullif(p_moved_task, ''), coalesce(p_excluded, false), me)
  on conflict (division_id, week_start, item_ref) do update
    set edited_text = excluded.edited_text, moved_task = excluded.moved_task,
        excluded = excluded.excluded, edited_by = me, edited_at = now();
end $$;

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

create or replace function boardon.confirm_division_weekly(p_div uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if exists (select 1 from boardon.org_unit o
              left join boardon.team_weekly tw on tw.team_id = o.id and tw.week_start = ws
             where o.parent_id = p_div and o.level = 'team' and tw.confirmed_at is null) then
    raise exception 'TEAMS_NOT_CONFIRMED' using errcode = '55000';   -- 미확정 팀이 있으면 막음(2026-12-09)
  end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  perform 1 from boardon.division_weekly where division_id = p_div and week_start = ws for update;
  if boardon._division_confirmed(p_div, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;

  insert into boardon.division_weekly_item(division_id, week_start, item_ref, team_id, section, title,
    original_title, excluded, division_task_id, company_task_id)
  select p_div, ws, l.item_ref, l.team_id, l.section, coalesce(e.edited_text, l.title),
    case when e.edited_text is not null then l.title end, coalesce(e.excluded, false),
    case when e.moved_task = 'etc' then null when e.moved_task is not null then e.moved_task::uuid else l.division_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select company_id from boardon._task_path(e.moved_task::uuid)) else l.company_task_id end
  from boardon._division_live(p_div, ws) l
  left join boardon.division_weekly_edit e on e.division_id = p_div and e.week_start = ws and e.item_ref = l.item_ref;

  update boardon.division_weekly set confirmed_at = now(), confirmed_by = me where division_id = p_div and week_start = ws;
  return boardon.get_division_weekly(p_div, ws);
end $$;

-- 본부장 확정 취소 — 전사 정리에서 바로 빠짐(스냅숏 삭제), 팀 확정 취소가 다시 가능
create or replace function boardon.unconfirm_division_weekly(p_div uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  delete from boardon.division_weekly_item where division_id = p_div and week_start = ws;
  update boardon.division_weekly set confirmed_at = null, confirmed_by = null where division_id = p_div and week_start = ws;
  return boardon.get_division_weekly(p_div, ws);
end $$;

-- ───────── 전사 정리 — 전 직원 조회, 확정된 본부만 ─────────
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

-- ───────── 내 위클리(04) — 본인 것만 ─────────
create or replace function boardon.get_my_weekly(p_week date) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); t uuid := boardon._team_of(me);
begin
  return json_build_object('week_start', ws,
    'state', case when exists (select 1 from boardon.team_weekly where team_id = t and week_start = ws and confirmed_at is not null)
                  then 'confirmed' when boardon._is_closed(ws) then 'closed' else 'open' end,
    'close_at', boardon._close_at(ws),
    -- 팀원·팀장은 팀 위클리와 같은 계산(지난 주 추가분 포함), 본부장·대표는 본인 카드에서 바로
    'items', case when t is not null then
               (select coalesce(json_agg(json_build_object('card_id', l.card_id, 'section', l.section, 'title', l.title,
                   'task_id', (select c.task_id from boardon.card c where c.id = l.card_id),
                   'target_date', l.detail->>'target_date', 'carry_count', l.detail->'carry_count')), '[]')
                  from boardon._team_live(t, ws) l where l.author_id = me)
             else
               (select coalesce(json_agg(json_build_object('card_id', c.id,
                   'section', case c.kind when 'done' then 'done' else 'next' end, 'title', c.title,
                   'task_id', c.task_id, 'target_date', c.target_date, 'carry_count', c.carry_count)), '[]')
                  from boardon.card c
                 where c.owner_id = me and c.deleted_at is null and c.weekly_include
                   and ((c.kind = 'done' and c.done_date between ws and ws + 6)
                     or (c.kind = 'plan' and c.target_date between ws and ws + 13)))
             end,
    'summary', (select json_build_object('text', s.summary, 'uploaded_at', s.uploaded_at)
                  from boardon.my_weekly_summary s where s.account_id = me and s.week_start = ws and s.is_current));
end $$;

-- ===== 005_ai_mcp.sql =====
-- 보드온 PoC — 위클리 AI 요약 작업(시연 PC 연결 프로그램) · MCP 연결 키 · MCP 전용 함수

-- ───────── 위클리 AI 요약 요청(05 ⑨·06·07) ─────────
-- 시연 한정: 누가 요청하든 시연용 PC 한 대의 연결 프로그램이 받아 그 PC의 CLI 계정으로 만든다.
-- 다시 만들기는 직책자가 고친 요약을 덮어쓴다(2026-12-09).
create or replace function boardon.request_summary(p_scope text, p_org uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); inp json; jid uuid;
begin
  if p_scope = 'team' then
    if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_org) then
      raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    perform boardon._ensure_team_weekly(p_org, ws);
    if exists (select 1 from boardon.team_weekly where team_id = p_org and week_start = ws and confirmed_at is not null) then
      raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
    inp := boardon.get_team_weekly(p_org, ws);
    update boardon.team_weekly set summary_status = 'pending' where team_id = p_org and week_start = ws;
  elsif p_scope = 'division' then
    if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_org) then
      raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    insert into boardon.division_weekly(division_id, week_start) values (p_org, ws) on conflict do nothing;
    if boardon._division_confirmed(p_org, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
    inp := boardon.get_division_weekly(p_org, ws);
    update boardon.division_weekly set summary_status = 'pending' where division_id = p_org and week_start = ws;
  elsif p_scope = 'company' then
    -- 전사 정리 요약 요청 주체: 기획서에 없음 — 임시로 대표·관리자(DESIGN §5)
    if boardon._role(me) not in ('ceo','admin') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    insert into boardon.company_weekly(week_start) values (ws) on conflict do nothing;
    inp := boardon.get_company_weekly(ws);
    update boardon.company_weekly set summary_status = 'pending' where week_start = ws;
  else
    raise exception 'BAD_SCOPE' using errcode = '22023';
  end if;
  insert into boardon.ai_job(scope, org_unit_id, week_start, requested_by, input)
  values (p_scope, p_org, ws, me, inp::jsonb) returning id into jid;
  return json_build_object('job_id', jid);
end $$;

-- 연결 프로그램 확인(헤더 x-boardon-connector)
create or replace function boardon._connector() returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v uuid;
begin
  update boardon.connector set last_seen_at = now()
   where token_hash = boardon._sha(boardon._hdr('x-boardon-connector')) and revoked_at is null
  returning id into v;
  if v is null then raise exception 'CONNECTOR_AUTH' using errcode = '28000'; end if;
  return v;
end $$;

-- 연결 프로그램이 다음 작업 하나를 가져감
create or replace function boardon.connector_claim_job() returns json
language plpgsql volatile security definer set search_path = '' as $$
declare j boardon.ai_job;
begin
  perform boardon._connector();
  update boardon.ai_job set state = 'running', claimed_at = now()
   where id = (select id from boardon.ai_job where state = 'queued' order by created_at limit 1 for update skip locked)
  returning * into j;
  if j.id is null then return null; end if;
  return row_to_json(j);
end $$;

-- 결과 돌려주기. 실패면 p_error. 성공이면 summary/summary_original 을 새 요약으로 덮어씀
create or replace function boardon.connector_finish_job(p_job uuid, p_output json, p_error text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare j boardon.ai_job; st text := case when p_error is null then 'done' else 'failed' end;
begin
  perform boardon._connector();
  update boardon.ai_job set state = st, output = p_output::jsonb, error = p_error, finished_at = now()
   where id = p_job and state = 'running' returning * into j;
  if j.id is null then return; end if;
  if j.scope = 'team' then
    update boardon.team_weekly set summary_status = st, summary_at = now(),
      summary = case when st = 'done' then p_output::jsonb else summary end,
      summary_original = case when st = 'done' then p_output::jsonb else summary_original end
     where team_id = j.org_unit_id and week_start = j.week_start and confirmed_at is null;
  elsif j.scope = 'division' then
    update boardon.division_weekly set summary_status = st, summary_at = now(),
      summary = case when st = 'done' then p_output::jsonb else summary end,
      summary_original = case when st = 'done' then p_output::jsonb else summary_original end
     where division_id = j.org_unit_id and week_start = j.week_start and confirmed_at is null;
  else
    update boardon.company_weekly set summary_status = st, summary_at = now(),
      summary = case when st = 'done' then p_output::jsonb else summary end
     where week_start = j.week_start;
  end if;
end $$;

-- 시연 PC가 꺼져 있으면 요청이 쌓이기만 한다 → 2분 넘게 아무도 안 가져간 작업은 실패로(시연 PC 꺼짐 케이스)
create or replace function boardon.expire_stale_jobs() returns int
language plpgsql volatile security definer set search_path = '' as $$
declare j record; n int := 0;
begin
  for j in update boardon.ai_job set state = 'failed', error = 'connector_offline', finished_at = now()
            where state = 'queued' and created_at < now() - interval '2 minutes' returning * loop
    n := n + 1;
    if j.scope = 'team' then
      update boardon.team_weekly set summary_status = 'failed' where team_id = j.org_unit_id and week_start = j.week_start;
    elsif j.scope = 'division' then
      update boardon.division_weekly set summary_status = 'failed' where division_id = j.org_unit_id and week_start = j.week_start;
    else
      update boardon.company_weekly set summary_status = 'failed' where week_start = j.week_start;
    end if;
  end loop;
  return n;
end $$;

-- ───────── MCP 연결 키(11) ─────────
create or replace function boardon.issue_mcp_key() returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); k text;
begin
  if boardon._channel() <> 'web' then raise exception 'WEB_ONLY' using errcode = '42501'; end if;
  update boardon.mcp_key set revoked_at = now() where account_id = me and revoked_at is null;  -- 재발급: 이전 키 즉시 무효
  k := 'swb_' || boardon._token();
  insert into boardon.mcp_key(account_id, key_hash, last4) values (me, boardon._sha(k), right(k, 4));
  return json_build_object('key', k, 'last4', right(k, 4));   -- 전체 키는 이 응답에서 한 번만
end $$;

create or replace function boardon.revoke_mcp_key() returns void
language sql volatile security definer set search_path = '' as $$
  update boardon.mcp_key set revoked_at = now() where account_id = boardon._require() and revoked_at is null
$$;

create or replace function boardon.my_mcp_status() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'key', (select json_build_object('last4', last4, 'issued_at', issued_at) from boardon.mcp_key
             where account_id = boardon._require() and revoked_at is null),
    'uploads', (select coalesce(json_agg(json_build_object('at', created_at, 'tool', tool, 'counts', counts,
                  'sources', sources) order by created_at desc), '[]')
                  from boardon.mcp_upload_log where account_id = boardon._require()
                   and created_at > now() - interval '30 days'))
$$;

create or replace function boardon._log_upload(p_tool text, p_counts json, p_sources json) returns void
language sql volatile set search_path = '' as $$
  insert into boardon.mcp_upload_log(account_id, tool, counts, sources)
  values (boardon.me(), p_tool, p_counts::jsonb, p_sources::jsonb)
$$;

-- ───────── MCP 도구 add_card(11 ④) ─────────
-- 중복(같은 출처 원문 + 같은 구분)이면 만들지 않고 기존 카드를 알려 준다.
-- Jira 완료가 연결된 계획 카드를 가리키면 그 카드를 한 일로 옮긴다(이동 기록 'AI에서 올림').
create or replace function boardon.mcp_add_card(p json) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); dup boardon.card; plan boardon.card; c json; jira text := p->>'jira_key';
begin
  if jira is not null and p->>'kind' = 'done' then
    select c2.* into plan from boardon.card c2 join boardon.card_link l on l.card_id = c2.id
     where c2.owner_id = me and c2.deleted_at is null and l.jira_key = jira
     order by (c2.kind = 'plan') desc limit 1;
    if plan.id is not null then
      if plan.kind = 'done' then
        return json_build_object('result', 'duplicate', 'card', boardon._card_json(plan));
      end if;
      c := boardon.move_card(plan.id, 'done', 'AI에서 올림');
      perform boardon._log_upload('add_card', json_build_object('done', 1), json_build_object('jira', 1));
      return json_build_object('result', 'moved_plan', 'card', c);
    end if;
  end if;

  if p->'source'->>'url' is not null then
    select * into dup from boardon.card
     where owner_id = me and deleted_at is null and source_url = p->'source'->>'url' and kind = p->>'kind' limit 1;
    if dup.id is not null then
      return json_build_object('result', 'duplicate', 'card', boardon._card_json(dup));
    end if;
  end if;

  c := boardon.save_card(null, (p::jsonb || jsonb_build_object('creation_method', 'mcp',
         'work_group', coalesce(p->>'work_group',
            (boardon.my_structure())->>'default_work_group')))::json);
  if jira is not null then
    insert into boardon.card_link(card_id, jira_key, jira_title, jira_status, jira_received_at)
    values ((c->>'id')::uuid, jira, p->>'jira_title', p->>'jira_status', case when p::jsonb ? 'jira_status' then now() end);
  end if;
  perform boardon._log_upload('add_card', json_build_object(p->>'kind', 1),
                              json_build_object(coalesce(p->'source'->>'type', 'none'), 1));
  return json_build_object('result', 'created', 'card', c);
end $$;

create or replace function boardon.mcp_update_card(p_id uuid, p json) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare c json;
begin
  c := boardon.save_card(p_id, (coalesce((select boardon._card_json(x)::jsonb from boardon.card x
          where x.id = p_id and x.owner_id = boardon._require()), '{}'::jsonb) || p::jsonb)::json);
  perform boardon._log_upload('update_card', json_build_object('updated', 1), null);
  return c;
end $$;

-- Jira 제목·상태 올리기 — 기획서 도구 목록에 없음(DESIGN §5). 본인 카드의 링크만
create or replace function boardon.mcp_update_jira(p_jira_key text, p_title text, p_status text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  update boardon.card_link l set jira_title = p_title, jira_status = p_status, jira_received_at = now()
    from boardon.card c where c.id = l.card_id and c.owner_id = boardon._require() and l.jira_key = p_jira_key;
  get diagnostics n = row_count;
  return n;
end $$;

-- 내 위클리 요약 올리기(save_weekly_summary, 검토안). 다시 올리면 이전 것은 이력
create or replace function boardon.mcp_save_weekly_summary(p_week date, p_text text) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  update boardon.my_weekly_summary set is_current = false where account_id = me and week_start = ws and is_current;
  insert into boardon.my_weekly_summary(account_id, week_start, summary) values (me, ws, p_text);
  perform boardon._log_upload('save_weekly_summary', json_build_object('summary', 1), null);
  return json_build_object('week_start', ws, 'saved', true);
end $$;

-- ───────── 사이트 안 AI 창 전달(018, 2026-12-10) ─────────
create or replace function boardon._chat_gc() returns void
language sql volatile set search_path = '' as $$
  delete from boardon.chat_relay where created_at < now() - interval '10 minutes'
$$;

-- 사이트: 내 PC 연결 상태(연결 프로그램이 20초 안에 다녀갔으면 연결됨)
create or replace function boardon.chat_status() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('online', coalesce(p.last_seen_at > now() - interval '20 seconds', false),
           'pc_name', p.pc_name, 'cli', p.cli, 'cli_ok', p.cli_ok, 'last_seen_at', p.last_seen_at)
    from (select 1) one left join boardon.pc_link p on p.account_id = boardon._require()
$$;

-- 사이트: 말 보내기
create or replace function boardon.chat_send(p_conv uuid, p_text text) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require();
begin
  if p_text is null or btrim(p_text) = '' then raise exception 'TEXT_REQUIRED' using errcode = '22023'; end if;
  if length(p_text) > 8000 then raise exception 'TEXT_TOO_LONG' using errcode = '22023'; end if;
  if not coalesce((select last_seen_at > now() - interval '20 seconds' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OFFLINE' using errcode = 'P0001';
  end if;
  perform boardon._chat_gc();
  insert into boardon.chat_relay(account_id, conv, direction, body) values (me, p_conv, 'to_pc', p_text);
  return json_build_object('sent', true);
end $$;

-- 사이트: 이 창의 답 받아 가기 — 받은 것은 바로 지운다
create or replace function boardon.chat_poll(p_conv uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json;
begin
  with d as (delete from boardon.chat_relay where account_id = me and conv = p_conv and direction = 'to_web' returning id, kind, body)
  select coalesce(json_agg(json_build_object('kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

-- 연결 프로그램: 살아 있음 알리기 + 보낸 말 가져가기 — 가져간 것은 바로 지운다
create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json;
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  insert into boardon.pc_link(account_id, pc_name, cli, cli_ok, last_seen_at) values (me, left(p_pc_name, 60), p_cli, p_cli_ok, now())
  on conflict (account_id) do update set pc_name = excluded.pc_name, cli = excluded.cli, cli_ok = excluded.cli_ok, last_seen_at = now();
  with d as (delete from boardon.chat_relay where account_id = me and direction = 'to_pc' returning id, conv, body)
  select coalesce(json_agg(json_build_object('conv', conv, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

-- 연결 프로그램: 답 보내기(kind: text 답 · working 진행 표시 · error 실패 안내)
create or replace function boardon.pc_reply(p_conv uuid, p_kind text, p_text text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require();
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  insert into boardon.chat_relay(account_id, conv, direction, kind, body) values (me, p_conv, 'to_web', p_kind, left(coalesce(p_text, ''), 20000));
end $$;

-- 연결 프로그램: 끌 때 연결 끊김 알리기
create or replace function boardon.pc_bye() returns void
language sql volatile security definer set search_path = '' as $$
  update boardon.pc_link set last_seen_at = now() - interval '1 hour' where account_id = boardon._require()
$$;

-- ===== 009_grants.sql =====
-- 보드온 PoC — 권한 열기(마지막에 실행)
-- 원칙: 테이블은 아무에게도 열지 않는다(001 에서 RLS 켬·권한 회수). 밑줄 없는 함수만 anon 이 부를 수 있다.
-- 함수 안에서 세션·연결 키·연결 프로그램 토큰으로 사람을 확인하고 권한을 검사한다.

grant usage on schema boardon to anon, authenticated, service_role;

revoke execute on all functions in schema boardon from public, anon, authenticated;

do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'boardon' and left(p.proname, 1) <> '_'
  loop
    execute format('grant execute on function %s to anon, authenticated', f.sig);
  end loop;
end $$;

-- service_role(서버 전용 키)는 시드·점검용으로 전체 사용
grant all on all tables in schema boardon to service_role;
grant all on all sequences in schema boardon to service_role;
grant execute on all functions in schema boardon to service_role;

-- 새로 만드는 함수가 public 에 자동으로 열리지 않게
alter default privileges in schema boardon revoke execute on functions from public;

-- ===== 011_weekly_views.sql =====
-- 보드온 추가 011 — 위클리 화면용 조회 함수 (2026-12-09)
-- 1) visible_orgs(): 내가 볼 수 있는 본부·팀 목록(팀 고르기·본부 고르기용, 02 ① 메뉴 규칙)
-- 2) team_members(p_team): 팀원 목록(팀 위클리의 '기록 없음' 표시용)
-- 3) edit_team_summary: 요약이 아직 없던 주에도 직접 쓸 수 있게(팀 위클리 행이 없으면 만든다)
-- 실행: Supabase SQL Editor에서 이 파일 전체를 한 번 실행. 스키마 boardon 안에만 만든다(데이터 변경 없음)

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

-- ===== 900_seed_demo.sql =====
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

-- ===== 020_board_v13.sql =====
-- 보드온 추가 020 — 기획서 v1.7.0 · Front 1.3.0 맞춤 (2026-12-10)
-- 1) 한 일 → 계획 되돌리기(02 ⑦): 원래 목표일·상태로. 처음부터 한 일이던 카드는 그 날짜의 '예정' 계획으로
-- 2) 대표 데모 계정 이름 '임동찬'(01, 디자인 v2) — 로그인 버튼은 '대표이사 · 임동찬'
-- 스키마 boardon 안에서만 바꾼다. 여러 번 실행해도 결과가 같다.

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


-- 확인: 대표 계정 이름
select login_id, name, role from boardon.account where role = 'ceo';

-- ===== 022_web_only.sql =====
-- 보드온 추가 022 — 권한 보완 (2026-12-10, 정책 세션 전달 · Codex 코드 검사 반영)
-- 1) 관리자 본인 비활성화·역할 내리기를 DB에서 막음(SELF_LOCKOUT)
-- 2) 연결 키(x-boardon-key)로는 MCP 도구·연결 프로그램 함수만 — 관리자 기능 전체, 비밀번호 변경,
--    팀·본부 위클리 확정·확정 취소·항목·요약 수정, AI 요약 요청은 사이트 로그인(x-boardon-session)으로만(WEB_ONLY)
--    _channel()도 '세션 헤더가 있음'이 아니라 '유효한 세션'으로 판단(가짜 세션 헤더 + 연결 키 우회를 막음)
-- 스키마 boardon 안의 함수만 바꾼다. 여러 번 실행해도 결과가 같다.

-- 지금 요청이 유효한 사이트 로그인(세션)이면 그 계정, 아니면 null
create or replace function boardon._web_account() returns uuid
language sql stable security definer set search_path = '' as $$
  select a.id from boardon.session x join boardon.account a on a.id = x.account_id
   where x.token_hash = boardon._sha(boardon._hdr('x-boardon-session')) and x.expires_at > now() and a.is_active
$$;

-- 사이트 로그인으로만 — 연결 키로 오면 WEB_ONLY, 아무것도 없으면 AUTH_REQUIRED
create or replace function boardon._require_web() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := boardon._web_account();
begin
  if v is null then
    if boardon.me() is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
    raise exception 'WEB_ONLY' using errcode = '42501';
  end if;
  return v;
end $$;

-- 호출 경로: 'web' | 'mcp' — 유효한 세션일 때만 web
create or replace function boardon._channel() returns text
language sql stable security definer set search_path = '' as $$
  select case when boardon._web_account() is not null then 'web' else 'mcp' end
$$;

-- 관리자 기능 전체: 사이트 로그인 + 관리자
create or replace function boardon._require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := boardon._require_web();
begin
  if boardon._role(me) <> 'admin' then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return me;
end $$;

create or replace function boardon.admin_save_account(
  p_id uuid, p_login_id text, p_name text, p_role text, p_org uuid,
  p_active boolean default true, p_replace_lead boolean default false)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid; lvl text; need text; cur uuid; cur_name text; pw text; nid uuid;
begin
  me := boardon._require_admin();
  -- 022: 관리자 본인은 비활성화하거나 관리자가 아닌 역할로 바꾸지 못함(관리자가 없어지는 것을 막음)
  if p_id = me and (not p_active or p_role <> 'admin') then raise exception 'SELF_LOCKOUT' using errcode = '42501'; end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'NAME_REQUIRED' using errcode = '22023'; end if;
  if coalesce(btrim(p_login_id), '') = '' then raise exception 'LOGIN_ID_REQUIRED' using errcode = '22023'; end if;
  if exists (select 1 from boardon.account where login_id = btrim(p_login_id) and id is distinct from p_id) then
    raise exception 'LOGIN_ID_TAKEN' using errcode = '23505'; end if;

  -- 소속과 역할 맞춤: 담당자·팀장=팀, 본부장=본부, 대표=전사, 관리자=어디든(없어도 됨)
  select level into lvl from boardon.org_unit where id = p_org;
  need := case p_role when 'member' then 'team' when 'team_lead' then 'team'
                      when 'division_head' then 'division' when 'ceo' then 'company' else null end;
  if p_role not in ('member','team_lead','division_head','ceo','admin') then raise exception 'BAD_ROLE' using errcode = '22023'; end if;
  if need is not null and lvl is distinct from need then raise exception 'ROLE_ORG_MISMATCH' using errcode = '22023'; end if;

  -- 팀장은 팀마다, 본부장은 본부마다 한 명 — 있으면 확인 뒤 기존 사람을 담당자로(본부장은 팀이 없어 바꿀 수 없음)
  if p_role in ('team_lead','division_head') and p_active then
    select id, name into cur, cur_name from boardon.account
     where org_unit_id = p_org and role = p_role and is_active and id is distinct from p_id limit 1;
    if cur is not null then
      if not p_replace_lead or p_role = 'division_head' then
        raise exception 'LEAD_EXISTS' using errcode = '23505', hint = cur_name; end if;
      update boardon.account set role = 'member' where id = cur;
    end if;
  end if;

  if p_id is null then
    pw := substr(boardon._token(), 1, 10);
    insert into boardon.account(login_id, password_hash, name, role, org_unit_id, is_demo)
    values (btrim(p_login_id), extensions.crypt(pw, extensions.gen_salt('bf')), btrim(p_name), p_role, p_org, false)
    returning id into nid;
    return json_build_object('id', nid, 'initial_password', pw);
  end if;
  update boardon.account set login_id = btrim(p_login_id), name = btrim(p_name), role = p_role,
         org_unit_id = p_org, is_active = p_active where id = p_id;
  if not p_active then delete from boardon.session where account_id = p_id; end if;  -- 비활성화하면 바로 로그아웃
  return json_build_object('id', p_id);
end $$;

create or replace function boardon.change_password(p_current text, p_new text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); h text;
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  select password_hash into h from boardon.account where id = me;
  if h is null or h <> extensions.crypt(coalesce(p_current, ''), h) then
    raise exception 'WRONG_PASSWORD' using errcode = '28P01'; end if;
  if char_length(coalesce(p_new, '')) < 8 then
    raise exception 'PASSWORD_TOO_SHORT' using errcode = '22023'; end if;
  update boardon.account set password_hash = extensions.crypt(p_new, extensions.gen_salt('bf')) where id = me;
end $$;

create or replace function boardon.confirm_team_weekly(p_team uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if not boardon._is_closed(ws) then raise exception 'NOT_CLOSED_YET' using errcode = '55000'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  perform 1 from boardon.team_weekly where team_id = p_team and week_start = ws for update;
  if exists (select 1 from boardon.team_weekly where team_id = p_team and week_start = ws and confirmed_at is not null) then
    raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;

  insert into boardon.team_weekly_item(team_id, week_start, card_id, author_id, section, title, original_title,
    excluded, detail, personal_task_id, team_task_id, division_task_id, company_task_id, post_close_changed)
  select p_team, ws, l.card_id, l.author_id, l.section, coalesce(e.edited_text, l.title),
    case when e.edited_text is not null then l.title end, coalesce(e.excluded, false), l.detail,
    l.personal_task_id,
    case when e.moved_task = 'etc' then null when e.moved_task is not null then e.moved_task::uuid else l.team_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select division_id from boardon._task_path(e.moved_task::uuid)) else l.division_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select company_id from boardon._task_path(e.moved_task::uuid)) else l.company_task_id end,
    l.post_close_changed
  from boardon._team_live(p_team, ws) l
  left join boardon.team_weekly_edit e on e.team_id = p_team and e.week_start = ws
       and e.card_id = l.card_id and e.section = case l.section when 'late' then 'done' else l.section end;

  update boardon.team_weekly set confirmed_at = now(), confirmed_by = me where team_id = p_team and week_start = ws;
  return boardon.get_team_weekly(p_team, ws);
end $$;

create or replace function boardon.unconfirm_team_weekly(p_team uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if boardon._division_confirmed(boardon._division_of_org(p_team), ws) then
    raise exception 'DIVISION_CONFIRMED' using errcode = '55000',
      hint = '본부 위클리가 확정돼 있어 취소할 수 없습니다. 본부장이 본부 확정을 취소하면 다시 할 수 있습니다.';
  end if;
  delete from boardon.team_weekly_item where team_id = p_team and week_start = ws;
  update boardon.team_weekly set confirmed_at = null, confirmed_by = null where team_id = p_team and week_start = ws;
  return boardon.get_team_weekly(p_team, ws);
end $$;

create or replace function boardon.confirm_division_weekly(p_div uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if exists (select 1 from boardon.org_unit o
              left join boardon.team_weekly tw on tw.team_id = o.id and tw.week_start = ws
             where o.parent_id = p_div and o.level = 'team' and tw.confirmed_at is null) then
    raise exception 'TEAMS_NOT_CONFIRMED' using errcode = '55000';   -- 미확정 팀이 있으면 막음(2026-12-09)
  end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  perform 1 from boardon.division_weekly where division_id = p_div and week_start = ws for update;
  if boardon._division_confirmed(p_div, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;

  insert into boardon.division_weekly_item(division_id, week_start, item_ref, team_id, section, title,
    original_title, excluded, division_task_id, company_task_id)
  select p_div, ws, l.item_ref, l.team_id, l.section, coalesce(e.edited_text, l.title),
    case when e.edited_text is not null then l.title end, coalesce(e.excluded, false),
    case when e.moved_task = 'etc' then null when e.moved_task is not null then e.moved_task::uuid else l.division_task_id end,
    case when e.moved_task = 'etc' then null when e.moved_task is not null
         then (select company_id from boardon._task_path(e.moved_task::uuid)) else l.company_task_id end
  from boardon._division_live(p_div, ws) l
  left join boardon.division_weekly_edit e on e.division_id = p_div and e.week_start = ws and e.item_ref = l.item_ref;

  update boardon.division_weekly set confirmed_at = now(), confirmed_by = me where division_id = p_div and week_start = ws;
  return boardon.get_division_weekly(p_div, ws);
end $$;

create or replace function boardon.unconfirm_division_weekly(p_div uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  delete from boardon.division_weekly_item where division_id = p_div and week_start = ws;
  update boardon.division_weekly set confirmed_at = null, confirmed_by = null where division_id = p_div and week_start = ws;
  return boardon.get_division_weekly(p_div, ws);
end $$;

create or replace function boardon.edit_team_item(p_team uuid, p_week date, p_card uuid, p_section text,
  p_text text, p_moved_task text, p_excluded boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  if exists (select 1 from boardon.team_weekly where team_id = p_team and week_start = ws and confirmed_at is not null) then
    raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
  insert into boardon.team_weekly_edit(team_id, week_start, card_id, section, edited_text, moved_task, excluded, edited_by)
  values (p_team, ws, p_card, p_section, nullif(p_text, ''), nullif(p_moved_task, ''), coalesce(p_excluded, false), me)
  on conflict (team_id, week_start, card_id, section) do update
    set edited_text = excluded.edited_text, moved_task = excluded.moved_task,
        excluded = excluded.excluded, edited_by = me, edited_at = now();
end $$;

create or replace function boardon.edit_team_summary(p_team uuid, p_week date, p_summary json) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_team) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  perform boardon._ensure_team_weekly(p_team, ws);
  update boardon.team_weekly set summary = p_summary::jsonb
   where team_id = p_team and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

create or replace function boardon.edit_division_item(p_div uuid, p_week date, p_ref uuid,
  p_text text, p_moved_task text, p_excluded boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  if boardon._division_confirmed(p_div, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
  insert into boardon.division_weekly_edit(division_id, week_start, item_ref, edited_text, moved_task, excluded, edited_by)
  values (p_div, ws, p_ref, nullif(p_text, ''), nullif(p_moved_task, ''), coalesce(p_excluded, false), me)
  on conflict (division_id, week_start, item_ref) do update
    set edited_text = excluded.edited_text, moved_task = excluded.moved_task,
        excluded = excluded.excluded, edited_by = me, edited_at = now();
end $$;

create or replace function boardon.edit_division_summary(p_div uuid, p_week date, p_summary json) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week);
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_div) then
    raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into boardon.division_weekly(division_id, week_start) values (p_div, ws) on conflict do nothing;
  update boardon.division_weekly set summary = p_summary::jsonb
   where division_id = p_div and week_start = ws and confirmed_at is null;
  if not found then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
end $$;

create or replace function boardon.request_summary(p_scope text, p_org uuid, p_week date) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); ws date := boardon._week_start(p_week); inp json; jid uuid;
begin
  perform boardon._require_web();   -- 022: 사이트 로그인으로만
  if p_scope = 'team' then
    if not (boardon._role(me) = 'team_lead' and boardon._team_of(me) = p_org) then
      raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    perform boardon._ensure_team_weekly(p_org, ws);
    if exists (select 1 from boardon.team_weekly where team_id = p_org and week_start = ws and confirmed_at is not null) then
      raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
    inp := boardon.get_team_weekly(p_org, ws);
    update boardon.team_weekly set summary_status = 'pending' where team_id = p_org and week_start = ws;
  elsif p_scope = 'division' then
    if not (boardon._role(me) = 'division_head' and boardon._division_of(me) = p_org) then
      raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    insert into boardon.division_weekly(division_id, week_start) values (p_org, ws) on conflict do nothing;
    if boardon._division_confirmed(p_org, ws) then raise exception 'ALREADY_CONFIRMED' using errcode = '55000'; end if;
    inp := boardon.get_division_weekly(p_org, ws);
    update boardon.division_weekly set summary_status = 'pending' where division_id = p_org and week_start = ws;
  elsif p_scope = 'company' then
    -- 전사 정리 요약 요청 주체: 기획서에 없음 — 임시로 대표·관리자(DESIGN §5)
    if boardon._role(me) not in ('ceo','admin') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
    insert into boardon.company_weekly(week_start) values (ws) on conflict do nothing;
    inp := boardon.get_company_weekly(ws);
    update boardon.company_weekly set summary_status = 'pending' where week_start = ws;
  else
    raise exception 'BAD_SCOPE' using errcode = '22023';
  end if;
  insert into boardon.ai_job(scope, org_unit_id, week_start, requested_by, input)
  values (p_scope, p_org, ws, me, inp::jsonb) returning id into jid;
  return json_build_object('job_id', jid);
end $$;

-- 도우미 함수는 바깥에서 부르지 못하게(다른 함수 안에서만 씀)
revoke execute on function boardon._web_account(), boardon._require_web() from public, anon, authenticated;
grant execute on function boardon._web_account(), boardon._require_web() to service_role;


-- ===== 024_task_suggest.sql =====
-- 보드온 추가 024 — 과제 AI 추천(2026-12-11 기획자 결정, 정책 세션 전달)
-- 내 업무 보드의 미연결 카드를 내 PC 연결 프로그램 → 본인 계정 Claude Code로 보내 과제를 고르게 한다.
--   AI 창과 같은 전달 테이블(chat_relay)을 쓴다. 요청은 연결 프로그램이 가져가는 순간, 결과는 브라우저가 받아 가는 순간 지운다.
--   추천 결과는 따로 저장하지 않는다. 사용자가 카드마다 저장을 눌러야 카드에 반영된다(save_card).
--   AI에게 넘기는 것은 본인 카드의 제목·업무 내역과 본인 과제 목록(과제 이름·Action plan)뿐이다. 요청 글은 이 DB 함수가 만든다.
-- 연결 프로그램은 이 기능을 아는지 pc_pull의 p_caps로 알린다(이전 버전 연결 프로그램에는 추천 요청을 보내지 않음).
-- 스키마 boardon 안만 바꾼다. 여러 번 실행해도 결과가 같다.

alter table boardon.chat_relay drop constraint if exists chat_relay_kind_check;
alter table boardon.chat_relay add constraint chat_relay_kind_check
  check (kind in ('text','working','error','suggest'));
alter table boardon.pc_link add column if not exists caps text;

-- 사이트: 내 PC 연결 상태 + 연결 프로그램이 할 수 있는 일(caps)
create or replace function boardon.chat_status() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('online', coalesce(p.last_seen_at > now() - interval '20 seconds', false),
           'pc_name', p.pc_name, 'cli', p.cli, 'cli_ok', p.cli_ok, 'last_seen_at', p.last_seen_at,
           'caps', coalesce(p.caps, ''))
    from (select 1) one left join boardon.pc_link p on p.account_id = boardon._require()
$$;

-- 연결 프로그램: 살아 있음 알리기 + 할 일 가져가기. p_caps에 'suggest'가 있어야 추천 요청도 가져간다
drop function if exists boardon.pc_pull(text, text, boolean);
create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json; can_suggest boolean := coalesce(p_caps, '') like '%suggest%';
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  insert into boardon.pc_link(account_id, pc_name, cli, cli_ok, caps, last_seen_at)
  values (me, left(p_pc_name, 60), p_cli, p_cli_ok, left(p_caps, 200), now())
  on conflict (account_id) do update set pc_name = excluded.pc_name, cli = excluded.cli, cli_ok = excluded.cli_ok,
                                         caps = excluded.caps, last_seen_at = now();
  with d as (delete from boardon.chat_relay
              where account_id = me and direction = 'to_pc' and (kind = 'text' or can_suggest)
              returning id, conv, kind, body)
  select coalesce(json_agg(json_build_object('conv', conv, 'kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

-- 사이트: 미연결 카드의 과제 추천 요청 — 사이트 로그인으로만. 본인의 미연결 카드만, 최대 40건
create or replace function boardon.suggest_tasks(p_conv uuid, p_cards uuid[]) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require_web(); cards json; tasks json; n int; prompt text;
begin
  if not coalesce((select last_seen_at > now() - interval '20 seconds' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OFFLINE' using errcode = 'P0001'; end if;
  if not coalesce((select caps like '%suggest%' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OLD' using errcode = 'P0001'; end if;
  select count(*), coalesce(json_agg(json_build_object('card_id', c.id, 'title', c.title, 'body', left(coalesce(c.body, ''), 600))
                                     order by c.id), '[]')
    into n, cards
    from (select * from boardon.card
           where id = any(coalesce(p_cards, '{}')) and owner_id = me and task_id is null and deleted_at is null
           limit 40) c;
  if n = 0 then raise exception 'NO_CARDS' using errcode = '22023'; end if;
  select coalesce(json_agg(json_build_object('task_id', k.id, 'name', k.name,
           'action_plans', (select coalesce(json_agg(i.text order by i.sort_order), '[]') from boardon.kpi_action_item i where i.task_id = k.id))
           order by k.seq), '[]')
    into tasks
    from boardon.kpi_task k
   where k.year = extract(year from boardon._today())::int and boardon._is_my_task(me, k.id);
  if json_array_length(tasks) = 0 then raise exception 'NO_TASKS' using errcode = '22023'; end if;
  prompt := concat_ws(E'\n',
    '아래 JSON은 보드온 사용자의 업무 카드(cards)와 그 사람의 과제 목록(tasks)이다.',
    '- 카드마다 내용이 가장 잘 맞는 과제를 tasks에서 하나 고른다. 과제 이름과 Action plan을 보고 판단한다.',
    '- 분명히 맞는 과제가 없으면 억지로 고르지 말고 task_id를 null로 둔다. 애매하면 null이 낫다.',
    '- tasks에 없는 id를 만들지 않는다. 도구를 쓰지 않고 이 입력만으로 판단한다.',
    '- reason은 고른 까닭(또는 맞는 과제가 없는 까닭)을 한국어 한 문장으로 짧게.',
    '- 답은 다른 말 없이 JSON 하나만: [{"card_id": "<cards의 card_id>", "task_id": "<tasks의 task_id 또는 null>", "reason": "..."}]',
    '',
    json_build_object('cards', cards, 'tasks', tasks)::text);
  perform boardon._chat_gc();
  insert into boardon.chat_relay(account_id, conv, direction, kind, body) values (me, p_conv, 'to_pc', 'suggest', prompt);
  return json_build_object('sent', true, 'cards', n);
end $$;

grant execute on function boardon.pc_pull(text, text, boolean, text), boardon.suggest_tasks(uuid, uuid[]),
  boardon.chat_status() to anon, authenticated;


-- ===== 025_task_suggest_fix.sql =====
-- 보드온 추가 025 — 과제 AI 추천 보완(2026-12-11 Codex 코드 리뷰 1·2·4·9번, 노완순 확인)
--  1) 추천 저장은 과제 연결만 바꾼다(set_card_task). 그사이 다른 화면에서 과제를 붙였으면 덮지 않고 CARD_LINKED.
--     카드 제목·내용은 건드리지 않는다.
--  2) 10분 지난 요청·결과는 넘기지 않고 지운다 — 연결 프로그램이 다녀갈 때(2초마다)와 브라우저가 받아 갈 때마다 정리.
--  4) 추천 결과는 6만 자까지 받는다. 넘으면 잘라 넣지 않고 실패 안내로 바꾼다(AI 창 답은 지금처럼 2만 자).
--  9) 연결 프로그램이 Claude Code를 쓸 수 없다고 알린 상태면 추천 요청을 받지 않는다(PC_NO_CLI).
-- 024 다음에 실행. 스키마 boardon 안만 바꾼다. 여러 번 실행해도 결과가 같다.

-- 2) 받아 가기 전에 만료분 정리
create or replace function boardon.chat_poll(p_conv uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json;
begin
  perform boardon._chat_gc();
  with d as (delete from boardon.chat_relay where account_id = me and conv = p_conv and direction = 'to_web' returning id, kind, body)
  select coalesce(json_agg(json_build_object('kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json; can_suggest boolean := coalesce(p_caps, '') like '%suggest%';
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  perform boardon._chat_gc();
  insert into boardon.pc_link(account_id, pc_name, cli, cli_ok, caps, last_seen_at)
  values (me, left(p_pc_name, 60), p_cli, p_cli_ok, left(p_caps, 200), now())
  on conflict (account_id) do update set pc_name = excluded.pc_name, cli = excluded.cli, cli_ok = excluded.cli_ok,
                                         caps = excluded.caps, last_seen_at = now();
  with d as (delete from boardon.chat_relay
              where account_id = me and direction = 'to_pc' and (kind = 'text' or can_suggest)
              returning id, conv, kind, body)
  select coalesce(json_agg(json_build_object('conv', conv, 'kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

-- 4) 추천 결과는 6만 자까지, 넘으면 실패 안내
create or replace function boardon.pc_reply(p_conv uuid, p_kind text, p_text text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); k text := p_kind; t text := coalesce(p_text, '');
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  if k = 'suggest' and length(t) > 60000 then
    k := 'error'; t := 'AI 결과가 너무 길어 받지 못했어요. 몇 건은 직접 과제를 골라 저장한 뒤 다시 눌러 주세요.';
  end if;
  insert into boardon.chat_relay(account_id, conv, direction, kind, body)
  values (me, p_conv, 'to_web', k, left(t, case when k = 'suggest' then 60000 else 20000 end));
end $$;

-- 9) Claude Code를 못 쓰는 PC면 요청 거절 — 024의 suggest_tasks에 검사 한 줄 추가
create or replace function boardon.suggest_tasks(p_conv uuid, p_cards uuid[]) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require_web(); cards json; tasks json; n int; prompt text;
begin
  if not coalesce((select last_seen_at > now() - interval '20 seconds' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OFFLINE' using errcode = 'P0001'; end if;
  if not coalesce((select caps like '%suggest%' from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_OLD' using errcode = 'P0001'; end if;
  if coalesce((select cli_ok = false from boardon.pc_link where account_id = me), false) then
    raise exception 'PC_NO_CLI' using errcode = 'P0001'; end if;
  select count(*), coalesce(json_agg(json_build_object('card_id', c.id, 'title', c.title, 'body', left(coalesce(c.body, ''), 600))
                                     order by c.id), '[]')
    into n, cards
    from (select * from boardon.card
           where id = any(coalesce(p_cards, '{}')) and owner_id = me and task_id is null and deleted_at is null
           limit 40) c;
  if n = 0 then raise exception 'NO_CARDS' using errcode = '22023'; end if;
  select coalesce(json_agg(json_build_object('task_id', k.id, 'name', k.name,
           'action_plans', (select coalesce(json_agg(i.text order by i.sort_order), '[]') from boardon.kpi_action_item i where i.task_id = k.id))
           order by k.seq), '[]')
    into tasks
    from boardon.kpi_task k
   where k.year = extract(year from boardon._today())::int and boardon._is_my_task(me, k.id);
  if json_array_length(tasks) = 0 then raise exception 'NO_TASKS' using errcode = '22023'; end if;
  prompt := concat_ws(E'\n',
    '아래 JSON은 보드온 사용자의 업무 카드(cards)와 그 사람의 과제 목록(tasks)이다.',
    '- 카드마다 내용이 가장 잘 맞는 과제를 tasks에서 하나 고른다. 과제 이름과 Action plan을 보고 판단한다.',
    '- 분명히 맞는 과제가 없으면 억지로 고르지 말고 task_id를 null로 둔다. 애매하면 null이 낫다.',
    '- tasks에 없는 id를 만들지 않는다. 도구를 쓰지 않고 이 입력만으로 판단한다.',
    '- reason은 고른 까닭(또는 맞는 과제가 없는 까닭)을 한국어 한 문장으로 짧게.',
    '- 답은 다른 말 없이 JSON 하나만: [{"card_id": "<cards의 card_id>", "task_id": "<tasks의 task_id 또는 null>", "reason": "..."}]',
    '',
    json_build_object('cards', cards, 'tasks', tasks)::text);
  perform boardon._chat_gc();
  insert into boardon.chat_relay(account_id, conv, direction, kind, body) values (me, p_conv, 'to_pc', 'suggest', prompt);
  return json_build_object('sent', true, 'cards', n);
end $$;

-- 1) 추천 저장: 본인의 미연결 카드에 과제만 붙인다. 이미 과제가 붙어 있으면 CARD_LINKED
create or replace function boardon.set_card_task(p_id uuid, p_task uuid) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require_web(); c boardon.card;
begin
  if p_task is null then raise exception 'TASK_REQUIRED' using errcode = '22023'; end if;
  if not boardon._is_my_task(me, p_task) then raise exception 'TASK_NOT_MINE' using errcode = '42501'; end if;
  select * into c from boardon.card where id = p_id and owner_id = me and deleted_at is null for update;
  if c.id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if c.task_id is not null then
    if c.task_id = p_task then return boardon._card_json(c); end if;
    raise exception 'CARD_LINKED' using errcode = 'P0001';
  end if;
  update boardon.card set task_id = p_task, action_item_id = null, updated_at = now() where id = p_id returning * into c;
  return boardon._card_json(c);
end $$;

grant execute on function boardon.chat_poll(uuid), boardon.pc_pull(text, text, boolean, text),
  boardon.pc_reply(uuid, text, text), boardon.suggest_tasks(uuid, uuid[]), boardon.set_card_task(uuid, uuid)
  to anon, authenticated;


commit;

-- ===== 026_pc_pull_light.sql =====
-- 보드온 추가 026 — 연결 프로그램 확인 요청(pc_pull·connector_claim_job)의 DB 쓰기 줄이기(2026-12-12 노완순 결정)
-- 배경: 연결 프로그램은 켜져 있는 동안 2초마다 pc_pull(요약 토큰이 있으면 connector_claim_job도)을 부르고,
--       부를 때마다 '켜져 있음' 시각을 DB에 썼다. PC 두 대만 켜도 초당 1건이 넘는 쓰기가 생겨
--       무료 플랜(Nano) DB에 부담이 됐다(12/12 새벽 DB 멈춤 — 직접 원인인지는 확인 못 함).
-- 바꾸는 것:
--  1) pc_pull — '켜져 있음' 시각은 10초가 지났을 때만 쓴다. PC 이름·CLI·Claude Code 상태·버전(caps)이
--     바뀌면 바로 쓴다. 사이트의 '연결됨' 기준(최근 20초)은 그대로라 화면 동작은 같다.
--  2) _connector()(요약 토큰 확인) — 마지막 확인 시각은 1분이 지났을 때만 쓴다(이 값을 화면에서 쓰지 않음).
--  나머지(받을 요청 가져가기·10분 지난 대화 정리)는 그대로다 — 지울 것이 없으면 DB에 쓰지 않는다.
-- 연결 프로그램·사이트는 바꾸지 않는다(다시 설치 없음). 025 다음에 실행. 스키마 boardon 안만 바꾼다. 여러 번 실행해도 결과가 같다.
begin;

create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json; can_suggest boolean := coalesce(p_caps, '') like '%suggest%';
        v_name text := left(p_pc_name, 60); v_caps text := left(p_caps, 200);
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  perform boardon._chat_gc();
  -- 026: 바뀐 것이 있거나 10초가 지났을 때만 쓴다
  update boardon.pc_link set pc_name = v_name, cli = p_cli, cli_ok = p_cli_ok, caps = v_caps, last_seen_at = now()
   where account_id = me
     and (last_seen_at < now() - interval '10 seconds'
          or pc_name is distinct from v_name or cli is distinct from p_cli
          or cli_ok is distinct from p_cli_ok or caps is distinct from v_caps);
  if not found and not exists (select 1 from boardon.pc_link where account_id = me) then
    insert into boardon.pc_link(account_id, pc_name, cli, cli_ok, caps, last_seen_at)
    values (me, v_name, p_cli, p_cli_ok, v_caps, now())
    on conflict (account_id) do nothing;
  end if;
  with d as (delete from boardon.chat_relay
              where account_id = me and direction = 'to_pc' and (kind = 'text' or can_suggest)
              returning id, conv, kind, body)
  select coalesce(json_agg(json_build_object('conv', conv, 'kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

-- 연결 프로그램 확인(헤더 x-boardon-connector) — 026: 마지막 확인 시각은 1분이 지났을 때만 쓴다
create or replace function boardon._connector() returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v uuid; seen timestamptz;
begin
  select id, last_seen_at into v, seen from boardon.connector
   where token_hash = boardon._sha(boardon._hdr('x-boardon-connector')) and revoked_at is null;
  if v is null then raise exception 'CONNECTOR_AUTH' using errcode = '28000'; end if;
  if seen is null or seen < now() - interval '1 minute' then
    update boardon.connector set last_seen_at = now() where id = v;
  end if;
  return v;
end $$;

commit;

-- ===== 027_poll_idle.sql =====
-- 보드온 추가 027 — 연결 프로그램 0.2.3(평소 10초마다, 대화·추천 중엔 2초마다 확인)에 맞춘 '켜져 있음' 기록 간격(2026-12-12)
--  026은 10초가 지났을 때만 썼다. 0.2.3이 10초마다 오면 기록이 최대 20초까지 벌어져 사이트 '연결됨'(최근 20초)이 깜빡일 수 있어
--  5초로 줄인다 — 10초마다 오면 매번 쓰고(PC당 10초에 1번), 2초마다 오면 6초에 1번 쓴다.
-- 026 다음에 실행. 스키마 boardon 안만 바꾼다. 여러 번 실행해도 결과가 같다.
begin;

create or replace function boardon.pc_pull(p_pc_name text, p_cli text, p_cli_ok boolean, p_caps text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare me uuid := boardon._require(); out json; can_suggest boolean := coalesce(p_caps, '') like '%suggest%';
        v_name text := left(p_pc_name, 60); v_caps text := left(p_caps, 200);
begin
  if boardon._channel() <> 'mcp' then raise exception 'KEY_ONLY' using errcode = '42501'; end if;
  perform boardon._chat_gc();
  -- 027: 바뀐 것이 있거나 5초가 지났을 때만 쓴다
  update boardon.pc_link set pc_name = v_name, cli = p_cli, cli_ok = p_cli_ok, caps = v_caps, last_seen_at = now()
   where account_id = me
     and (last_seen_at < now() - interval '5 seconds'
          or pc_name is distinct from v_name or cli is distinct from p_cli
          or cli_ok is distinct from p_cli_ok or caps is distinct from v_caps);
  if not found and not exists (select 1 from boardon.pc_link where account_id = me) then
    insert into boardon.pc_link(account_id, pc_name, cli, cli_ok, caps, last_seen_at)
    values (me, v_name, p_cli, p_cli_ok, v_caps, now())
    on conflict (account_id) do nothing;
  end if;
  with d as (delete from boardon.chat_relay
              where account_id = me and direction = 'to_pc' and (kind = 'text' or can_suggest)
              returning id, conv, kind, body)
  select coalesce(json_agg(json_build_object('conv', conv, 'kind', kind, 'text', body) order by id), '[]') into out from d;
  return out;
end $$;

commit;
