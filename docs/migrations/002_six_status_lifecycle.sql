-- ============================================================================
-- AI Office 6-status report lifecycle — CHECK 제약 확장 (migration 002)
--
-- 상태: PROPOSAL (미실행). 프로덕션 Supabase에는 아직 적용하지 않았습니다.
--       실 DB 확인 결과는 모두 NOT_TESTED 입니다 (docs/migrations/README.md 참고).
--
-- 목적 : public.ai_office_reports.status 의 CHECK 제약을 3개 값에서 6개 값으로
--        확장합니다. 정확한 값(기존 3개는 철자 그대로 보존):
--          대기 | 진행중 | QA 검증중 | HOLD | 내 차례 | 완료
--
-- 범위 : CHECK 제약 교체만 수행합니다.
--        - 컬럼 타입 변경 없음 / 데이터 재작성 없음 / 기존 행 수정 없음
--        - RLS 정책·권한(grant)·함수 변경 없음
--        - 기존 값('완료','진행중','내 차례')은 새 목록의 부분집합이므로 기존 행은
--          모두 그대로 유효합니다 (과거 '완료' 자기보고를 소급 재분류하지 않음).
--
-- 안전성 / 멱등성:
--        status 컬럼을 참조하면서 기존 3개 값(완료/진행중)을 나열하는 CHECK 제약을
--        찾아 DROP 후 6개 값 CHECK를 같은 이름으로 다시 만듭니다. 재실행해도 안전합니다.
--        (다른 목적의 CHECK는 건드리지 않습니다. 대상 판별은 아래 DO 블록 참고.)
--
-- 사전 확인(읽기 전용, 적용 전에 먼저 실행 — README "Preflight" 참고):
--        1) 테이블이 public.ai_office_reports 이고 status 컬럼 타입이 text 계열인지
--        2) 기존 status 값이 모두 ('완료','진행중','내 차례') 안에 있는지
--        3) 3개 값을 나열하는 다른 장치(트리거/정책/함수)가 없는지
--
-- 잠금: ADD CONSTRAINT 는 테이블 스캔 동안 ACCESS EXCLUSIVE 잠금을 잡습니다.
--        현재 UI는 최근 500건만 표시하는 소규모 테이블이므로 짧게 끝날 것으로
--        예상하지만, 트래픽이 적은 시각에 실행하십시오. (실측 NOT_TESTED)
--
-- 롤백: 002_six_status_lifecycle.rollback.sql
--        (새 3개 상태가 쓰인 행이 있으면 롤백 전에 먼저 매핑해야 하며, 롤백 스크립트는
--         그런 행이 있으면 아무것도 바꾸지 않고 중단합니다.)
-- ============================================================================

begin;

do $$
declare
  r record;
  dropped text := '';
begin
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
        pg_get_constraintdef(c.oid) ~ '완료'
        or pg_get_constraintdef(c.oid) ~ '진행중'
        or c.conname = 'ai_office_reports_status_check'
      )
  loop
    execute format('alter table public.ai_office_reports drop constraint %I', r.conname);
    dropped := dropped || r.conname || ' ';
  end loop;

  if dropped = '' then
    raise notice '002: no existing status CHECK constraint matched; adding the 6-status CHECK only.';
  else
    raise notice '002: dropped status CHECK constraint(s): %', dropped;
  end if;
end $$;

alter table public.ai_office_reports
  add constraint ai_office_reports_status_check
  check (status in ('대기', '진행중', 'QA 검증중', 'HOLD', '내 차례', '완료'));

comment on constraint ai_office_reports_status_check on public.ai_office_reports is
  'AI Office 6-status lifecycle: 대기 | 진행중 | QA 검증중 | HOLD | 내 차례 | 완료 (docs/six-status-lifecycle.md)';

commit;

-- 적용 직후 확인(읽기 전용):
--   select pg_get_constraintdef(oid) as def
--   from pg_constraint
--   where conrelid = 'public.ai_office_reports'::regclass and conname = 'ai_office_reports_status_check';
--   -- 기대: CHECK ((status = ANY (ARRAY['대기'::text, '진행중'::text, 'QA 검증중'::text, 'HOLD'::text, '내 차례'::text, '완료'::text])))
--
--   select status, count(*) from public.ai_office_reports group by 1 order by 2 desc;
--   -- 기대: 기존 3개 상태 분포가 적용 전과 동일 (행 수/값 변화 없음)
