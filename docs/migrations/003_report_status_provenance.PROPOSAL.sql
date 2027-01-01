-- ============================================================================
-- AI Office 6-status lifecycle — 단일 보고서 상태 갱신 경로 / 행위자·근거 보존
-- "003_report_status_provenance.PROPOSAL.sql"
--
-- ██ PRE-APPROVAL DESIGN PROPOSAL — 미승인 설계 제안 ██
-- ██ 프로덕션 Supabase에 실행하지 않았습니다. 실행 전 오너 승인이 필요합니다. ██
-- ██ 실 DB(정책 정의, 함수 시그니처, 컬럼 타입) 확인 결과는 모두 NOT_TESTED 입니다. ██
--
-- 왜 필요한가
--   * 지금까지 AI Office의 보고(ai_office_reports)는 "에이전트가 자기 보고를 새 행으로
--     INSERT"하는 한 가지 경로뿐입니다. 그래서 PM(ChatGPT)이 같은 작업의 상태를
--     '진행중' → 'QA 검증중' → 'HOLD' 로 바꿀 때마다 새 보고 행이 생겨 중복 보고가
--     쌓입니다. 이 제안은 기존 보고 한 건을 제자리에서(in-place) 갱신하되,
--       - 누가 바꿨는지 (owner vs PM vs 에이전트 자기보고) 구분하고
--       - 왜 바꿨는지(근거)와 변경 이력을 보존하며
--       - 다른 에이전트 행/다른 에이전트 이름으로의 위조(cross-agent forgery)를 막습니다.
--
-- 핵심 설계
--   1) ai_office_reports 에 추가 컬럼 4개 (모두 additive, 기존 INSERT 경로와 호환):
--        status_source      'agent_self_report' | 'pm_update' | 'owner_update'
--        status_updated_at  timestamptz
--        status_updated_by  text  (행위자: 오너 이메일 또는 에이전트 이름 — 서버가 토큰/JWT로 판별)
--        status_basis       text  (변경 근거 1..500자, RPC로만 기록)
--   2) append-only 이력 테이블 ai_office_report_status_history
--        (from_status, to_status, actor_kind, actor, basis, created_at)
--   3) 트리거 ai_office_reports_status_guard (BEFORE INSERT OR UPDATE)
--        - INSERT: 출처/시각/행위자를 서버에서 스탬프 (클라이언트가 보낸 값 불신)
--        - UPDATE: 상태 변경은 RPC가 세션에 남기는 transaction-local 플래그가 있을 때만 허용
--        - 플래그 없이 들어온 상태 외 수정은 provenance 컬럼을 old 값으로 고정 (덮어쓰기 차단)
--   4) RPC ai_office_update_report_status(p_report_id uuid, p_status text, p_basis text)
--        SECURITY DEFINER, search_path 고정, 반환은 boolean 하나.
--        권한:
--          - 오너 JWT + public.ai_office_is_owner() == true → 모든 보고서, 모든 상태
--            (actor_kind 'owner', actor = JWT email)
--          - (선택, 기본 비활성) ai_office_agents.can_triage_status = true 이고 active 인
--            에이전트의 x-office-token → 상태 변경만 가능, '완료' 는 오너만
--            (actor_kind 'pm', actor = 토큰에서 해석한 에이전트 이름 — 요청 본문 값 아님)
--          - 그 외: 예외 (42501). anon 은 함수 실행권한 자체가 없음(기본값).
--   4b) 상태 전환 권한 가드 (에이전트 자기선언 금지) — 트리거와 RPC 양쪽에서 강제:
--          - '완료'(최종 QA PASS + 승인 완료)와 QA_PASS 선언은 오너 전용입니다.
--            독립 QA PASS를 확인한 오너가 '완료'를 지정할 때만 최종 완료가 됩니다.
--          - 에이전트(x-office-token, non-owner)는 INSERT(자기보고)에서 '완료' 를 넣을 수
--            없고(트리거가 42501 예외), 'QA 검증중'(후보 제출·개발자 자체검증)까지만 보고합니다.
--          - PM 토큰 경로도 RPC에서 '완료' 와 QA_PASS 문자열을 거부합니다(오너 전용).
--          - QA_PASS 는 6개 상태 값이 아니며, RPC에 넘기면 42501 로 명시 거부합니다.
--        상태 변경과 이력 INSERT 를 같은 트랜잭션/함수 안에서 처리.
--        변경 대상은 status/provenance 컬럼뿐 — summary/detail/agent/department 는 절대 못 바꿈.
--   5) RLS
--        - 이력 테이블: SELECT 만 authenticated 에게 부여 + 오너 전용 RLS 정책.
--          INSERT/UPDATE/DELETE 정책 없음 → 직접 쓰기 불가 (정의자 함수만 기록).
--        - reports/agents 기존 정책은 변경하지 않음 (기존 정책 정의는 Preflight에서 읽기 전용 확인).
--
-- ★ 승인 전에 반드시 읽기 전용으로 확인할 것 (모두 NOT_TESTED)
--   - public.ai_office_is_owner() 의 실제 정의/시그니처(0-arg, boolean 반환은 클라이언트
--     호출 POST /rest/v1/rpc/ai_office_is_owner {} → true 로 관측됨)
--   - ai_office_reports.id 의 타입 (아래는 uuid 가정; bigint 이면 파라미터 타입 수정 필요)
--   - 기존 에이전트 토큰 검증 방식(x-office-token 헤더 → token_hash sha256 hex 일치 가정;
--     실제 정책이 쓰는 함수/식이 있으면 ai_office_agent_from_token 을 그 식에 맞출 것)
--   - pgcrypto(digest) 위치 (extensions 스키마 가정)
--   - ai_office_reports 에 이미 트리거가 있는지 (이름 충돌/중복 스탬프 방지)
--   - 기존 RLS 정책이 UPDATE 를 어떻게 제한하는지 (트리거와 상호 보완 확인)
--   - 공개(publishable) 키로 anon 이 이 함수를 호출할 수 있는지 (기본은 거부여야 함)
--
-- 롤백(승인 후 적용했다면):
--   drop function if exists public.ai_office_update_report_status(uuid, text, text);
--   drop trigger if exists ai_office_reports_status_guard on public.ai_office_reports;
--   drop function if exists public.ai_office_reports_status_guard();
--   drop function if exists public.ai_office_agent_from_token();
--   drop table if exists public.ai_office_report_status_history;
--   alter table public.ai_office_reports
--     drop column if exists status_basis, drop column if exists status_updated_by,
--     drop column if exists status_updated_at, drop column if exists status_source;
--   alter table public.ai_office_agents drop column if exists can_triage_status;
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- A. additive provenance columns (기존 행 보존: 기본값 'agent_self_report')
-- ---------------------------------------------------------------------------
alter table public.ai_office_reports
  add column if not exists status_source text,
  add column if not exists status_updated_at timestamptz,
  add column if not exists status_updated_by text,
  add column if not exists status_basis text;

update public.ai_office_reports
   set status_source = 'agent_self_report'
 where status_source is null;

alter table public.ai_office_reports alter column status_source set default 'agent_self_report';
alter table public.ai_office_reports alter column status_source set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_office_reports_status_source_check'
                   and conrelid = 'public.ai_office_reports'::regclass) then
    alter table public.ai_office_reports
      add constraint ai_office_reports_status_source_check
      check (status_source in ('agent_self_report', 'pm_update', 'owner_update'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ai_office_reports_status_basis_len_check'
                   and conrelid = 'public.ai_office_reports'::regclass) then
    alter table public.ai_office_reports
      add constraint ai_office_reports_status_basis_len_check
      check (status_basis is null or char_length(status_basis) between 1 and 500);
  end if;
end $$;

-- 선택(기본 비활성): PM 토큰 경로용 플래그. 기본 false 라 아무 권한이 늘지 않음.
alter table public.ai_office_agents
  add column if not exists can_triage_status boolean not null default false;

-- ---------------------------------------------------------------------------
-- B. append-only 상태 변경 이력
-- ---------------------------------------------------------------------------
create table if not exists public.ai_office_report_status_history (
  id          bigint generated always as identity primary key,
  report_id   uuid not null references public.ai_office_reports(id) on delete cascade,
  from_status text,
  to_status   text not null check (to_status in ('대기', '진행중', 'QA 검증중', 'HOLD', '내 차례', '완료')),
  actor_kind  text not null check (actor_kind in ('owner', 'pm')),
  actor       text not null,
  basis       text not null check (char_length(basis) between 1 and 500),
  created_at  timestamptz not null default now()
);

create index if not exists ai_office_report_status_history_report_idx
  on public.ai_office_report_status_history (report_id, created_at);

alter table public.ai_office_report_status_history enable row level security;

revoke all on table public.ai_office_report_status_history from public, anon, authenticated;
grant select on table public.ai_office_report_status_history to authenticated;

drop policy if exists ai_office_report_status_history_owner_select on public.ai_office_report_status_history;
create policy ai_office_report_status_history_owner_select
  on public.ai_office_report_status_history
  for select to authenticated
  using (public.ai_office_is_owner());

-- ---------------------------------------------------------------------------
-- C. 서버 측 행위자 판별: x-office-token → active 에이전트 이름 (내부 전용)
--    ※ 실제 프로덕션 토큰 검증식이 다르면 이 함수만 교체하면 됩니다. (NOT_TESTED)
-- ---------------------------------------------------------------------------
create or replace function public.ai_office_agent_from_token()
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select a.name
  from public.ai_office_agents a
  where a.active
    and a.token_hash = encode(
      digest(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-office-token', ''), 'sha256'),
      'hex')
  limit 1
$$;

revoke all on function public.ai_office_agent_from_token() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- D. 트리거: INSERT 스탬프 + 상태 변경은 승인된 RPC 경로에서만
-- ---------------------------------------------------------------------------
create or replace function public.ai_office_reports_status_guard()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_agent text;
  v_approved boolean := coalesce(current_setting('ai_office.status_update_approved', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    -- 클라이언트가 provenance 컬럼을 보내도 신뢰하지 않고 서버 값으로 덮어씁니다.
    new.status_updated_at := now();
    new.status_basis := null;
    if public.ai_office_is_owner() then
      new.status_source := 'owner_update';
      new.status_updated_by := coalesce(nullif(auth.jwt() ->> 'email', ''), 'owner');
    else
      -- 에이전트 자기보고(x-office-token, non-owner)는 최종 '완료'(QA_PASS)를 스스로
      -- 선언할 수 없습니다. '완료' 는 독립 QA PASS를 확인한 오너만 지정합니다.
      -- 에이전트는 '대기'·'진행중'·'QA 검증중'(후보 제출)·'HOLD' 까지만 보고합니다.
      if new.status = '완료' then
        raise exception 'only the owner can declare 완료 (QA_PASS is owner-only after independent QA PASS); agents may only report up to QA 검증중'
          using errcode = '42501';
      end if;
      v_agent := public.ai_office_agent_from_token();
      new.status_source := 'agent_self_report';
      new.status_updated_by := coalesce(v_agent, nullif(btrim(new.agent), ''), 'unknown');
    end if;
    return new;
  end if;

  -- UPDATE
  if new.status is distinct from old.status then
    if not v_approved then
      raise exception 'report status can only be changed through public.ai_office_update_report_status()'
        using errcode = '42501';
    end if;
    new.status_updated_at := coalesce(new.status_updated_at, now());
    return new;
  end if;

  -- 상태가 안 바뀐 UPDATE 에서는 provenance/이력 컬럼을 old 값으로 고정 (위조·덮어쓰기 차단)
  if not v_approved then
    new.status_source := old.status_source;
    new.status_updated_at := old.status_updated_at;
    new.status_updated_by := old.status_updated_by;
    new.status_basis := old.status_basis;
  end if;
  return new;
end $$;

revoke all on function public.ai_office_reports_status_guard() from public, anon, authenticated;

drop trigger if exists ai_office_reports_status_guard on public.ai_office_reports;
create trigger ai_office_reports_status_guard
  before insert or update on public.ai_office_reports
  for each row execute function public.ai_office_reports_status_guard();

-- ---------------------------------------------------------------------------
-- E. 단일 보고서 상태 갱신 RPC (in-place, 같은 행을 갱신 — 중복 PM 보고 금지)
-- ---------------------------------------------------------------------------
create or replace function public.ai_office_update_report_status(
  p_report_id uuid,
  p_status text,
  p_basis text
) returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_prev  text;
  v_kind  text;
  v_actor text;
  v_pm    text;
  v_basis text := btrim(coalesce(p_basis, ''));
begin
  -- QA_PASS(최종 QA 통과)는 상태 값이 아니며 오너만 '완료'로 확정합니다.
  if upper(btrim(coalesce(p_status, ''))) in ('QA_PASS', 'QA-PASS', 'QA PASS', 'QA 검증 완료') then
    raise exception 'QA_PASS is owner-only and is not a report status; only the owner can set 완료 after independent QA PASS'
      using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('대기', '진행중', 'QA 검증중', 'HOLD', '내 차례', '완료') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  if char_length(v_basis) < 1 or char_length(v_basis) > 500 then
    raise exception 'basis is required (1..500 chars)' using errcode = '22023';
  end if;

  select r.status into v_prev
  from public.ai_office_reports r
  where r.id = p_report_id
  for update;                       -- 동시 변경 직렬화
  if not found then
    raise exception 'report not found' using errcode = 'P0002';
  end if;
  if v_prev = p_status then
    return false;                   -- no-op: 이력/시각 변경 없음
  end if;

  if public.ai_office_is_owner() then
    v_kind := 'owner';
    v_actor := coalesce(nullif(auth.jwt() ->> 'email', ''), 'owner');
  else
    -- (선택 경로) can_triage_status 를 가진 active 에이전트 토큰만. 기본은 anon 실행권한 없음.
    select a.name into v_pm
    from public.ai_office_agents a
    where a.active and a.can_triage_status
      and a.token_hash = encode(
        digest(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-office-token', ''), 'sha256'),
        'hex')
    limit 1;
    if v_pm is null then
      raise exception 'not authorized to change report status' using errcode = '42501';
    end if;
    -- PM/에이전트는 최종 '완료'(QA_PASS)를 선언할 수 없습니다. 오너 전용.
    if p_status = '완료' then
      raise exception 'only the owner can mark a report 완료 (QA_PASS is owner-only after independent QA PASS)' using errcode = '42501';
    end if;
    v_kind := 'pm';
    v_actor := v_pm;               -- 요청 본문이 아니라 토큰에서 해석한 이름
  end if;

  -- 트리거에 "이 변경은 승인된 RPC 경로" 임을 알리는 transaction-local 플래그
  perform set_config('ai_office.status_update_approved', 'on', true);

  update public.ai_office_reports r
     set status = p_status,
         status_source = case v_kind when 'owner' then 'owner_update' else 'pm_update' end,
         status_updated_at = now(),
         status_updated_by = v_actor,
         status_basis = v_basis
   where r.id = p_report_id;

  insert into public.ai_office_report_status_history (report_id, from_status, to_status, actor_kind, actor, basis)
  values (p_report_id, v_prev, p_status, v_kind, v_actor, v_basis);

  perform set_config('ai_office.status_update_approved', 'off', true);
  return true;
end $$;

revoke all on function public.ai_office_update_report_status(uuid, text, text) from public, anon;
grant execute on function public.ai_office_update_report_status(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- F. (선택) PM 에이전트 토큰 경로 — 아래 두 줄은 오너 승인 전까지 주석 유지.
--    1) 플래그 켜기:  update public.ai_office_agents set can_triage_status = true where name = 'ChatGPT' and active;
--    2) anon 실행 허용:  grant execute on function public.ai_office_update_report_status(uuid, text, text) to anon;
--    anon 에게 열면 공개(publishable) 키만 가진 요청도 함수를 호출할 수 있게 되지만,
--    함수는 유효한 active 에이전트 토큰이 없으면 42501 로 거부합니다.
--    ※ 이 트레이드오프(권한 확장 범위)는 오너가 결정해야 합니다. 기본 설정은 오너 전용입니다.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- G. 적용 후 검증 시나리오 (읽기 전용 아님 — 별도 테스트 트랜잭션에서 실행하고 ROLLBACK)
--    아래는 승인 후 실 DB에서 확인할 항목의 명시적 기대값입니다. (실행 전 상태: NOT_TESTED)
--      1) 에이전트 토큰으로 INSERT status='완료'  → 42501 예외로 차단
--         (트리거: only the owner can declare 완료 ... agents may only report up to QA 검증중)
--      2) 에이전트/PM 토큰으로 RPC ai_office_update_report_status(..., '완료', ...) → 42501 예외
--      3) 에이전트/PM 토큰으로 RPC(..., 'QA_PASS', ...) → 42501 예외 (QA_PASS 는 상태 값 아님)
--      4) 에이전트 토큰으로 INSERT status='QA 검증중' → 허용, status_source='agent_self_report'
--      5) 오너 JWT로 RPC(..., '완료', '독립 QA PASS 확인') → true,
--         status_source='owner_update', 이력 1행(actor_kind='owner') 기록
--    예시(테스트 트랜잭션):
--      begin;
--      -- (세션 역할/헤더를 에이전트 토큰으로 흉내 낸 뒤)
--      -- insert into public.ai_office_reports(agent, department, status, summary)
--      --   values ('테스트에이전트', '개발', '완료', '합성 테스트');  -- 기대: 42501
--      rollback;
-- ---------------------------------------------------------------------------

commit;