# AI Office DB migration proposals — 6-status lifecycle

> **상태: PROPOSAL / 미실행.** 이 폴더의 SQL은 프로덕션 Supabase에 적용하지 않았습니다.
> 실 DB 확인(제약 이름, 정책 정의, 함수 시그니처, 컬럼 타입, 실행 결과)은 모두 **NOT_TESTED** 입니다.
> 아래 "Preflight" 읽기 전용 쿼리로 실제 스키마를 먼저 확인한 뒤, 오너가 승인하면 적용하십시오.

## 파일

| 파일 | 실행 여부 | 역할 |
| --- | --- | --- |
| `002_six_status_lifecycle.sql` | 제안 (미실행) | `ai_office_reports.status` CHECK 제약을 기존 3개 값 → 6개 값으로 확장. 데이터 변경·정책 변경 없음. 멱등. |
| `002_six_status_lifecycle.rollback.sql` | 제안 (미실행) | 6→3 CHECK 되돌리기. 새 3개 상태(`대기`/`QA 검증중`/`HOLD`) 행이 있으면 아무것도 바꾸지 않고 중단. |
| `003_report_status_provenance.PROPOSAL.sql` | **PRE-APPROVAL 설계 제안 (미실행)** | PM/오너 vs 에이전트 자기보고 구분, 상태 변경 행위자·근거·이력 보존, 기존 보고 1건을 제자리에서 갱신하는 RPC(`ai_office_update_report_status`). |

## 6개 상태 값 (DDL과 `web/src/statuses.ts`가 동일한 목록을 씀)

`대기` · `진행중` · `QA 검증중` · `HOLD` · `내 차례` · `완료`

- 기존 3개 값(`완료`, `진행중`, `내 차례`)은 **철자 그대로** 새 목록에 포함됩니다. 기존 행은 수정·재분류하지 않습니다.
- 과거 `완료` 자기보고는 그대로 역사적 자기보고로 남습니다(소급 재라벨링 없음).
- 상태 값 자체가 자동 병합·자동 배포를 유발하지 않습니다.

## Preflight (읽기 전용 — 적용 전 실제 스키마 확인용, 모두 NOT_TESTED)

`002`는 "`ai_office_reports`의 status CHECK 중 기존 3개 값을 나열하는 제약"을 이름에 의존하지 않고 찾아 교체하도록 작성했습니다. 그래도 아래를 먼저 확인하십시오.

```sql
-- 1) 현재 status 관련 CHECK 제약 (이름/정의)
select conname, pg_get_constraintdef(oid) as def
from pg_constraint
where conrelid = 'public.ai_office_reports'::regclass and contype = 'c';

-- 2) status 컬럼 타입과 현재 값 분포 (기존 3개 값만 있어야 함)
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'ai_office_reports';

select status, count(*) from public.ai_office_reports group by 1 order by 2 desc;

-- 3) ai_office_reports 트리거 (003 제안 전 확인: 기존 트리거 이름 충돌 여부)
select tgname, pg_get_triggerdef(oid) as def
from pg_trigger where tgrelid = 'public.ai_office_reports'::regclass and not tgisinternal;

-- 4) reports / agents RLS 정책 정의 (현재 에이전트 토큰 검증 방식 확인)
select tablename, policyname, cmd, roles, qual, with_check
from pg_policies where schemaname = 'public' and tablename in ('ai_office_reports', 'ai_office_agents');

-- 5) 오피스 RPC 시그니처 (ai_office_is_owner 등)
select p.proname, pg_get_function_arguments(p.oid) as args, pg_get_function_result(p.oid) as result, p.prosecdef
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'ai_office%';

-- 6) 003이 가정하는 것들: reports.id 타입(위 2번), pgcrypto(digest) 스키마 위치
select n.nspname, p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where p.proname = 'digest' limit 5;
```

### Preflight에서 가정과 다른 점이 나오면

| 가정 | 실제가 다르면 |
| --- | --- |
| `ai_office_reports.id`는 `uuid` | `bigint` 등이면 `003`의 함수 인자/이력 테이블 `report_id` 타입을 그 컬럼 타입으로 바꿔야 함 |
| 에이전트 토큰 검증 = `x-office-token` 헤더의 sha256 hex 를 `ai_office_agents.token_hash`와 비교 | 기존 정책이 다른 함수/식을 쓰면 `ai_office_agent_from_token()` 내부만 그 식으로 교체 |
| `digest()`는 `extensions` 스키마 | 다른 스키마면 함수 `search_path`와 스키마 한정 이름 수정 |
| status 컬럼은 text 계열 | enum 타입이면 `002` 대신 enum `ALTER TYPE ... ADD VALUE` 방식으로 바꿔야 함 |

## 적용 순서 (승인 후)

1. `002_six_status_lifecycle.sql` 실행 → 아래 검증 쿼리로 확인.
2. (2단계, 별도 승인) `003_report_status_provenance.PROPOSAL.sql` 은 오너 승인 후에만. 003은 `002`가 적용되어 6개 상태 CHECK가 이미 있다는 전제로 이력 테이블 `to_status` CHECK도 6개 값을 씁니다.

### 002 적용 후 검증 (읽기 전용)

```sql
select pg_get_constraintdef(oid) from pg_constraint
where conrelid = 'public.ai_office_reports'::regclass and conname = 'ai_office_reports_status_check';
-- 기대: CHECK ((status = ANY (ARRAY['대기'::text,'진행중'::text,'QA 검증중'::text,'HOLD'::text,'내 차례'::text,'완료'::text])))

select status, count(*) from public.ai_office_reports group by 1 order by 2 desc;
-- 기대: 적용 전과 동일한 3개 상태 분포 (행 수/값 변화 없음)
```

> 주의(NOT_TESTED): `ADD CONSTRAINT` 는 테이블 스캔 동안 `ACCESS EXCLUSIVE` 잠금을 잡습니다. UI는 최근 500건만 표시하는 소규모 테이블이지만, 트래픽이 적은 시각에 실행하십시오.

## 롤백

- `002_six_status_lifecycle.rollback.sql` 실행.
- `대기` / `QA 검증중` / `HOLD` 행이 하나라도 있으면 스크립트가 **아무것도 바꾸지 않고 중단**합니다. 먼저 다음 매핑(손실 있는 축약)으로 기존 상태에 되돌린 뒤 실행합니다:
  - `대기` → `진행중` (요청 접수 유지)
  - `QA 검증중` → `진행중` (오너 승인 전)
  - `HOLD` → `내 차례` (오너 확인 필요로 격상)
- 매핑 SQL 예시(검토 후 실행):
  ```sql
  update public.ai_office_reports set status = '진행중' where status in ('대기', 'QA 검증중');
  update public.ai_office_reports set status = '내 차례' where status = 'HOLD';
  ```

## 003 설계 요약 (승인 전 제안)

- **추가 컬럼( additive, 기존 INSERT와 호환)**: `status_source`(`agent_self_report` | `pm_update` | `owner_update`), `status_updated_at`, `status_updated_by`, `status_basis`(1..500자).
- **이력 테이블**: `ai_office_report_status_history(report_id, from_status, to_status, actor_kind, actor, basis, created_at)` — append-only, 오너 SELECT 전용 RLS.
- **상태 전환 권한 가드 (에이전트 자기선언 금지 — 오너만 `완료`/QA_PASS 확정)**:
  - `완료`(필수 QA PASS + 해당 작업 승인 완료)와 `QA_PASS` 선언은 **오너 전용**입니다. 오너가 독립 QA PASS를 확인한 뒤 `완료`를 지정할 때만 최종 완료가 됩니다.
  - 에이전트 자기보고(`x-office-token`, non-owner)는 INSERT에서 `완료`를 넣을 수 없고 트리거가 `42501` 예외로 차단합니다. 에이전트는 `대기`·`진행중`·`QA 검증중`(후보 제출·개발자 자체검증)·`HOLD`까지만 보고합니다.
  - PM 토큰 경로도 RPC에서 `완료`와 `QA_PASS` 문자열을 `42501`로 거부합니다. `QA_PASS`는 6개 상태 값이 아니며 RPC에 넘기면 명시적으로 거부됩니다.
  - 프론트엔드의 공유 검증기(`web/src/statuses.ts`의 `assertStatusAuthority` / `canSetReportStatus`)도 같은 규칙으로 에이전트의 `완료`·`QA_PASS`를 차단합니다.
- **트리거** `ai_office_reports_status_guard`:
  - INSERT: provenance 컬럼을 서버가 스탬프(클라이언트 값 불신). 에이전트 자기보고는 토큰에서 해석한 이름을 `status_updated_by`에 기록. non-owner의 `완료` INSERT는 `42501`로 차단.
  - UPDATE: 상태 변경은 RPC가 남기는 transaction-local 플래그(`ai_office.status_update_approved`)가 있을 때만 허용. 플래그 없는 UPDATE는 provenance 컬럼을 old 값으로 고정(위조/덮어쓰기 차단).
- **RPC** `ai_office_update_report_status(p_report_id uuid, p_status text, p_basis text) returns boolean` — SECURITY DEFINER, `search_path` 고정.
  - 오너 JWT + `ai_office_is_owner()` → 모든 보고서/모든 상태 가능(`actor_kind='owner'`, `actor`=JWT email).
  - (선택, 기본 비활성) `can_triage_status=true`이고 active인 에이전트 토큰 → 상태만 변경 가능, `완료`는 오너만(`actor_kind='pm'`, `actor`=토큰에서 해석한 이름). `완료`·`QA_PASS`는 `42501`로 거부.
  - 그 외 → 예외(`42501`). anon은 기본적으로 실행 권한 없음.
  - 같은 트랜잭션에서 `status`/provenance 4컬럼 UPDATE + 이력 INSERT. `summary`/`detail`/`agent`/`department`는 변경 불가.
  - 동일 상태로의 변경은 no-op(`false`) — 이력/시각 변경 없음.
- **금지되는 것(설계상)**: 다른 에이전트 이름으로 상태 바꾸기(actor는 요청 본문이 아니라 JWT/토큰에서 서버가 결정), 다른 에이전트 행 수정, 에이전트·PM이 `완료`/QA_PASS 선언, anon 단독 호출.
- **UI 표시(이 PR 포함)**: 보고 상세 팝업의 `상태 변경 이력 · 주체` 섹션은 003 컬럼이 없는 현재 라이브 스키마에서 `변경 주체: 보고 등록 기준 · 상세 이력 DB 미적용` 폴백을 표시하고, 003 메타데이터가 있는 경우(모의/향후) 변경 주체·행위자·시각·근거와 전환 이력 행을 표시합니다. `getOffice()`의 select 컬럼 목록은 라이브 스키마 호환을 위해 변경하지 않습니다.

## NOT_TESTED (실 DB에서 확인되지 않은 항목)

- 002 / rollback SQL의 실제 실행 결과(문법 포함) — 실 DB에서 한 번도 실행하지 않음.
- 실제 제약 이름·정의, 컬럼 타입(`status`, `id`), 기존 트리거 유무, 기존 RLS 정책 정의.
- `ai_office_is_owner()` 실제 정의와 `security definer` 문맥에서의 동작.
- 기존 에이전트 토큰 검증식과 `ai_office_agent_from_token()` 가정의 일치 여부.
- `pgcrypto`(`digest`) 확장 스키마 위치.
- 003을 적용한 뒤의 RPC 권한 동작(오너 허용 / anon 거부 / 토큰 거부)과 동시성(`for update`) 동작.
- 003 적용 후 실 DB가 내려주는 provenance·이력 메타데이터와 UI 표시의 실제 연동(현재 UI는 합성 메타데이터로만 검증).
