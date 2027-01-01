# AI Office — 업무 보고 6단계 상태 수명주기 (설계 + Draft PR)

> **이 문서의 지위**: Draft PR `feature/six-status-workflow` (base `main` `3488437c904dd96a1f873c223b2463b477576d5f`, PR #2 보고 삭제 기능 병합 이후 리베이스)의 설계 설명서입니다.
> UI·빌드·헤드리스 검증은 합성(모의) 데이터로 수행했고, **실 Supabase DB 확인·마이그레이션 실행은 모두 NOT_TESTED**(미실행)입니다.
> 병합·배포(main/GitHub Pages)·프로덕션 DB 변경·기존 보고 행 소급 수정은 이 PR에 포함되지 않습니다.

## 1. 6개 상태와 색상

| 상태 | 의미 | 톤(클래스) | 배지 배경 | 배지 글자 | 명도 대비 | 아이콘 |
| --- | --- | --- | --- | --- | --- | --- |
| `대기` | 요청 등록 후 착수 증거 없음 | gray (회색) | `#2f333c` | `#c8ccd4` | 7.86:1 | Hourglass |
| `진행중` | 개발 착수 확인 | blue (파랑) | `#1c3a75` | `#9cc0ff` | 5.96:1 | CirclePlay |
| `QA 검증중` | 후보 제출 / 개발자 자체검증 완료 | purple (보라) | `#3d2468` | `#d9b5ff` | 7.27:1 | ShieldCheck |
| `HOLD` | 결함 / 필수 `NOT_TESTED` / 승인 기준 미충족 | red (빨강) | `#4e1826` | `#ff97a5` | 6.89:1 | OctagonAlert |
| `내 차례` | 오너 승인 / 선택 대기 | orange (주황) | `#4d3110` | `#ffc266` | 7.47:1 | UserRound |
| `완료` | 필수 검증 PASS + 해당 작업 승인 완료 | green (초록) | `#0f3d2c` | `#7fe6a8` | 8.00:1 | CheckCircle |

- 기존 3개 값 `완료`, `진행중`, `내 차례`는 **철자 그대로 보존**합니다. 기존 행은 손대지 않으며 과거 `완료` 보고를 소급 재분류하지 않습니다.
- 배지는 색만으로 구분하지 않도록 색 점(`::before`) + 텍스트 라벨을 함께 씁니다. 6개 톤은 배경·글자 모두 서로 다른 값입니다.
- 알 수 없는 상태 문자열이 들어오면(방어적 처리) 중립 회색(`s-gray`) 배지로 원문을 표시하고, `전체` 건수에는 포함하되 6개 상태 합계에는 넣지 않습니다.
- **상태 값 자체가 자동 병합·자동 배포를 유발하지 않습니다.** 상태는 표시·필터용이며 승인/병합 권한을 바꾸지 않습니다.

### 단일 소스(동기화 지점)

| 파일 | 내용 |
| --- | --- |
| `web/src/statuses.ts` | `REPORT_STATUS_META`(값·톤·의미), `REPORT_STATUS_VALUES`, `isReportStatus()`, `statusTone()` + 상태 전환 권한 검증기(`assertStatusAuthority`, `canSetReportStatus`, `isOwnerOnlyStatus`, `isQaPassDeclaration`, `StatusAuthorityError`) — 유일한 정의 |
| `web/src/api.ts` | `isReportStatus()`로 보고 작성 입력 검증(3개 → 6개 값), 상태 목록 재수출. `GET` select 컬럼 목록은 **변경 없음**(미적용 DB 컬럼을 조회하지 않음) |
| `web/src/office.tsx` | 배지 클래스(`status s-{tone}`), 상태 필터 탭 7개, 통계 타일 7개, 아이콘·톤 매핑 |
| `web/src/style.css` | `.status.s-*` 배지 톤, `.statIcon.*` 통계 아이콘 톤, 통계 레이아웃 3안 |
| `docs/migrations/002_six_status_lifecycle.sql` | `CHECK (status in ('대기','진행중','QA 검증중','HOLD','내 차례','완료'))` |

## 2. 상태 전환 지침 (제안 — 이 PR에서는 DB·UI로 강제하지 않음)

| 전환 | 누가 | 판단 근거(예) |
| --- | --- | --- |
| (요청 등록) → `대기` | 오너 / PM | 업무 요청 등록, 아직 착수 증거 없음 |
| `대기` → `진행중` | 개발 에이전트 / PM | 브랜치·커밋·PR 등 착수 증거 확인 |
| `진행중` → `QA 검증중` | 개발 에이전트 / PM | 후보 제출(PR head SHA 고정), 개발자 자체검증 완료 |
| `QA 검증중` → `HOLD` | QA/PM / 오너 | 결함, 필수 `NOT_TESTED`, 승인 기준 미충족 |
| `HOLD` → `진행중` | 개발 / PM | 수정 착수 |
| `QA 검증중` → `내 차례` | PM | 필수 검증 PASS, 오너 승인/선택 대기 |
| `내 차례` → `완료` | **오너만 (QA_PASS)** | 독립 QA PASS 확인 + 해당 작업 승인 완료. 에이전트·PM은 `완료`/`QA_PASS`를 스스로 선언할 수 없음 |
| `내 차례` → `HOLD` | 오너 / PM | 승인 보류 사유 발생 |

전환 강제 여부(허용되지 않은 전환을 DB에서 거부할지)는 **오너 결정 사항**으로 남깁니다(아래 7절). 다만 **에이전트 자기선언 금지**는 이 PR에서 명시적으로 강제합니다.

### 상태 전환 권한 가드 (에이전트의 `완료`/QA_PASS 자기선언 금지)

- **행위자 구분**: `owner`(인증된 오피스 소유자) · `pm`(003의 `can_triage_status` PM 토큰) · `agent`(`x-office-token` 자기보고).
- **허용 상태**: `owner`는 6개 전체, `pm`은 `완료` 제외 5개, `agent`는 `대기`·`진행중`·`QA 검증중`·`HOLD` 4개만. `내 차례`(오너 승인 대기)와 `완료`(최종 QA PASS)는 PM/오너 검증 후에만 지정합니다.
- **`완료` = 오너 전용**: 독립 QA PASS를 확인한 오너만 `완료`를 지정할 수 있습니다. 에이전트의 `QA 검증중`은 후보 제출·개발자 자체검증일 뿐 QA_PASS가 아닙니다.
- **검증기**: `web/src/statuses.ts`의 `assertStatusAuthority(actor, status)` / `canSetReportStatus(actor, status)`가 허용되지 않은 상태를 `StatusAuthorityError(code='status_authority')`로 거부하고, `api.ts`의 보고 작성 검증과 UI(상세 이력 섹션·보고 작성 모달 안내·에이전트 연결 지시문)가 같은 문구를 씁니다. `QA_PASS`/`QA 검증 완료` 문자열은 상태 값이 아니며 에이전트·PM에게는 오너 전용 오류로 명시 거부됩니다.
- **SQL 제안(003)**: 트리거 `ai_office_reports_status_guard`가 non-owner INSERT의 `완료`를 `42501`로 차단하고, RPC `ai_office_update_report_status`가 PM 경로의 `완료`와 `QA_PASS`를 `42501`로 거부합니다(미실행·NOT_TESTED, 적용 후 검증 시나리오는 SQL G절 참고).

## 3. DB 이행 제안 (미실행 · NOT_TESTED)

자세한 내용은 [`docs/migrations/README.md`](migrations/README.md)를 참고하십시오.

- `docs/migrations/002_six_status_lifecycle.sql` — `.status` CHECK 제약을 3개 값 → 6개 값으로 확장. 기존 3개 값을 나열하는 CHECK 제약을 이름에 의존하지 않고 찾아 교체(멱등). 데이터·정책·권한 변경 없음.
- `docs/migrations/002_six_status_lifecycle.rollback.sql` — 3개 값 CHECK로 되돌리기. `대기`/`QA 검증중`/`HOLD` 행이 하나라도 있으면 **아무것도 바꾸지 않고 중단**하며, 헤더에 매핑 권장안(`대기`→`진행중`, `QA 검증중`→`진행중`, `HOLD`→`내 차례`)을 기록.
- `docs/migrations/003_report_status_provenance.PROPOSAL.sql` — **PRE-APPROVAL 설계 제안(미실행)**
  - `status_source`(`agent_self_report` | `pm_update` | `owner_update`) · `status_updated_at` · `status_updated_by` · `status_basis` 컬럼과 append-only 이력 테이블 `ai_office_report_status_history`.
  - 트리거 `ai_office_reports_status_guard`: INSERT 시 provenance를 서버가 스탬프, 상태 변경은 승인된 RPC 경로(transaction-local 플래그)에서만 허용, 그 외 UPDATE는 provenance 고정.
  - RPC `ai_office_update_report_status(p_report_id, p_status, p_basis)`: 기존 보고 **한 건을 제자리에서** 갱신(중복 PM 보고 금지), `summary`/`detail`/`agent`/`department`는 변경 불가. 행위자는 요청 본문이 아니라 JWT/토큰에서 서버가 판정(교차 에이전트 위조 차단). 오너 JWT만 모든 상태 가능, (선택·기본 비활성) `can_triage_status` 에이전트 토큰은 `완료` 제외하고 가능. anon은 기본적으로 실행 권한 없음.
  - 기존 RLS 정책은 변경하지 않으며, 이력 테이블은 오너 SELECT 전용 RLS.

## 4. UI 변경 요약

유지한 것: 다크 테마, 모바일 드로어(햄버거 → `업무 보고` / `에이전트 연결`), 컴팩트 상단 헤더(`+ 보고 작성` 버튼 없음), 보고 상세 팝업 + 복사 버튼, `에이전트 연결` 탭, 15초 자동 새로고침.

바뀐 것:

- **상태 배지**: 6개 톤 클래스 `status s-{tone}` + 색 점. 목록 카드와 상세 팝업 모두 동일.
- **상태 필터 탭**: `전체` + 6개 상태 = 7개. `role="group" aria-label="상태 필터"`, 각 버튼 `aria-pressed`. 좁은 화면에서는 2줄로 자연 줄바꿈.
- **상단 통계**: `전체 보고` + 6개 상태 = 7개 카운터. 값은 항상 최근 보고 전체 기준(부서/검색 필터와 무관), 상태 값이 정확히 일치하는 행만 셈.
- **필터 조합**: 상태 탭 × 부서 select × 검색어(에이전트·부서·요약·세부내용) — 기존 규칙 유지, 조합 결과와 건수 일치.
- **빈 상태**: 필터가 걸린 결과 0건이면 "조건에 맞는 업무 보고가 없습니다" + 현재 조건 요약(상태/부서/검색) + `필터 초기화` 버튼. 데이터가 아예 없으면 기존과 같이 "표시할 업무 보고가 없습니다".
- **오류 처리**: 보고 조회 실패로 목록이 비면 "업무 보고를 불러오지 못했습니다" 오류 빈 상태(+ `다시 시도`)로 표시하고 "표시할 업무 보고가 없습니다"로 위장하지 않음. 기존 데이터가 있는 상태에서 새로고침만 실패하면 오류 배너 + 기존 행 유지. 실패한 쓰기는 성공 문구를 띄우지 않음(기존 동작 유지).
- **새로고침 안전성**: 진행 중 새로고침 중복 방지(버튼 비활성 + ref 가드, 요청 1회), 상세 팝업은 `viewingId`로 목록에서 파생되어 새로고침으로 행이 사라지면 자동으로 닫힘.
- **긴 제목/라벨**: 요약·메타(에이전트/부서) `overflow-wrap:anywhere`. 긴 한글/공백 없는 영문 토큰/긴 에이전트·부서 이름에서 가로 넘침 없음(검증됨).
- **상태 변경 이력 · 주체 섹션**: 보고 상세 팝업에 `상태 변경 이력 · 주체` 섹션을 표시합니다. 003 provenance/이력 메타데이터(선택 필드)가 없는 현재 라이브 스키마 응답에서는 `변경 주체: 보고 등록 기준 · 상세 이력 DB 미적용` 폴백을 정직하게 보여주고, 메타데이터가 있으면(모의/향후 003 적용) 변경 주체(`오너 확인`/`PM 검증`/`에이전트 자기보고`)·행위자·시각·근거와 전환 이력 행(`from → to`, 행위자 종류·이름, 근거, 시각)을 표시합니다. 섹션에는 `완료 · QA PASS 오너 전용` 배지와 권한 안내 문구가 항상 함께 표시됩니다.
- **라이브 스키마 호환**: `getOffice()`의 `ai_office_reports` select 컬럼 목록은 변경하지 않아 미적용 DB 컬럼을 조회하지 않습니다. 이력/행위자 메타데이터는 응답 행에 선택 필드로 존재할 때만 렌더링됩니다.
- 보고 작성 모달(현재 UI에서 여는 버튼 없음)의 상태 select와 `writeOffice("report")` 검증도 6개 값 + `assertStatusAuthority("owner", ...)`로 동기화하고, 모달에 `'완료'는 독립 QA PASS를 확인한 오너만 지정할 수 있습니다...` 안내를 표시합니다. 에이전트 연결 지시문의 보고 POST 예시도 `"status":"QA 검증중"`으로 바꾸고 `완료`/QA_PASS를 직접 선언하지 말라고 명시합니다. 단, 새 3개 상태 쓰기는 `002` 적용 전까지 DB CHECK에 막히며 그 오류는 실패로 표시됨.

### 상단 통계 레이아웃 — **Option A (2줄 4+3 그리드) 확정**

오너가 Option A를 확정해 임시 `?stats=grid|strip|collapse` 쿼리 스위치와 미선택 B/C 마크업·CSS를 제거했습니다. 이제 `.stats.opt-grid` 하나만 남습니다.

- **모바일(~739px)**: 12열 그리드, 첫 줄 4개(각 3칸: 전체·대기·진행중·QA 검증중), 둘째 줄 3개(각 4칸: HOLD·내 차례·완료). 빈칸·가로 스크롤 없음, 320px까지 넘침·잘림 0.
- **740px 이상**: 7칸 1줄(`repeat(7, minmax(0,1fr))`).
- 숨는 지표 없음. 기존 1줄 4칸 대비 세로 약 88px 증가.

## 5. 검증 결과 (헤드리스 Chromium, 합성 데이터만, 로컬 정적 서버 + Supabase API 목)

- 스크립트(작업 워크스페이스, 저장소 밖): `/workspace/tmp/ai-office-status6-final-verify/{harness.cjs,verify-status6.cjs,verify-delete.cjs,verify-authority.cjs}`
- 결과: `verify-status6.cjs` **120/120 PASS**, `verify-delete.cjs` **97/97 PASS**(4 뷰포트 × 23 + 권한 경계 5), `verify-authority.cjs` **26/26 PASS**
- 콘솔 오류: 정상 시나리오 전부 `console.error` 0 / `pageerror` 0. 실패 주입 시나리오(모의 HTTP 500/네트워크 abort)에서 브라우저가 자동 기록하는 `Failed to load resource ...` 줄 외의 오류는 0.

| 항목 | 결과 | 근거 |
| --- | --- | --- |
| 4 뷰포트(`320×568`, `390×844`, `844×390`, `1280×720`) 로드·가로 넘침 0 | PASS | 문서/바디 `scrollWidth == innerWidth`, 통계·모달·이력 컨테이너 넘침 0 |
| 6개 상태 배지 색상(6개 톤, 배경·글자 쌍별 상이, 색 점 존재) | PASS | 계산 스타일이 토큰 표와 일치, 중복 0 |
| **Option A 확정**: 통계 7개 라벨·건수(`14 / 2 / 3 / 2 / 1 / 2 / 4`), 줄 배치(모바일 4+3, 740px+ 7×1), 라벨 잘림/줄바꿈/카드 넘침 0 | PASS | 4 뷰포트 모두. `.stats.opt-grid`만 존재, `?stats=strip|collapse` 쿼리를 붙여도 동일 레이아웃(스위치 제거 확인) |
| 상태 탭 7개: 각 탭 클릭 시 표시 건수·상태 일치, `aria-pressed`/시각 선택 1개 | PASS | 390/320 각각 7개 탭 검증 |
| 상태 × 부서 × 검색 조합 매트릭스(390/320 각 48조합) | PASS | 기대 집합(스크립트가 데이터로 독립 계산)과 요약 목록 완전 일치 |
| 빈 상태(필터 결과 0) + 조건 요약 + `필터 초기화` 동작, 데이터 0건 상태, 보고 조회 실패 → 오류 빈 상태 + `다시 시도` 복구, 새로고침 실패 배너 + 기존 행 유지 | PASS | 실패를 "없습니다"로 위장하지 않음 |
| 새로고침 안전성(진행 중 버튼 비활성, 요청 1회), 실패한 쓰기(에이전트 비활성화 500 모의) → 성공 문구 없음 | PASS | - |
| 상세 팝업: 열기(카드 클릭/`세부 내용 보기`), 상태 배지 톤, 링크, 복사 → `복사됨` + 클립보드 내용 일치, Esc/바깥 클릭 닫기 | PASS | HOLD(빨강)·QA 검증중(보라) 팝업 각각 확인 |
| **PR #2 병합 회귀**: 세부 내용 없는 보고도 카드 클릭·`세부 내용 보기`로 팝업 열림(`세부 내용이 없습니다.`, 복사 버튼 없음), 복사 버튼 동작 유지 | PASS | 4 뷰포트 |
| **상태 변경 이력·주체 폴백**: 라이브 스키마 응답(003 메타데이터 없음)에서 `변경 주체: 보고 등록 기준 · 상세 이력 DB 미적용` 표시, provenance/이력 목록 없음, `완료 · QA PASS 오너 전용` 배지와 권한 안내 문구 표시 | PASS | 390 상세 팝업 스크린샷 `mobile-390-detail-no-history-fallback.png` |
| **상태 변경 이력·주체 표시(모의 003 메타데이터)**: 변경 주체(`오너 확인`/`PM 검증`/`에이전트 자기보고`)·행위자·시각·근거 + 전환 4행(`대기 → 진행중`→`진행중 → QA 검증중`→`QA 검증중 → HOLD`→`HOLD → QA 검증중`, 행위자 종류·이름, 근거, 타임스탬프) 정확히 렌더링, 4 뷰포트에서 모달·이력 넘침/겹침 0, `보고 삭제` 버튼 가시 | PASS | `mobile-390-detail-history-and-delete.png`, `m320/land844/pc1280-detail-history.png` |
| **전환 권한 가드(에이전트 자기선언 금지)**: `assertStatusAuthority('agent', '완료')`/`QA_PASS`(변형 5종) → `StatusAuthorityError(code=status_authority)`로 차단 + 오너 전용 메시지, `canSetReportStatus('agent','완료'/'QA_PASS'/'내 차례') === false`, 에이전트 허용 4개 상태만 통과, PM `완료`/QA_PASS 차단, 오너 6개 전체 허용·QA_PASS는 상태 값 아님 | PASS | `verify-authority.cjs` (statuses.ts를 TypeScript로 메모리 변환해 실제 검증기 실행) |
| **SQL 003 제안 가드(미실행·NOT_TESTED)**: 트리거 non-owner INSERT `완료` → `42501`, RPC PM `완료`·`QA_PASS` → `42501`, `authenticated` 실행 전용(anon 회수), 적용 후 검증 시나리오 명시 | PASS | `verify-authority.cjs` 정적 단언 |
| 에이전트 연결 프롬프트 보고 예시 `"status":"QA 검증중"` + `완료`/QA_PASS 자기선언 금지 문구, 보고 작성 모달 안내 문구·배포 번들 포함 | PASS | `verify-authority.cjs` 소스·번들 검사 |
| **PR #2 보고 삭제 회귀 전체(4 뷰포트)**: 빈 상세 보고 팝업·복사, 확인 모달 문구(`이 보고서만 삭제됩니다. 삭제 후 복구할 수 없습니다.`), 취소/ESC/배경, 삭제 성공 + 카운트/필터/스크롤 유지, 0행/401/403/404/500/네트워크/2행/ID 불일치/잘못된 JSON/잘못된 UUID 오류 + 다시 시도, 중복 클릭 가드, 15초 자동 새로고침 race guard, 인증 경계 | PASS | `verify-delete.cjs` 97/97 |
| 드로어 열림 + `업무 보고`/`에이전트 연결` 이동, 에이전트 4명(키 활성 3/비활성 1) + 연결 안내 패널, `+ 보고 작성` 버튼 없음, 긴 제목·토큰 줄바꿈, 알 수 없는 상태 회색 배지 | PASS | - |

### NOT_TESTED (실환경 확인 필요)

- 실제 Supabase DB에 대한 `002`/롤백/`003` 실행 및 문법·권한·동시성 검증(특히 non-owner INSERT `완료` 차단과 RPC `QA_PASS` 거부의 실 DB 동작).
- 실제 제약 이름·정책 정의·함수 시그니처·`reports.id` 타입·토큰 검증식·`pgcrypto` 스키마.
- 실제 로그인 세션/실데이터에서의 동작(이번 검증은 세션 저장소 주입 + API 목 + 합성 행 14건/20건).
- 실제 모바일 기기(iOS Safari/Android Chrome) 렌더링 — 헤드리스 Chromium 뷰포트 에뮬레이션만 수행.
- 스크린리더 실기기 낭독(역할/`aria-*` 속성은 DOM에서 확인).
- `003` 적용 후 실 DB가 내려주는 provenance·이력 메타데이터와 UI 표시의 실제 연동(현재는 합성 메타데이터로만 검증).
- `003` 적용 후 PM 토큰 경로(선택 기능, 기본 비활성).

## 6. 변경 파일

- `web/src/statuses.ts` (신규) — 6개 상태 정의(값/톤/의미) + 전환 권한 검증기(`assertStatusAuthority`, `canSetReportStatus`, `isOwnerOnlyStatus`, `isQaPassDeclaration`, `StatusAuthorityError`, `statusSourceLabel`, `actorKindLabel`, `STATUS_AUTHORITY_NOTE`)
- `web/src/api.ts` — 보고 상태 검증 6개 값으로 확장, 보고 작성 시 `assertStatusAuthority("owner", ...)`, 상태 목록·검증기 재수출. PR #2의 `deleteReport()`·`ReportDeleteError`·UUID 검증·엄격 성공 판정 그대로 유지
- `web/src/office.tsx` — 배지 톤, 상태 탭 7개, 통계 7개 **Option A(4+3/7×1) 단일 레이아웃**, 빈/오류 상태, `viewingId` 파생, `StatusHistorySection`(폴백 + provenance/이력 렌더링), 보고 작성 모달 권한 안내, `guideText` 보고 예시/권한 문구 갱신. PR #2의 보고 삭제 버튼·확인 모달·중복 클릭 가드·60초 삭제 ID 가드·토스트·모든 보고 클릭 가능 동작 그대로 유지
- `web/src/style.css` — `.status.s-*`, `.statIcon.*` 톤, `.stats.opt-grid`(Option A) 전용, `.statusHistory*` 스타일, 줄바꿈 보강 + PR #2 `.reportModalFoot`/`.reportDeleteBtn`/`.confirm*`/`.toast` 스타일 유지 (Option B/C·`statsToggle` 제거)
- `index.html`, `assets/index-DzILbGi2.js`, `assets/index-DdySJe4f.css` — `npm run build` 산출물을 루트로 복사(이전 빌드 해시 번들 제거, 기타 레거시 자산 보존)
- `docs/six-status-lifecycle.md`, `docs/migrations/README.md`, `docs/migrations/002_six_status_lifecycle.sql`, `docs/migrations/002_six_status_lifecycle.rollback.sql`, `docs/migrations/003_report_status_provenance.PROPOSAL.sql` (권한 가드 강화)
- `supabase/migrations/` (PR #2 보고 삭제 초안) — 그대로 유지
- 스크린샷: `/workspace/art/ai-office-status6-final/` (`mobile-390-option-a-merged.png`, `mobile-320-option-a-merged.png`, `landscape-844-option-a-merged.png`, `pc-1280-option-a-merged.png`, `mobile-390-detail-history-and-delete.png`, `mobile-390-detail-no-history-fallback.png` 외 상세/확인 모달 캡처)

## 7. 오너 결정이 필요한 항목

1. ~~상단 통계 레이아웃~~ → **Option A(2줄 4+3, 740px+ 7×1) 확정·적용 완료**. `?stats=` 스위치와 B/C CSS·마크업 제거.
2. **`002` 적용 시점**: 병합 후 별도로 Supabase에서 실행할지(미실행 상태에서는 새 3개 상태 값 쓰기가 DB CHECK로 거부됨), 롤백 매핑을 승인할지.
3. **`003` 승인 범위**: 오너 전용 RPC만 허용(기본)으로 갈지, PM(ChatGPT) 에이전트 토큰 경로(`can_triage_status` + anon 실행 허용)까지 열지, 이력 테이블을 지금 도입할지. 003은 에이전트 자기보고의 `완료` INSERT와 PM의 `완료`/`QA_PASS`를 모두 차단하도록 작성됨.
4. **전환 규칙 강제 범위**: 2절 전환 표 중 `완료`/QA_PASS 오너 전용은 이 PR에서 검증기·SQL 제안으로 명시했고, 그 외 허용되지 않은 전환(예: `대기`→`완료`)을 DB에서 추가 강제할지는 미정.
5. **UI 후속**: 오너용 상태 변경 버튼/근거 입력 UI(현재 상세 팝업은 이력·주체 표시 전용) — 이번 PR 범위 밖(후속). `003` 적용 후 실제 provenance/이력 SELECT 연동도 후속.
