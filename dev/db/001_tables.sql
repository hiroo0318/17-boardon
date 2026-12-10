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
