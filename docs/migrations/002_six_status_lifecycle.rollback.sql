-- ============================================================================
-- AI Office 6-status report lifecycle — rollback (migration 002)
--
-- 상태: PROPOSAL (미실행). 프로덕션에는 적용하지 않았습니다.
--
-- 목적 : 002_six_status_lifecycle.sql 이 만든 6개 값 CHECK 제약을 제거하고
--        기존 3개 값('완료','진행중','내 차례') CHECK 로 되돌립니다.
--
-- ⚠ 사전 조건 — 새 상태가 쓰인 행이 있으면 먼저 정리해야 합니다.
--    '대기' / 'QA 검증중' / 'HOLD' 행이 하나라도 있으면 이 스크립트는
--    아무것도 변경하지 않고 예외로 중단합니다 (트랜잭션 롤백).
--    먼저 아래 매핑(권장안, 손실 있는 축약)으로 기존 3개 상태에 매핑한 뒤 실행하십시오:
--      대기        -> 진행중   (요청 접수됨을 유지)
--      QA 검증중   -> 진행중   (아직 오너 승인 전)
--      HOLD        -> 내 차례  (오너 확인 필요 상태로 격상)
--    매핑 SQL 예시(검토 후 실행):
--      update public.ai_office_reports set status = '진행중' where status in ('대기','QA 검증중');
--      update public.ai_office_reports set status = '내 차례' where status = 'HOLD';
--    주의: 매핑은 상태 이력을 잃게 만듭니다. 003(상태 이력/행위자 보존) 제안이
--          적용되어 있다면 이력 테이블(ai_office_report_status_history)은 남습니다.
--
-- 멱등성: 이미 3개 값 CHECK 로 돌아간 상태에서 다시 실행해도 안전합니다.
-- ============================================================================

begin;

do $$
declare
  n_new bigint;
  r record;
  dropped text := '';
begin
  select count(*) into n_new
  from public.ai_office_reports
  where status in ('대기', 'QA 검증중', 'HOLD');

  if n_new > 0 then
    raise exception
      '002 rollback aborted: % row(s) still use new statuses (대기 / QA 검증중 / HOLD). Map them back to the historical 3 statuses first (see header of this file). No change was made.',
      n_new;
  end if;

  for r in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'ai_office_reports'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ~ 'status'
      and (
        pg_get_constraintdef(c.oid) ~ 'QA 검증중'
        or pg_get_constraintdef(c.oid) ~ 'HOLD'
        or c.conname = 'ai_office_reports_status_check'
      )
  loop
    execute format('alter table public.ai_office_reports drop constraint %I', r.conname);
    dropped := dropped || r.conname || ' ';
  end loop;

  if dropped = '' then
    raise notice '002 rollback: no 6-status CHECK constraint matched; adding the historical 3-status CHECK.';
  else
    raise notice '002 rollback: dropped constraint(s): %', dropped;
  end if;
end $$;

alter table public.ai_office_reports
  add constraint ai_office_reports_status_check
  check (status in ('완료', '진행중', '내 차례'));

commit;

-- 롤백 후 확인(읽기 전용):
--   select pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'public.ai_office_reports'::regclass and conname = 'ai_office_reports_status_check';
--   -- 기대: CHECK ((status = ANY (ARRAY['완료'::text, '진행중'::text, '내 차례'::text])))
--
--   select status, count(*) from public.ai_office_reports group by 1 order by 2 desc;
--   -- 기대: 기존 3개 상태만 존재
