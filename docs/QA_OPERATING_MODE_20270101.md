# PM-QA 운영 계약 (PM-QA-OPERATING-MODE-20270101)

- **상태**: 사용자 승인(2027-01-01) 완료 · 문서 반영은 Draft PR (병합은 오너 별도 승인)
- **업무 ID**: `PM-QA-OPERATING-MODE-20270101`
- **승인 기록**: `[OWNER_APPROVED]` — `Tomi-Peter/ai-office#7` 댓글 `8281044012`, `Tomi-Peter/sword-rune#52` 댓글 `8281044521`
- **기준**: `main` `6d00254ddaa01af71ed68153b4a3826ce3ca95f3`
- **대응 문서**: `Tomi-Peter/sword-rune` `docs/development-plan/QA_OPERATING_MODE_20270101.md` (같은 계약을 저장소별로 기록)

이 문서는 2027-01-01 오너가 승인한 운영 계약이다. `README.md`의 Agent roles 등 기존 서술 중 이 계약과 다른 부분은 이 계약이 우선한다. 이 PR은 문서 추가만 하며 앱 코드·DB·기존 데이터는 변경하지 않는다.

## 1. 역할

| 주체 | 역할 |
|---|---|
| 오너(Tomi) | 범위 결정, 최종 승인, `main` 병합, 배포, 프로덕션 DB·권한 변경 승인 |
| ChatGPT | PM 및 **선택적 위험 기반 독립 QA** |
| Pickle | 개발 및 **자체 QA 책임자** |

- 독립 QA는 신규 중대 위험 또는 명시 요청 중심으로 수행하고, 실제 검증 범위와 미검증(`NOT_TESTED`)을 구분해 기록한다.
- ChatGPT의 QA 응답, 사용량, 브라우저 환경 부재는 개발 진행의 필수 차단 조건이 **아니다**.

## 2. 기본 품질 게이트

1. **GitHub Actions 자동 품질 게이트** (저장소별 워크플로: `Sword-Rune QA`, `Regression Guard` 등)
2. **Pickle 자체 QA**: `tsc --noEmit`, `vitest`, 결정론적 2회 빌드 SHA 비교, headless Chromium 실제 터치

자체 QA는 실행 결과와 미검증 항목을 구분해 PR 본문과 GitHub에 기록한다.

## 3. 심각도 규칙

| 심각도 | 정의 | 처리 |
|---|---|---|
| **P0** | 실행 불가 / 데이터 손실 | **출시 차단(release blocker)**. 즉시 수정·재검증 전에는 릴리스하지 않는다. |
| **P1** | 핵심 기능 오류 | 해당 기능을 수정하고 재검증한다. **다른 개발은 계속 진행**한다. |
| **P2** | 개선 항목 | 개선 목록(backlog)에 기록 |
| **P3** | 경미한 개선 항목 | 개선 목록(backlog)에 기록 |

- 기존 `HOLD` 판정은 소급해 `PASS`로 바꾸지 않는다. 과거 판정·기록·실제 배포 상태를 소급 변경하지 않는다.

## 4. 승인·보고 규칙

- **최종 승인 게이트**: `main` 병합, 운영 배포, 프로덕션 DB 및 스키마·권한 변경은 오너의 명시 승인이 필요하다.
- 이미 승인된 범위 안의 후속 개발(브랜치 생성·구현·자체 QA·CI 실행·Draft PR 제출)은 반복 승인을 요구하지 않는다.
- **GitHub가 단일 원본(Single Source of Truth)**이다. 업무 지시·상태·개발 결과·QA 판정은 GitHub Issue/PR/댓글에만 기록하고, 같은 내용을 AI Office(Supabase 보고·메시지)에 중복 보고하지 않는다.
- AI Office는 GitHub 최신 내용을 읽어 표시하는 역할만 한다(읽기 전용, `ai-office#7`). 브라우저에 PAT·서비스 키 등 비밀을 포함하지 않는다.
- Supabase `reports`/`messages`의 기존 기록은 역사 기록으로 보존한다. 이 계약으로 삭제·일괄 수정·RLS/스키마 변경을 하지 않는다.

## 5. 이 PR의 범위와 검증 상태

**추가 파일**
- `docs/QA_OPERATING_MODE_20270101.md` (이 문서)

**변경하지 않은 것**
- 앱 소스(`web/`, `assets/`, `index.html`, `recover.html`), Supabase 마이그레이션·DB, 기존 `HOLD`/`PASS` 판정, `main` 및 배포

**확인한 사실 (2027-01-01)**
- 베이스 `main` = `6d00254ddaa01af71ed68153b4a3826ce3ca95f3`
- diff는 이 문서 1개 파일 추가뿐임을 확인

**NOT_TESTED**
- 앱 코드·DB를 변경하지 않아 앱 빌드·테스트·배포는 대상이 아니다.
- 실제 운영 배포 및 프로덕션 DB 변경은 하지 않았고, 오너 별도 승인 전에는 하지 않는다.
