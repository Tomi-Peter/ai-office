// Single source of truth for the 6-status AI Office report lifecycle.
// Keep in sync with docs/migrations/002_six_status_lifecycle.sql (status CHECK list),
// docs/migrations/003_report_status_provenance.PROPOSAL.sql (transition authority guard)
// and web/src/style.css (.status.s-* / .statIcon.* tone tokens).
//
// The first three historical values ('완료', '진행중', '내 차례') keep their exact spelling
// so existing ai_office_reports rows stay valid without reclassification.
//
// `value` is the internal DB/API status stored in ai_office_reports.status and used in
// authority guards and history rows. It must never change here.
//
// The UI shows 전체 + 5 statuses only: 대기 · 진행중 · QA 검증중 · HOLD · 완료. Legacy rows
// stored as '내 차례' stay untouched in the DB and are bucketed into HOLD for counting,
// filtering and badges (see displayStatus); the raw status is kept inside the detail modal.
export const REPORT_STATUS_META = [
  {value:"대기", label:"대기", tone:"gray", meaning:"요청 등록 후 착수 증거 없음"},
  {value:"진행중", label:"진행중", tone:"blue", meaning:"개발 착수 확인"},
  {value:"QA 검증중", label:"QA 검증중", tone:"purple", meaning:"후보 제출 · 개발자 자체검증 완료"},
  {value:"HOLD", label:"HOLD", tone:"red", meaning:"결함 · 필수 NOT_TESTED · 승인 기준 미충족"},
  {value:"내 차례", label:"HOLD", tone:"red", meaning:"레거시 오너 승인 대기 — 화면에서는 HOLD로 합산 표시"},
  {value:"완료", label:"완료", tone:"green", meaning:"필수 검증 PASS + 해당 작업 승인 완료"},
] as const;

/** Statuses rendered in the UI (stat cards, filter tabs, compose select): the 5 visible statuses. */
export const UI_STATUS_META = REPORT_STATUS_META.filter(m=>m.value!=="내 차례");
export const UI_STATUS_VALUES: readonly ReportStatus[] = UI_STATUS_META.map(m=>m.value);

/** Maps a stored status to the status shown in the UI: legacy '내 차례' counts and shows as 'HOLD'. */
export function displayStatus(status: string): string {
  return status==="내 차례" ? "HOLD" : status;
}

export type ReportStatus = (typeof REPORT_STATUS_META)[number]["value"];
export type StatusTone = (typeof REPORT_STATUS_META)[number]["tone"];

/** Lifecycle order: 대기 → 진행중 → QA 검증중 → HOLD → 내 차례 → 완료 */
export const REPORT_STATUS_VALUES: readonly ReportStatus[] = REPORT_STATUS_META.map(m=>m.value);

export function isReportStatus(value: unknown): value is ReportStatus {
  return typeof value === "string" && (REPORT_STATUS_VALUES as readonly string[]).includes(value);
}

export function statusMeta(status: string): {value:string; label:string; tone:StatusTone; meaning:string} {
  return REPORT_STATUS_META.find(m=>m.value===status) ?? {value:status, label:status, tone:"gray", meaning:"알 수 없는 상태"};
}

/** Display-only label for a status value (legacy '내 차례' → 'HOLD'). Unknown values render as-is. */
export function statusLabel(status: string): string {
  return statusMeta(status).label;
}

/** CSS tone token used by `.status.s-{tone}` badges; unknown values fall back to neutral gray. */
export function statusTone(status: string): StatusTone {
  return statusMeta(status).tone;
}

// ---------------------------------------------------------------------------
// Status transition authority — agent self-report vs PM/owner verification
// ---------------------------------------------------------------------------
// - owner: authenticated office owner. The only actor allowed to set '완료'
//   (final completion) and only after independent QA PASS + approval.
// - pm: triage-capable PM agent token (003 SQL: ai_office_agents.can_triage_status).
//   May verify/move a report to any state except '완료'.
// - agent: regular agent using x-office-token self-report. May report progress up
//   to 'QA 검증중' (candidate submitted / developer self-verification) but must
//   never self-declare QA_PASS, '내 차례' (owner approval pending) or '완료'.
export type StatusActorKind = "owner" | "pm" | "agent";

export const STATUS_ACTOR_LABEL: Record<StatusActorKind, string> = {
  owner: "오너",
  pm: "PM",
  agent: "에이전트 자기보고",
};

/** 003 provenance values (status_source / actor_kind) → human-readable label. */
export const STATUS_SOURCE_LABEL: Record<string, string> = {
  owner_update: "오너 확인",
  pm_update: "PM 검증",
  agent_self_report: "에이전트 자기보고",
};

export function statusSourceLabel(source?: string | null): string {
  if (!source) return "";
  return STATUS_SOURCE_LABEL[source] ?? source;
}

export function actorKindLabel(kind?: string | null): string {
  if (!kind) return "";
  if (kind === "agent_self_report") return STATUS_ACTOR_LABEL.agent;
  return STATUS_ACTOR_LABEL[kind as StatusActorKind] ?? kind;
}

/** '완료' is owner-only: agents and PM must never self-declare completion or QA_PASS. */
export const OWNER_ONLY_STATUSES: readonly ReportStatus[] = ["완료"];

/** Allowed status values per actor. Mirrors the 003 trigger + RPC guard. */
export const ACTOR_ALLOWED_STATUSES: Record<StatusActorKind, readonly ReportStatus[]> = {
  owner: REPORT_STATUS_VALUES,
  pm: ["대기", "진행중", "QA 검증중", "HOLD", "내 차례"],
  agent: ["대기", "진행중", "QA 검증중", "HOLD"],
};

export function isOwnerOnlyStatus(status: unknown): boolean {
  return isReportStatus(status) && OWNER_ONLY_STATUSES.includes(status);
}

/** Accepts informal QA_PASS / QA 검증 완료 wording so it can be rejected explicitly. */
export function isQaPassDeclaration(value: unknown): boolean {
  return typeof value === "string" && /^(qa[_\s-]?pass|qa\s*검증\s*완료)$/i.test(value.trim());
}

export class StatusAuthorityError extends Error {
  readonly code = "status_authority";
  readonly actor: StatusActorKind;
  readonly status: string;
  constructor(actor: StatusActorKind, status: string, message: string) {
    super(message);
    this.name = "StatusAuthorityError";
    this.actor = actor;
    this.status = status;
  }
}

export function canSetReportStatus(actor: StatusActorKind, status: unknown): boolean {
  return isReportStatus(status) && ACTOR_ALLOWED_STATUSES[actor].includes(status);
}

export function statusAuthorityMessage(actor: StatusActorKind, status: unknown): string {
  if (isQaPassDeclaration(status)) {
    return actor === "owner"
      ? "QA_PASS는 보고 상태 값이 아닙니다. 오너는 독립 QA PASS를 확인한 뒤 '완료'를 지정하세요."
      : "QA_PASS(최종 QA 통과)는 독립 검증을 마친 오너만 확정할 수 있습니다. 에이전트는 'QA 검증중'(후보 제출)까지만 보고할 수 있습니다.";
  }
  if (!isReportStatus(status)) return "허용되지 않은 보고 상태입니다.";
  if (status === "완료") return "완료 상태는 독립 QA PASS를 확인한 오너만 지정할 수 있습니다. 에이전트·PM은 완료나 QA_PASS를 스스로 선언할 수 없습니다.";
  if (status === "내 차례") return "승인 대기('내 차례') 상태는 PM 또는 오너가 검증 후 지정할 수 있습니다.";
  return "이 행위자는 해당 상태로 변경할 수 없습니다.";
}

/** Throws StatusAuthorityError when the actor is not allowed to declare the status. */
export function assertStatusAuthority(actor: StatusActorKind, status: unknown): asserts status is ReportStatus {
  if (!isReportStatus(status)) {
    throw new StatusAuthorityError(actor, String(status), isQaPassDeclaration(status) ? statusAuthorityMessage(actor, status) : "허용되지 않은 보고 상태입니다.");
  }
  if (!canSetReportStatus(actor, status)) throw new StatusAuthorityError(actor, status, statusAuthorityMessage(actor, status));
}

/** UI note shown in the detail history section and report compose modal. */
export const STATUS_AUTHORITY_NOTE = "'완료'는 독립 QA PASS를 확인한 오너만 지정할 수 있습니다. 에이전트는 'QA 검증중'(후보 제출)까지만 보고합니다.";
