// Single source of truth for the 5-status AI Office screen contract (PR #8, Issue #7).
//
// The UI exposes ONLY 5 statuses: 대기 · 진행중 · QA 검증중 · HOLD · 완료 (plus the '전체' filter).
// Legacy Supabase rows may still carry the old DB value '내 차례' (from the 6-status lifecycle).
// They are NEVER modified in the database here; for display, aggregation, filters and badges
// they are mapped to 'HOLD' via normalizeReportStatus(). The old 6-status owner-wait label is
// intentionally not shipped in this bundle: no 6th status, no extra summary tile, no filter
// tab and no form option.
//
// Keep the 5 tone tokens in sync with web/src/style.css (.status.s-* / .statIcon.*).
export const REPORT_STATUS_META = [
  {value:"대기", label:"대기", tone:"gray", meaning:"요청 등록 후 착수 증거 없음"},
  {value:"진행중", label:"진행중", tone:"blue", meaning:"개발 착수 확인"},
  {value:"QA 검증중", label:"QA 검증중", tone:"purple", meaning:"후보 제출 · 개발자 자체검증 완료"},
  {value:"HOLD", label:"HOLD", tone:"red", meaning:"결함 · 필수 NOT_TESTED · 승인 기준 미충족"},
  {value:"완료", label:"완료", tone:"green", meaning:"필수 검증 PASS + 해당 작업 승인 완료"},
] as const;

export type ReportStatus = (typeof REPORT_STATUS_META)[number]["value"];
export type StatusTone = (typeof REPORT_STATUS_META)[number]["tone"];

/** Lifecycle order: 대기 → 진행중 → QA 검증중 → HOLD → 완료 */
export const REPORT_STATUS_VALUES: readonly ReportStatus[] = REPORT_STATUS_META.map(m=>m.value);

/** Legacy DB-only status values mapped for UI display/aggregation. Never written back to DB. */
const LEGACY_STATUS_DISPLAY_MAP: Record<string, ReportStatus> = {"내 차례":"HOLD"};

/** Maps a legacy DB status value to the visible 5-status contract ('내 차례' → 'HOLD'). */
export function normalizeReportStatus(status: string): string {
  return LEGACY_STATUS_DISPLAY_MAP[status] ?? status;
}

// PR #6 (5-status simplification) named exports, kept as aliases of the same 5-status contract:
// stat cards, filter tabs and the compose select render UI_STATUS_META / UI_STATUS_VALUES only
// (전체 + 5 statuses), and every stored status is bucketed through displayStatus() so legacy
// '내 차례' rows count and show as HOLD.
/** Statuses rendered in the UI (stat cards, filter tabs, compose select): the 5 visible statuses. */
export const UI_STATUS_META = REPORT_STATUS_META;
export const UI_STATUS_VALUES: readonly ReportStatus[] = REPORT_STATUS_VALUES;

/** Maps a stored status to the status shown in the UI: legacy '내 차례' counts and shows as 'HOLD'. */
export function displayStatus(status: string): string {
  return normalizeReportStatus(status);
}

export function isReportStatus(value: unknown): value is ReportStatus {
  return typeof value === "string" && (REPORT_STATUS_VALUES as readonly string[]).includes(value);
}

export function statusMeta(status: string): {value:string; label:string; tone:StatusTone; meaning:string} {
  const visible = normalizeReportStatus(status);
  return REPORT_STATUS_META.find(m=>m.value===visible) ?? {value:visible, label:visible, tone:"gray", meaning:"알 수 없는 상태"};
}

/** Display label for a status value. Legacy '내 차례' displays as 'HOLD'. Unknown values render as-is. */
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
//   never self-declare QA_PASS or '완료'.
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

/** Allowed status values per actor. Mirrors the DB trigger + RPC guard for the 5-status screen. */
export const ACTOR_ALLOWED_STATUSES: Record<StatusActorKind, readonly ReportStatus[]> = {
  owner: REPORT_STATUS_VALUES,
  pm: ["대기", "진행중", "QA 검증중", "HOLD"],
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
