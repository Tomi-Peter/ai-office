# Supabase migration drafts — AI Office report delete

이 폴더는 `feature/report-delete` 브랜치에서 **초안으로만** 추가한 SQL입니다.
이 브랜치의 커밋·푸시·Draft PR은 프로덕션 Supabase DB에 아무것도 적용하지 않습니다.
적용·롤백은 오피스 소유자가 Supabase SQL Editor에서 직접 실행합니다.

## 파일

| 파일 | 용도 |
| --- | --- |
| `20270101000000_ai_office_report_delete.sql` | 보고서 1건 삭제 권한(테이블 DELETE + RLS 정책) 추가 |
| `20270101000000_ai_office_report_delete.rollback.sql` | 위 변경 되돌리기 |

저장소에 기존 SQL/마이그레이션 폴더가 없어(이력 전체 확인) Supabase CLI 관례인
`supabase/migrations/<UTC timestamp>_<name>.sql` 형식을 따랐습니다.

## 설계 요약 (최소 권한)

- 클라이언트는 기존 `web/src/api.ts`와 같은 경로로 인증합니다: Supabase Auth 세션의
  access token을 `Authorization: Bearer`에, 브라우저 공개 키를 `apikey`에 실어
  PostgREST로 `DELETE /rest/v1/ai_office_reports?id=eq.<uuid>&select=id`
  (`Prefer: return=representation`)를 호출합니다.
- `DELETE` 테이블 권한은 `PUBLIC`·`anon`에서 회수하고 `authenticated`에만 부여합니다.
  `authenticated`는 Supabase Auth로 로그인한 모든 사용자의 PostgREST 역할이므로,
  실제 행 삭제는 RLS 정책이 가립니다.
- `for delete to authenticated using ((select office_private.is_office_owner()))`
  정책이 참일 때만 행이 보입니다. 소유자가 아닌 로그인 사용자는 0행 삭제(HTTP 2xx +
  `[]`)가 되고, 에이전트(공개 키 + `x-office-token`, 역할 `anon`)는 DELETE 권한 자체가
  없어 거부됩니다.
- `service_role`은 브라우저에 넣지 않습니다. 새 `SECURITY DEFINER` 함수를 만들지 않고,
  RLS를 끄지 않으며, 기존 SELECT/INSERT 정책·에이전트 연결 RPC는 건드리지 않습니다.
- `select=id`로 삭제된 행의 `id`만 돌려받아, 클라이언트가 "정확히 1행, 요청한 UUID와
  일치"를 검증합니다. 0행·2행 이상·ID 불일치·401/403/404·네트워크 오류는 모두 실패로
  처리합니다.

## 적용 전 사전 확인 (읽기 전용, 소유자 DB 콘솔에서 실행)

```sql
-- 1) 테이블·RLS 상태
select c.relname, c.relrowsecurity, c.relforcerowsecurity
from pg_class c
where c.oid = 'public.ai_office_reports'::regclass;

-- 2) 현재 정책 (DELETE/ALL 정책이 이미 있는지)
select policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public' and tablename = 'ai_office_reports';

-- 3) 현재 테이블 권한 스냅샷 (롤백 시 정확 복원 참고용으로 기록)
select r.rolname, has_table_privilege(r.rolname, 'public.ai_office_reports', 'DELETE') as can_delete
from pg_roles r
where r.rolname in ('anon', 'authenticated', 'service_role', 'public');

-- 4) 소유자 판별 함수 시그니처·보안 속성
select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args,
       p.prorettype::regtype as returns, p.prosecdef as security_definer,
       p.provolatile, p.proacl
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'office_private' and p.proname = 'is_office_owner';

-- 5) authenticated에게 함수 실행 권한이 있는지
select has_function_privilege('authenticated', 'office_private.is_office_owner()', 'EXECUTE') as authenticated_can_execute;
```

- 2)에서 `cmd`가 `DELETE` 또는 `ALL`인 정책이 이미 있으면 마이그레이션의 사전 검사
  블록이 중단합니다. 기존 정책의 의미를 먼저 검토하세요.
- 5)가 `false`이면 정책의 `USING` 식이 실행되지 않으므로, 먼저 함수 EXECUTE 권한을
  부여할지 소유자가 결정해야 합니다(이 초안에는 포함하지 않음).
- 1)에서 `relrowsecurity`가 `false`이면 초안은 중단합니다. RLS를 끄거나 켜지 않습니다.

## 적용 후 확인 (소유자 DB 콘솔, 트랜잭션 롤백으로 안전 검증)

```sql
begin;
-- 소유자 세션(예: SQL Editor는 postgres 역할)에서는 RLS를 우회하므로,
-- PostgREST 역할을 흉내 내어 확인합니다.
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","email":"<비소유자 테스트 이메일>"}', true);
-- 기대: 0 rows (정책 USING 불통과) -> 실제 DELETE도 0행
select count(*) from public.ai_office_reports;
reset role;
rollback;
```

실제 소유자/비소유자/anon DELETE 검증은 프로덕션 데이터를 지울 수 있으므로 이 브랜치에서는
수행하지 않았습니다(아래 `NOT_TESTED` 목록 참고).

## 테스트 상태

`NOT_TESTED` (프로덕션 DB 무변경 원칙에 따라 소유자 DB 콘솔 접근 없이 검증 불가):

- 라이브 `public.ai_office_reports`의 RLS 활성화 여부·기존 정책·권한 스냅샷
- `office_private.is_office_owner()`의 실제 시그니처·반환형·`SECURITY DEFINER`·EXECUTE 권한
- 라이브에서 소유자 `authenticated` JWT의 DELETE 성공(1행 반환)
- 라이브에서 비소유자 `authenticated` 사용자의 DELETE 0행, `anon`/에이전트 DELETE 거부
- 라이브 PostgREST에서 `Prefer: return=representation` + `select=id` 응답 형태
- 마이그레이션/롤백 SQL의 라이브 실행(문법은 PostgreSQL 파서·정적 검토만 수행)

클라이언트(앱) 수준의 삭제·실패·경쟁 조건 검증은 합성 데이터와 모의 Supabase 서버로 수행했으며,
PR 본문과 작업 보고서의 테스트 매트릭스에 정리했습니다.
