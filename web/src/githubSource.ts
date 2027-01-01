// Read-only GitHub source layer for AI Office (Issue #7 · AI-OFFICE-GITHUB-SOURCE-20270101).
//
// - Public, unauthenticated GitHub REST API reads only: no PAT, service key, secret or write call.
// - Exact two-repository allowlist: Tomi-Peter/sword-rune, Tomi-Peter/ai-office.
// - Status comes ONLY from explicit leading markers on the current HEAD SHA:
//     [WORK_REQUEST] / [OWNER_APPROVED] -> 대기
//     [WORK_STARTED]                    -> 진행중
//     [QA_READY]                        -> QA 검증중
//     [QA_HOLD]                         -> HOLD
//     [QA_PASS]                         -> QA 검증중 (note: "QA PASS (최종 승인 대기)")
//     [FINAL_APPROVED] + [WORK_COMPLETED] (same current HEAD + same 업무 ID) -> 완료
//   Plain comments, stale-SHA markers, closed/merged state and unmarked legacy issues are NEVER
//   guessed into PASS/완료. Unmarked issues are skipped (not shown as tasks) and counted honestly.
// - Marker trust (QA PR #8 P1 fix):
//   * Every marker carrying an 업무 ID must equal the item's exact 업무 ID. Privileged verdicts
//     and approvals must include that exact 업무 ID; a mismatched or ambiguous marker is ignored.
//   * [QA_PASS]/[QA_HOLD] that reference a handoff comment ID must match the item's latest
//     valid [QA_READY] comment ID; a mismatch (e.g. 인계 ID 999) is ignored.
//   * Privileged transitions [QA_PASS], [QA_HOLD], [OWNER_APPROVED], [FINAL_APPROVED],
//     [WORK_COMPLETED] are accepted ONLY from the repository owner
//     (user.login.toLowerCase() === repoOwner.toLowerCase() OR author_association === 'OWNER').
//     Any other author (NONE/CONTRIBUTOR/MEMBER/COLLABORATOR/FIRST_* etc.) or missing author
//     is rejected: an untrusted author can never promote an item to PASS/OWNER_APPROVED/완료.
//   * Linked issue/PR entries sharing an 업무 ID (or an explicit issue ref from the PR body) merge
//     by valid explicit marker timestamp/priority — never by raw updated_at of plain comments.
//   * Closed PRs are queried with a bounded state=closed single page solely to surface PRs that
//     carry BOTH trusted explicit [FINAL_APPROVED] and [WORK_COMPLETED] on the same 업무 ID and
//     matching HEAD SHA. closed/merged alone never infers 완료.
// - Conditional requests (ETag / If-None-Match) + localStorage cache; a 304 response does not
//   consume the unauthenticated 60 req/hour rate limit. Retry-After / X-RateLimit-* / 403 / 429
//   and network failures degrade to a stale cached snapshot with an honest polling status.
// - This is polling, not a realtime webhook.

export const GITHUB_API_BASE = "https://api.github.com";
export const ALLOWED_GITHUB_REPOS = ["Tomi-Peter/sword-rune", "Tomi-Peter/ai-office"] as const;
export type GitHubRepo = (typeof ALLOWED_GITHUB_REPOS)[number];
export const GITHUB_POLL_INTERVAL_MS = 90_000;
export const GITHUB_CACHE_KEY = "ai-office:github-source:v1";

export type GitHubStatus = "대기" | "진행중" | "QA 검증중" | "HOLD" | "완료";
export const GITHUB_STATUS_VALUES: readonly GitHubStatus[] = ["대기", "진행중", "QA 검증중", "HOLD", "완료"];
export const QA_PASS_NOTE = "QA PASS (최종 승인 대기)";

export type GitHubMarkerTag =
  | "WORK_REQUEST"
  | "OWNER_APPROVED"
  | "WORK_STARTED"
  | "QA_READY"
  | "QA_HOLD"
  | "QA_PASS"
  | "FINAL_APPROVED"
  | "WORK_COMPLETED";

export const STANDARD_MARKER_TAGS: readonly GitHubMarkerTag[] = [
  "WORK_REQUEST",
  "OWNER_APPROVED",
  "WORK_STARTED",
  "QA_READY",
  "QA_HOLD",
  "QA_PASS",
  "FINAL_APPROVED",
  "WORK_COMPLETED",
];

const SHA_BOUND_MARKERS: ReadonlySet<GitHubMarkerTag> = new Set<GitHubMarkerTag>([
  "QA_READY",
  "QA_HOLD",
  "QA_PASS",
  "FINAL_APPROVED",
  "WORK_COMPLETED",
]);

const MARKER_STATUS: Record<GitHubMarkerTag, GitHubStatus | null> = {
  WORK_REQUEST: "대기",
  OWNER_APPROVED: "대기",
  WORK_STARTED: "진행중",
  QA_READY: "QA 검증중",
  QA_HOLD: "HOLD",
  QA_PASS: "QA 검증중",
  FINAL_APPROVED: null,
  WORK_COMPLETED: null,
};

// Conservative request caps so the unauthenticated 60 req/hour budget is not burned.
export const MAX_ITEMS_PER_REPO = 6;
export const ISSUES_PER_PAGE = 10;
export const MAX_LIST_PAGES = 2;
export const MAX_COMMENT_PAGES = 3;
export const COMMENTS_PER_PAGE = 100;
// Bounded closed-PR completion check: one page of the most recently updated closed PRs per repo.
export const CLOSED_PULLS_PER_PAGE = 6;
const REQUEST_TIMEOUT_MS = 12_000;

export type GitHubSourceErrorCode = "repo_not_allowed" | "rate_limited" | "network" | "http" | "invalid_response";

export class GitHubSourceError extends Error {
  readonly code: GitHubSourceErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly resetAt?: number;
  constructor(code: GitHubSourceErrorCode, message: string, extra?: { status?: number; retryAfterMs?: number; resetAt?: number }) {
    super(message);
    this.name = "GitHubSourceError";
    this.code = code;
    this.status = extra?.status;
    this.retryAfterMs = extra?.retryAfterMs;
    this.resetAt = extra?.resetAt;
  }
}

// ---------------------------------------------------------------------------
// Allowlist (strict)
// ---------------------------------------------------------------------------

export function isAllowedRepo(repo: string): repo is GitHubRepo {
  return typeof repo === "string" && (ALLOWED_GITHUB_REPOS as readonly string[]).includes(repo);
}

export function assertAllowedRepo(repo: string): asserts repo is GitHubRepo {
  if (!isAllowedRepo(repo)) {
    throw new GitHubSourceError("repo_not_allowed", "허용되지 않은 GitHub 저장소입니다: " + String(repo));
  }
}

/** Builds an API URL for an allowlisted repo only. Rejects any other repo or URL-shaped path. */
export function githubApiUrl(repo: string, path: string): string {
  assertAllowedRepo(repo);
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("://") || path.includes("..") || path.includes("@")) {
    throw new GitHubSourceError("repo_not_allowed", "허용되지 않은 GitHub API 경로입니다.");
  }
  return `${GITHUB_API_BASE}/repos/${repo}${path}`;
}

// ---------------------------------------------------------------------------
// Marker / business ID / SHA parsing
// ---------------------------------------------------------------------------

// Only the first non-empty line of a comment body is a marker declaration. A quoted marker buried
// inside a body (e.g. a WORK_STARTED comment quoting a previous [QA_READY] block) is ignored, and
// near-miss tags such as [QA_READY_TEST] are rejected by the look-ahead.
const LEADING_MARKER_RE = new RegExp(
  "^\\s*\\[(" + STANDARD_MARKER_TAGS.join("|") + ")\\](?=\\s|$|[—–:\\-])",
);

export function extractLeadingMarker(body: unknown): { tag: GitHubMarkerTag; line: string } | null {
  if (typeof body !== "string") return null;
  const lines = body.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = line.match(LEADING_MARKER_RE);
    if (!m) return null;
    return { tag: m[1] as GitHubMarkerTag, line: line.trim() };
  }
  return null;
}

const BUSINESS_ID_RE = /업무\s*ID\s*[:：]\s*[`*]?([A-Za-z0-9][A-Za-z0-9._-]{2,})/;

export function extractBusinessId(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const m = text.match(BUSINESS_ID_RE);
  return m ? m[1] : null;
}

const SHA_LABEL_PATTERNS = [
  /HEAD\s*SHA\s*[:：]\s*[`*]?([0-9a-f]{40})\b/i,
  /(?:현재|기준|새)\s*HEAD\s*[:：]\s*[`*]?([0-9a-f]{40})\b/i,
  /HEAD\s*[:：]\s*[`*]?([0-9a-f]{40})\b/i,
  /검증\s*대상\s*[:：]\s*[`*]?([0-9a-f]{40})\b/i,
];

export function extractHeadSha(text: unknown): string | null {
  if (typeof text !== "string") return null;
  for (const re of SHA_LABEL_PATTERNS) {
    const m = text.match(re);
    if (m) return m[1].toLowerCase();
  }
  const m = text.match(/\b[0-9a-f]{40}\b/i);
  return m ? m[0].toLowerCase() : null;
}

const TARGET_REPO_RE = /(?:대상\s*저장소|대상\s*PR|대상\s*Repo)\s*[:：]\s*(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i;

/**
 * Explicit cross-repo notice detection: an OWNER_APPROVED/WORK_REQUEST comment that names
 * another "대상 저장소:" / "대상 PR:" is a notification for that repo, not a state change here.
 */
export function extractTargetRepo(body: unknown): string | null {
  if (typeof body !== "string") return null;
  const m = body.match(TARGET_REPO_RE);
  return m ? m[1].replace(/\.git$/i, "") : null;
}

export function isCrossRepoNotice(body: unknown, repo: string): boolean {
  const target = extractTargetRepo(body);
  return !!target && target.toLowerCase() !== repo.toLowerCase();
}

// Explicit issue references in a PR body (same repo): `Ref #7`, `Closes #7`, `Fixes #7`,
// `Resolves #7`, or `원본 이슈: .../issues/7`. Used only to link an issue and PR that already
// exist as resolved tasks; never fuzzy title matching.
const ISSUE_REF_PATTERNS = [
  /\b(?:ref|refs|references|close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*#(\d+)\b/gi,
  /(?:원본\s*이슈|관련\s*이슈|상위\s*이슈|연결\s*이슈)\s*[:：]?\s*(?:https?:\/\/github\.com\/[^\s]+\/issues\/)?#?(\d+)/g,
];

export function extractLinkedIssueNumbers(body: unknown): number[] {
  if (typeof body !== "string") return [];
  const nums = new Set<number>();
  for (const re of ISSUE_REF_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n > 0) nums.add(n);
    }
  }
  return Array.from(nums);
}

// ---------------------------------------------------------------------------
// Status resolution
// ---------------------------------------------------------------------------

export type GitHubCommentInput = {
  id: number | string;
  body?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  html_url?: string | null;
  user?: { login?: string | null } | null;
  author_association?: string | null;
};

export type ResolvedGitHubStatus = {
  status: GitHubStatus;
  note: string;
  marker: GitHubMarkerTag;
  markerCommentId: string | null;
  markerAt: string | null;
  businessId: string | null;
  headSha: string | null;
  effectiveMarkers: number;
  staleShaMarkers: number;
  ignoredNoticeMarkers: number;
  ignoredUntrustedMarkers: number;
  ignoredBusinessIdMarkers: number;
  ignoredHandoffMarkers: number;
  pendingFinalApproval: boolean;
};

// Privileged transitions require a trusted author AND (when the item declares an 업무 ID)
// an explicit matching 업무 ID. QA_READY / WORK_STARTED / WORK_REQUEST may be posted by a
// developer agent account, so they are not gated on repo-owner authorship.
const PRIVILEGED_AUTHOR_MARKERS: ReadonlySet<GitHubMarkerTag> = new Set<GitHubMarkerTag>([
  "QA_PASS",
  "QA_HOLD",
  "OWNER_APPROVED",
  "FINAL_APPROVED",
  "WORK_COMPLETED",
]);

/**
 * Author trust rule for privileged transitions: the comment author must be the repo owner,
 * either by login equality (case-insensitive, from allowlisted owner/repo) or by GitHub's
 * author_association === 'OWNER'. Explicitly rejected: NONE, CONTRIBUTOR, FIRST_TIME_CONTRIBUTOR,
 * FIRST_TIMER, MEMBER, COLLABORATOR, MANNEQUIN, missing/unknown user — ambiguous authors never
 * promote a task to QA_PASS / OWNER_APPROVED / 완료.
 */
export function isTrustedAuthor(comment: GitHubCommentInput | null | undefined, repo: string): boolean {
  if (!comment) return false;
  const assoc = typeof comment.author_association === "string" ? comment.author_association.trim().toUpperCase() : "";
  if (assoc === "OWNER") return true;
  const login = comment.user && typeof comment.user.login === "string" ? comment.user.login.trim().toLowerCase() : "";
  const owner = repo.split("/")[0]?.trim().toLowerCase() ?? "";
  return !!login && !!owner && login === owner;
}

/**
 * Extracts handoff (QA_READY) comment IDs referenced by a QA_PASS/QA_HOLD comment.
 * Supports labels such as `인계 ID:`, `인계 GitHub 댓글 ID:`, `인계 댓글 ID:`, `인계:`, `인계 URL: ...#issuecomment-N`
 * and `handoff id:`/`handoff:`. UUID-shaped report IDs (e.g. 34c3d2c0-...) are not comment IDs.
 */
export function extractHandoffCommentIds(text: unknown): string[] {
  if (typeof text !== "string") return [];
  const ids = new Set<string>();
  const patterns = [
    /(?:인계(?:\s*(?:GitHub\s*)?(?:댓글|코멘트))?(?:\s*(?:ID|id|번호))?(?:\s*(?:URL|url))?|handoff(?:\s*(?:comment|댓글))?(?:\s*(?:id|ID|번호))?)\s*[:：=#]\s*(?:(?:https?:\/\/)?\S*#issuecomment-)?(\d{2,})(?![0-9A-Za-z-])/gi,
    /(?:인계(?:\s*(?:GitHub\s*)?(?:댓글|코멘트))?\s*(?:ID|id|번호|URL|url)|handoff\s*(?:comment\s*)?(?:id|ID|comment_id))\s*[:：=#]?\s*(?:(?:https?:\/\/)?\S*#issuecomment-)?(\d{2,})(?![0-9A-Za-z-])/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) ids.add(m[1]);
  }
  return Array.from(ids);
}

function commentTime(c: GitHubCommentInput): number {
  const t = c.created_at ? Date.parse(c.created_at) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function commentIdNum(c: GitHubCommentInput): number {
  const n = Number(c.id);
  return Number.isFinite(n) ? n : 0;
}

/** Deduplicates comments by id and sorts chronologically (created_at, then id). */
export function normalizeComments(comments: readonly GitHubCommentInput[]): GitHubCommentInput[] {
  const byId = new Map<string, GitHubCommentInput>();
  for (const c of Array.isArray(comments) ? comments : []) {
    if (!c || (typeof c.id !== "number" && typeof c.id !== "string")) continue;
    const key = String(c.id);
    if (!byId.has(key)) byId.set(key, c);
  }
  return Array.from(byId.values()).sort((a, b) => commentTime(a) - commentTime(b) || commentIdNum(a) - commentIdNum(b));
}

type EffectiveEvent = {
  tag: GitHubMarkerTag;
  commentId: string | null;
  at: string | null;
  sha: string | null;
  businessId: string | null;
  body: string;
};

function deriveItemBusinessId(body: string | null | undefined, ordered: readonly GitHubCommentInput[], repo: string): string | null {
  const fromBody = extractBusinessId(body);
  if (fromBody) return fromBody;
  // Prefer the most recent non-privileged marker comment (e.g. QA_READY / WORK_STARTED): its
  // 업무 ID defines the item's current round and a later QA_PASS/FINAL_APPROVED with a different
  // 업무 ID cannot hijack the item's identity.
  for (let i = ordered.length - 1; i >= 0; i--) {
    const c = ordered[i];
    if (isCrossRepoNotice(c.body, repo)) continue;
    const m = extractLeadingMarker(c.body);
    if (!m || PRIVILEGED_AUTHOR_MARKERS.has(m.tag)) continue;
    const id = extractBusinessId(c.body);
    if (id) return id;
  }
  // Fallback: majority 업무 ID across non-cross-repo comments; tie → earliest occurrence.
  const counts = new Map<string, { count: number; first: number }>();
  ordered.forEach((c, i) => {
    if (isCrossRepoNotice(c.body, repo)) return;
    const id = extractBusinessId(c.body);
    if (!id) return;
    const prev = counts.get(id);
    if (prev) prev.count++;
    else counts.set(id, { count: 1, first: i });
  });
  let best: string | null = null;
  let bestCount = 0;
  let bestFirst = Infinity;
  for (const [id, v] of counts) {
    if (v.count > bestCount || (v.count === bestCount && v.first < bestFirst)) {
      best = id;
      bestCount = v.count;
      bestFirst = v.first;
    }
  }
  return best;
}

export function resolveGitHubStatus(input: {
  repo: string;
  headSha?: string | null;
  body?: string | null;
  comments: readonly GitHubCommentInput[];
}): ResolvedGitHubStatus | null {
  const repo = input.repo;
  const head = typeof input.headSha === "string" && /^[0-9a-f]{40}$/i.test(input.headSha.trim()) ? input.headSha.trim().toLowerCase() : null;
  const ordered = normalizeComments(input.comments);
  const effective: EffectiveEvent[] = [];
  let staleShaMarkers = 0;
  let ignoredNoticeMarkers = 0;
  let ignoredUntrustedMarkers = 0;
  let ignoredBusinessIdMarkers = 0;
  let ignoredHandoffMarkers = 0;
  let latestReadyId: string | null = null;

  // Business ID: issue/PR body first, otherwise the most recent non-privileged marker comment's
  // 업무 ID, otherwise the majority 업무 ID in non-cross-repo comments. Never from titles.
  const businessId = deriveItemBusinessId(input.body, ordered, repo);

  for (const c of ordered) {
    const marker = extractLeadingMarker(c.body);
    if (!marker) continue;
    const body = typeof c.body === "string" ? c.body : "";
    if (isCrossRepoNotice(body, repo)) {
      ignoredNoticeMarkers++;
      continue;
    }
    if (PRIVILEGED_AUTHOR_MARKERS.has(marker.tag) && !isTrustedAuthor(c, repo)) {
      ignoredUntrustedMarkers++;
      continue;
    }
    const sha = extractHeadSha(body);
    const markerBusinessId = extractBusinessId(body);
    if (SHA_BOUND_MARKERS.has(marker.tag)) {
      // Strict: a QA/final marker only applies to the CURRENT HEAD SHA. A stale-SHA comment
      // never overrides newer state, and an issue without a HEAD cannot satisfy it.
      if (!head || sha !== head) {
        staleShaMarkers++;
        continue;
      }
    }
    if (businessId) {
      // Any marker that names another 업무 ID is ignored for this item. SHA-bound and privileged
      // markers must also carry the exact 업무 ID instead of relying on an ambiguous link.
      if (markerBusinessId && markerBusinessId !== businessId) {
        ignoredBusinessIdMarkers++;
        continue;
      }
      if (!markerBusinessId && PRIVILEGED_AUTHOR_MARKERS.has(marker.tag)) {
        // Privileged verdicts/approvals must state the exact 업무 ID. Non-privileged marker events
        // (WORK_STARTED / QA_READY) are bound to the item's thread when they omit the ID, but a
        // marker that names a different 업무 ID is still rejected by the check above.
        ignoredBusinessIdMarkers++;
        continue;
      }
    }
    if (marker.tag === "QA_PASS" || marker.tag === "QA_HOLD") {
      // When the verdict references a handoff comment ID it must point at the newest valid
      // [QA_READY] comment of this item (current HEAD + same 업무 ID), otherwise ignore it.
      const handoffIds = extractHandoffCommentIds(body);
      if (handoffIds.length > 0) {
        if (!latestReadyId || handoffIds.some((id) => id !== latestReadyId)) {
          ignoredHandoffMarkers++;
          continue;
        }
      }
    }
    const commentId = c.id === undefined || c.id === null ? null : String(c.id);
    effective.push({
      tag: marker.tag,
      commentId,
      at: c.created_at ?? null,
      sha,
      businessId: markerBusinessId,
      body,
    });
    if (marker.tag === "QA_READY") latestReadyId = commentId;
  }

  type StateEvent = { status: GitHubStatus; note: string; tag: GitHubMarkerTag; commentId: string | null; at: string | null };
  let state: StateEvent | null = null;
  let finalApproval: EffectiveEvent | null = null;
  let completion: EffectiveEvent | null = null;
  let last: EffectiveEvent | null = null;

  for (const ev of effective) {
    const mapped = MARKER_STATUS[ev.tag];
    if (mapped) {
      state = {
        status: mapped,
        note: ev.tag === "QA_PASS" ? QA_PASS_NOTE : "",
        tag: ev.tag,
        commentId: ev.commentId,
        at: ev.at,
      };
      finalApproval = null;
      completion = null;
    } else if (ev.tag === "FINAL_APPROVED") {
      finalApproval = ev;
    } else if (ev.tag === "WORK_COMPLETED") {
      completion = ev;
    }
    last = ev;
  }

  const completionValid =
    !!finalApproval &&
    !!completion &&
    !!head &&
    !!businessId &&
    finalApproval.sha === head &&
    completion.sha === head &&
    finalApproval.businessId === businessId &&
    completion.businessId === businessId &&
    !!last &&
    (last.tag === "FINAL_APPROVED" || last.tag === "WORK_COMPLETED") &&
    last.sha === head;

  if (completionValid && finalApproval && completion && last) {
    return {
      status: "완료",
      note: "",
      marker: last.tag,
      markerCommentId: last.commentId,
      markerAt: last.at,
      businessId,
      headSha: head,
      effectiveMarkers: effective.length,
      staleShaMarkers,
      ignoredNoticeMarkers,
      ignoredUntrustedMarkers,
      ignoredBusinessIdMarkers,
      ignoredHandoffMarkers,
      pendingFinalApproval: false,
    };
  }

  if (!state) return null;

  return {
    status: state.status,
    note: state.note,
    marker: state.tag,
    markerCommentId: state.commentId,
    markerAt: state.at,
    businessId,
    headSha: head,
    effectiveMarkers: effective.length,
    staleShaMarkers,
    ignoredNoticeMarkers,
    ignoredUntrustedMarkers,
    ignoredBusinessIdMarkers,
    ignoredHandoffMarkers,
    pendingFinalApproval: !!finalApproval || !!completion,
  };
}

// ---------------------------------------------------------------------------
// Task model + API fetch
// ---------------------------------------------------------------------------

export type GitHubTask = {
  key: string;
  repo: GitHubRepo;
  number: number;
  kind: "issue" | "pull";
  title: string;
  url: string;
  state: string;
  draft: boolean;
  status: GitHubStatus;
  statusNote: string;
  marker: GitHubMarkerTag;
  markerCommentId: string | null;
  markerAt: string | null;
  businessId: string | null;
  headSha: string | null;
  author: string;
  createdAt: string;
  updatedAt: string;
  detail: string;
  latestCommentId: string | null;
  latestCommentAt: string | null;
  staleShaMarkers: number;
};

export type GitHubReportView = {
  id: string;
  agent: string;
  department: string;
  repoLabel: string;
  status: GitHubStatus;
  summary: string;
  detail: string;
  created_at: string;
  source: "github";
  githubUrl: string;
  businessId: string | null;
  statusNote: string;
  headSha: string | null;
  marker: string;
  markerAt: string | null;
};

export function githubTaskToReport(task: GitHubTask): GitHubReportView {
  const shortRepo = task.repo.split("/")[1] ?? task.repo;
  return {
    id: `gh:${task.key}`,
    agent: "GitHub",
    department: `${shortRepo} ${task.kind === "pull" ? "PR" : "Issue"} #${task.number}`,
    repoLabel: shortRepo,
    status: task.status,
    summary: task.title,
    detail: task.detail,
    created_at: task.updatedAt,
    source: "github",
    githubUrl: task.url,
    businessId: task.businessId,
    statusNote: task.statusNote,
    headSha: task.headSha,
    marker: task.marker,
    markerAt: task.markerAt,
  };
}

// Canonical entry selection when linked issue/PR entries share an 업무 ID or explicit issue ref.
// Uses ONLY valid explicit marker timestamps (never raw updated_at of plain comments).
// A PR's active explicit QA/final marker (QA_READY/QA_PASS/HOLD/완료) is canonical over a
// parent issue's pre-QA marker (WORK_REQUEST/OWNER_APPROVED/WORK_STARTED), so a late plain or
// WORK_STARTED comment on issue #7 can never regress PR #8's HOLD back to 진행중.
const TASK_STATUS_RANK: Record<GitHubStatus, number> = { 대기: 0, 진행중: 1, "QA 검증중": 2, HOLD: 3, 완료: 4 };

function markerTimeMs(task: GitHubTask): number {
  const t = task.markerAt ? Date.parse(task.markerAt) : NaN;
  return Number.isFinite(t) ? t : 0;
}

export function compareCanonicalTasks(a: GitHubTask, b: GitHubTask): number {
  const qaA = TASK_STATUS_RANK[a.status] >= 2;
  const qaB = TASK_STATUS_RANK[b.status] >= 2;
  if (qaA !== qaB) {
    const qa = qaA ? a : b;
    const pre = qaA ? b : a;
    if (qa.kind === "pull") return qa === a ? -1 : 1;
    if (markerTimeMs(qa) >= markerTimeMs(pre)) return qa === a ? -1 : 1;
    return pre === a ? -1 : 1;
  }
  const ta = markerTimeMs(a);
  const tb = markerTimeMs(b);
  if (ta !== tb) return tb - ta;
  if (a.kind !== b.kind) return a.kind === "pull" ? -1 : 1;
  const ra = TASK_STATUS_RANK[a.status] ?? 0;
  const rb = TASK_STATUS_RANK[b.status] ?? 0;
  if (ra !== rb) return rb - ra;
  const ca = Number(a.markerCommentId || 0);
  const cb = Number(b.markerCommentId || 0);
  if (ca !== cb) return cb - ca;
  return a.key.localeCompare(b.key);
}

export type GitHubSyncStatus = "ok" | "rate_limited" | "offline" | "error";

export type GitHubRateInfo = { limit: number | null; remaining: number | null; resetAt: string | null };

export type GitHubSyncResult = {
  ok: boolean;
  status: GitHubSyncStatus;
  message: string;
  tasks: GitHubTask[];
  fetchedAt: string | null;
  fromCache: boolean;
  stale: boolean;
  skippedUnmarked: number;
  deduped: number;
  retryAt: string | null;
  /** Soft pacing for the page's auto-refresh timer (never blocks a manual refresh). */
  nextPollAllowedAt: string | null;
  rate: GitHubRateInfo | null;
  stats: { requests: number; notModified: number; durationMs: number };
};

type GhIssue = {
  number: number;
  title: string;
  state: string;
  html_url: string;
  body: string | null;
  created_at: string;
  updated_at: string;
  comments?: number;
  user?: { login?: string } | null;
  pull_request?: unknown;
};
type GhPull = { number: number; draft?: boolean; head?: { sha?: string } | null; updated_at?: string };
type GhClosedPull = GhIssue & { draft?: boolean; merged_at?: string | null; head?: { sha?: string } | null };
type GhComment = GitHubCommentInput & { id: number; created_at: string };

type CachedEntry = { etag: string; body: unknown };
type GitHubCache = {
  v: 1;
  entries: Record<string, CachedEntry>;
  snapshot: { tasks: GitHubTask[]; fetchedAt: string; skippedUnmarked: number; deduped: number } | null;
  blockedUntil: number;
};

export type GitHubResponseLike = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
};
export type GitHubFetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: unknown },
) => Promise<GitHubResponseLike>;
export type GitHubStorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };

export type FetchGitHubOptions = {
  fetchImpl?: GitHubFetchLike;
  storage?: GitHubStorageLike | null;
  now?: () => number;
  repos?: readonly string[];
  cacheKey?: string;
  timeoutMs?: number;
};

function emptyCache(): GitHubCache {
  return { v: 1, entries: {}, snapshot: null, blockedUntil: 0 };
}

function loadCache(storage: GitHubStorageLike | null, key: string): GitHubCache {
  if (!storage) return emptyCache();
  try {
    const raw = storage.getItem(key);
    if (!raw) return emptyCache();
    const parsed = JSON.parse(raw) as Partial<GitHubCache>;
    if (!parsed || parsed.v !== 1 || typeof parsed.entries !== "object" || parsed.entries === null) return emptyCache();
    return {
      v: 1,
      entries: parsed.entries as Record<string, CachedEntry>,
      snapshot: parsed.snapshot && Array.isArray(parsed.snapshot.tasks) ? parsed.snapshot : null,
      blockedUntil: typeof parsed.blockedUntil === "number" && Number.isFinite(parsed.blockedUntil) ? parsed.blockedUntil : 0,
    };
  } catch {
    return emptyCache();
  }
}

function saveCache(storage: GitHubStorageLike | null, key: string, cache: GitHubCache): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(cache));
  } catch {
    // Quota exceeded etc.: keep only the small snapshot/blockedUntil so the UI still works.
    try {
      storage.setItem(key, JSON.stringify({ v: 1, entries: {}, snapshot: cache.snapshot, blockedUntil: cache.blockedUntil } satisfies GitHubCache));
    } catch {
      // Storage unavailable (private mode): in-memory cache still applies for this page session.
    }
  }
}

function defaultStorage(): GitHubStorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function parseLinkHeader(header: string | null): { next: string | null; last: string | null; lastPage: number | null } {
  const out: { next: string | null; last: string | null; lastPage: number | null } = { next: null, last: null, lastPage: null };
  if (!header) return out;
  for (const part of header.split(",")) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/);
    if (!m) continue;
    if (m[2] === "next") out.next = m[1];
    if (m[2] === "last") {
      out.last = m[1];
      const pm = m[1].match(/[?&]page=(\d+)/);
      out.lastPage = pm ? Number(pm[1]) : null;
    }
  }
  return out;
}

function parseIntHeader(header: string | null): number | null {
  if (header === null || header === undefined) return null;
  const n = Number(header);
  return Number.isFinite(n) ? n : null;
}

function retryAfterToMs(header: string | null, nowMs: number): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - nowMs);
  return null;
}

function toIsoOrNull(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function excerpt(text: string | null | undefined, max = 1600): string {
  if (typeof text !== "string") return "";
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed.length > max ? trimmed.slice(0, max) + "\n… (이하 생략)" : trimmed;
}

// GitHub's live rate-limit headers count conditional (304) requests too (measured 2027-01-01:
// x-ratelimit-remaining decremented on a 304). So auto-refresh pacing spreads the remaining
// hourly budget across the reset window instead of polling every 90s until the limit dies.
export function computeNextPollAllowedAt(nowMs: number, rate: GitHubRateInfo | null, requestCost: number): number | null {
  if (!rate || rate.remaining === null || !rate.resetAt) return null;
  const resetMs = Date.parse(rate.resetAt);
  if (!Number.isFinite(resetMs) || resetMs <= nowMs) return null;
  const cost = Math.max(1, requestCost);
  const affordablePolls = Math.floor(rate.remaining / cost);
  if (affordablePolls <= 0) return resetMs;
  const spacing = Math.ceil((resetMs - nowMs) / (affordablePolls + 1));
  return nowMs + Math.max(GITHUB_POLL_INTERVAL_MS, spacing);
}

export async function fetchGitHubTasks(options: FetchGitHubOptions = {}): Promise<GitHubSyncResult> {
  const now = options.now ?? (() => Date.now());
  const startedWall = Date.now();
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const cacheKey = options.cacheKey ?? GITHUB_CACHE_KEY;
  const cache = loadCache(storage, cacheKey);
  const fetchImpl: GitHubFetchLike | undefined = options.fetchImpl ?? (typeof fetch === "function" ? (fetch as unknown as GitHubFetchLike) : undefined);
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const repoList: readonly string[] = options.repos ?? ALLOWED_GITHUB_REPOS;

  const emptyRate = (): GitHubRateInfo | null => null;
  let requests = 0;
  let notModified = 0;
  let rate: GitHubRateInfo | null = emptyRate();
  let remainingSeen: number | null = null;
  let limitSeen: number | null = null;
  let resetSeen: number | null = null;
  let blockedUntil = cache.blockedUntil;

  const snapshotResult = (status: GitHubSyncStatus, ok: boolean, message: string, retryAt: number | null): GitHubSyncResult => {
    const snap = cache.snapshot;
    return {
      ok,
      status,
      message,
      tasks: snap ? snap.tasks : [],
      fetchedAt: snap ? snap.fetchedAt : null,
      fromCache: !!snap,
      stale: !!snap,
      skippedUnmarked: snap ? snap.skippedUnmarked : 0,
      deduped: snap ? snap.deduped : 0,
      retryAt: toIsoOrNull(retryAt),
      nextPollAllowedAt: status === "rate_limited" && retryAt !== null ? toIsoOrNull(retryAt) : null,
      rate,
      stats: { requests, notModified, durationMs: Date.now() - startedWall },
    };
  };

  try {
    if (!fetchImpl) throw new GitHubSourceError("network", "이 환경에서는 GitHub 요청을 보낼 수 없습니다.");
    for (const repo of repoList) assertAllowedRepo(repo);

    // Respect Retry-After / exhausted rate limit: do not knock again before the window resets.
    if (blockedUntil > now()) {
      return snapshotResult("rate_limited", false, "GitHub 요청 한도 대기 중입니다.", blockedUntil);
    }

    const getJson = async (url: string): Promise<{ body: unknown; link: string | null }> => {
      const entry = cache.entries[url];
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      };
      if (entry?.etag) headers["If-None-Match"] = entry.etag;
      requests++;
      let res: GitHubResponseLike;
      try {
        const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined;
        res = await fetchImpl(url, { headers, signal });
      } catch {
        throw new GitHubSourceError("network", "네트워크 오류로 GitHub에 연결하지 못했습니다.");
      }
      const hRemaining = parseIntHeader(res.headers.get("x-ratelimit-remaining"));
      const hLimit = parseIntHeader(res.headers.get("x-ratelimit-limit"));
      const hReset = parseIntHeader(res.headers.get("x-ratelimit-reset"));
      if (hRemaining !== null) remainingSeen = remainingSeen === null ? hRemaining : Math.min(remainingSeen, hRemaining);
      if (hLimit !== null) limitSeen = hLimit;
      if (hReset !== null) resetSeen = hReset;
      rate = {
        limit: limitSeen,
        remaining: remainingSeen,
        resetAt: resetSeen !== null ? toIsoOrNull(resetSeen * 1000) : null,
      };

      if (res.status === 304) {
        notModified++;
        if (!entry) throw new GitHubSourceError("invalid_response", "GitHub 캐시가 없는데 304 응답을 받았습니다.");
        return { body: entry.body, link: res.headers.get("link") };
      }
      if (res.status === 403 || res.status === 429) {
        const retryAfterMs = retryAfterToMs(res.headers.get("retry-after"), now());
        const exhausted = hRemaining === 0;
        if (res.status === 429 || exhausted || retryAfterMs !== null) {
          let until = now() + 60_000;
          if (retryAfterMs !== null) until = now() + retryAfterMs;
          if (exhausted && hReset !== null) until = Math.max(until, hReset * 1000);
          const waitMs = Math.max(1000, until - now());
          throw new GitHubSourceError("rate_limited", res.status === 429 ? "GitHub 요청 한도(HTTP 429)에 도달했습니다." : "GitHub 요청 한도(HTTP 403)에 도달했습니다.", {
            status: res.status,
            retryAfterMs: waitMs,
            resetAt: now() + waitMs,
          });
        }
        throw new GitHubSourceError("http", `GitHub 응답 오류 (HTTP ${res.status})`, { status: res.status });
      }
      if (!res.ok) throw new GitHubSourceError("http", `GitHub 응답 오류 (HTTP ${res.status})`, { status: res.status });
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new GitHubSourceError("invalid_response", "GitHub 응답을 해석하지 못했습니다.");
      }
      const etag = res.headers.get("etag");
      if (etag) cache.entries[url] = { etag, body };
      return { body, link: res.headers.get("link") };
    };

    const fetchList = async (repo: GitHubRepo, kind: "issues" | "pulls"): Promise<unknown[]> => {
      const items: unknown[] = [];
      let page = 1;
      let url: string | null = githubApiUrl(repo, `/${kind}?state=open&sort=updated&direction=desc&per_page=${ISSUES_PER_PAGE}&page=1`);
      while (url && page <= MAX_LIST_PAGES) {
        const res = await getJson(url);
        if (Array.isArray(res.body)) items.push(...res.body);
        const link = parseLinkHeader(res.link);
        if (items.length >= MAX_ITEMS_PER_REPO) break;
        url = link.next;
        page++;
      }
      return items;
    };

    const fetchComments = async (repo: GitHubRepo, number: number): Promise<GhComment[]> => {
      const base = (page: number) => githubApiUrl(repo, `/issues/${number}/comments?per_page=${COMMENTS_PER_PAGE}&page=${page}`);
      const collected: GhComment[] = [];
      const pushBody = (body: unknown) => {
        if (Array.isArray(body)) for (const c of body) if (c && typeof c === "object") collected.push(c as GhComment);
      };
      const first = await getJson(base(1));
      pushBody(first.body);
      const link = parseLinkHeader(first.link);
      const pagesToRead: number[] = [];
      if (link.lastPage && link.lastPage > 1) {
        // Long threads: read the first page plus the newest pages, bounded by MAX_COMMENT_PAGES.
        pagesToRead.push(link.lastPage);
        if (link.lastPage > 2) pagesToRead.push(link.lastPage - 1);
      } else if (link.next) {
        let next: string | null = link.next;
        let count = 1;
        while (next && count < MAX_COMMENT_PAGES) {
          const res = await getJson(next);
          pushBody(res.body);
          next = parseLinkHeader(res.link).next;
          count++;
        }
      }
      for (const p of pagesToRead.slice(0, MAX_COMMENT_PAGES - 1)) {
        if (p <= 1) continue;
        const res = await getJson(base(p));
        pushBody(res.body);
      }
      return normalizeComments(collected) as GhComment[];
    };

    const fetchSinglePageComments = async (repo: GitHubRepo, number: number): Promise<GhComment[]> => {
      const res = await getJson(githubApiUrl(repo, `/issues/${number}/comments?per_page=${COMMENTS_PER_PAGE}&page=1`));
      const collected: GhComment[] = [];
      if (Array.isArray(res.body)) for (const c of res.body) if (c && typeof c === "object") collected.push(c as GhComment);
      return normalizeComments(collected) as GhComment[];
    };

    const fetchClosedPulls = async (repo: GitHubRepo): Promise<GhClosedPull[]> => {
      // Bounded single page: at most CLOSED_PULLS_PER_PAGE most recently updated closed PRs per repo.
      const res = await getJson(githubApiUrl(repo, `/pulls?state=closed&sort=updated&direction=desc&per_page=${CLOSED_PULLS_PER_PAGE}&page=1`));
      return Array.isArray(res.body) ? (res.body as GhClosedPull[]) : [];
    };

    const tasksByKey = new Map<string, GitHubTask>();
    const explicitIssueRefs = new Map<string, number[]>();
    let skippedUnmarked = 0;

    for (const repoValue of repoList) {
      const repo = repoValue as GitHubRepo;
      const issuesRaw = await fetchList(repo, "issues");
      const pullsRaw = await fetchList(repo, "pulls");
      const headByNumber = new Map<number, { sha: string; draft: boolean }>();
      for (const p of pullsRaw as GhPull[]) {
        if (p && typeof p.number === "number" && typeof p.head?.sha === "string" && /^[0-9a-f]{40}$/i.test(p.head.sha)) {
          headByNumber.set(p.number, { sha: p.head.sha.toLowerCase(), draft: !!p.draft });
        }
      }
      const issues = (issuesRaw as GhIssue[])
        .filter(i => i && typeof i.number === "number" && typeof i.title === "string")
        .sort((a, b) => Date.parse(b.updated_at || "") - Date.parse(a.updated_at || ""))
        .slice(0, MAX_ITEMS_PER_REPO);

      for (const issue of issues) {
        const comments = await fetchComments(repo, issue.number);
        const isPull = !!(issue.pull_request || headByNumber.has(issue.number));
        const pullInfo = headByNumber.get(issue.number);
        const headSha = isPull ? pullInfo?.sha ?? null : null;
        const resolved = resolveGitHubStatus({ repo, headSha, body: issue.body, comments });
        if (!resolved) {
          skippedUnmarked++;
          continue;
        }
        const latest = comments.length ? comments[comments.length - 1] : null;
        const kindLabel = isPull ? "Pull Request" : "Issue";
        const stateLabel = String(issue.state || "open").toUpperCase() + (isPull && (pullInfo?.draft ?? false) ? " · Draft" : "");
        const lines: string[] = [
          `${repo} · ${kindLabel} #${issue.number} (${stateLabel})`,
          `업무 ID: ${resolved.businessId ?? "표기 없음"}`,
          resolved.headSha ? `현재 HEAD: ${resolved.headSha}` : "현재 HEAD: 없음 (PR 아님)",
          `상태 표지: [${resolved.marker}]${resolved.note ? " · " + resolved.note : ""}${resolved.markerAt ? " · " + resolved.markerAt : ""}`,
        ];
        if (resolved.staleShaMarkers > 0) lines.push(`무시된 이전 SHA 표지: ${resolved.staleShaMarkers}건 (현재 HEAD와 불일치)`);
        if (resolved.ignoredNoticeMarkers > 0) lines.push(`무시된 다른 저장소 공지 표지: ${resolved.ignoredNoticeMarkers}건`);
        if (resolved.ignoredUntrustedMarkers > 0) lines.push(`무시된 비신뢰 작성자 표지: ${resolved.ignoredUntrustedMarkers}건 (저장소 오너 아님)`);
        if (resolved.ignoredBusinessIdMarkers > 0) lines.push(`무시된 업무 ID 불일치·미연결 표지: ${resolved.ignoredBusinessIdMarkers}건`);
        if (resolved.ignoredHandoffMarkers > 0) lines.push(`무시된 인계 댓글 ID 불일치 표지: ${resolved.ignoredHandoffMarkers}건`);
        lines.push(`최근 업데이트: ${issue.updated_at}`, `원문: ${issue.html_url}`, "", "이슈 본문:", excerpt(issue.body) || "(본문 없음)");
        const title = issue.title.trim();
        const key = `${repo}#${issue.number}`;
        tasksByKey.set(key, {
          key,
          repo,
          number: issue.number,
          kind: isPull ? "pull" : "issue",
          title,
          url: issue.html_url,
          state: issue.state || "open",
          draft: !!pullInfo?.draft,
          status: resolved.status,
          statusNote: resolved.note,
          marker: resolved.marker,
          markerCommentId: resolved.markerCommentId,
          markerAt: resolved.markerAt,
          businessId: resolved.businessId,
          headSha: resolved.headSha,
          author: issue.user?.login ?? "",
          createdAt: issue.created_at,
          updatedAt: issue.updated_at,
          detail: lines.join("\n"),
          latestCommentId: latest ? String(latest.id) : null,
          latestCommentAt: latest?.created_at ?? null,
          staleShaMarkers: resolved.staleShaMarkers,
        });
        if (isPull) {
          const refs = extractLinkedIssueNumbers(issue.body);
          if (refs.length) explicitIssueRefs.set(key, refs);
        }
      }

      // Bounded closed-PR scan: surface ONLY closed/merged PRs that carry BOTH trusted explicit
      // [FINAL_APPROVED] and [WORK_COMPLETED] on the same 업무 ID + matching HEAD SHA.
      // closed/merged alone never becomes 완료, and comments fetch is a single page per PR.
      const closedRaw = await fetchClosedPulls(repo);
      const closedSeen = new Set<number>();
      for (const pr of closedRaw) {
        if (!pr || typeof pr.number !== "number" || typeof pr.title !== "string") continue;
        if (closedSeen.has(pr.number) || tasksByKey.has(`${repo}#${pr.number}`)) continue;
        closedSeen.add(pr.number);
        const headSha = typeof pr.head?.sha === "string" && /^[0-9a-f]{40}$/i.test(pr.head.sha) ? pr.head.sha.toLowerCase() : null;
        if (!headSha) continue;
        const comments = await fetchSinglePageComments(repo, pr.number);
        const resolved = resolveGitHubStatus({ repo, headSha, body: pr.body, comments });
        if (!resolved || resolved.status !== "완료") continue;
        const latest = comments.length ? comments[comments.length - 1] : null;
        const key = `${repo}#${pr.number}`;
        const merged = !!pr.merged_at;
        const stateLabel = merged ? "MERGED" : String(pr.state || "closed").toUpperCase();
        const lines: string[] = [
          `${repo} · Pull Request #${pr.number} (${stateLabel})`,
          `업무 ID: ${resolved.businessId ?? "표기 없음"}`,
          `현재 HEAD: ${resolved.headSha ?? "없음"}`,
          `상태 표지: [${resolved.marker}]${resolved.markerAt ? " · " + resolved.markerAt : ""}`,
          "완료 근거: 신뢰된 작성자의 [FINAL_APPROVED] + [WORK_COMPLETED] (동일 업무 ID · 현재 HEAD 일치)",
        ];
        if (resolved.staleShaMarkers > 0) lines.push(`무시된 이전 SHA 표지: ${resolved.staleShaMarkers}건 (현재 HEAD와 불일치)`);
        if (resolved.ignoredNoticeMarkers > 0) lines.push(`무시된 다른 저장소 공지 표지: ${resolved.ignoredNoticeMarkers}건`);
        if (resolved.ignoredUntrustedMarkers > 0) lines.push(`무시된 비신뢰 작성자 표지: ${resolved.ignoredUntrustedMarkers}건 (저장소 오너 아님)`);
        if (resolved.ignoredBusinessIdMarkers > 0) lines.push(`무시된 업무 ID 불일치·미연결 표지: ${resolved.ignoredBusinessIdMarkers}건`);
        lines.push(`최근 업데이트: ${pr.updated_at ?? pr.created_at ?? ""}`, `원문: ${pr.html_url ?? `https://github.com/${repo}/pull/${pr.number}`}`, "", "PR 본문:", excerpt(pr.body) || "(본문 없음)");
        tasksByKey.set(key, {
          key,
          repo,
          number: pr.number,
          kind: "pull",
          title: pr.title.trim(),
          url: pr.html_url ?? `https://github.com/${repo}/pull/${pr.number}`,
          state: "closed",
          draft: false,
          status: resolved.status,
          statusNote: resolved.note,
          marker: resolved.marker,
          markerCommentId: resolved.markerCommentId,
          markerAt: resolved.markerAt,
          businessId: resolved.businessId,
          headSha: resolved.headSha,
          author: pr.user?.login ?? "",
          createdAt: pr.created_at ?? pr.updated_at ?? "",
          updatedAt: pr.updated_at ?? pr.created_at ?? "",
          detail: lines.join("\n"),
          latestCommentId: latest ? String(latest.id) : null,
          latestCommentAt: latest?.created_at ?? null,
          staleShaMarkers: resolved.staleShaMarkers,
        });
        const refs = extractLinkedIssueNumbers(pr.body);
        if (refs.length) explicitIssueRefs.set(key, refs);
      }
    }

    // Deduplicate linked issue/PR entries sharing an exact 업무 ID or an explicit issue reference.
    // Canonical choice is based ONLY on valid explicit marker timestamps/priority (never plain
    // comment updated_at). Never similar titles.
    const allTasks = Array.from(tasksByKey.values());
    const parent = allTasks.map((_, i) => i);
    const findRoot = (i: number): number => {
      let x = i;
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const union = (a: number, b: number) => {
      const ra = findRoot(a), rb = findRoot(b);
      if (ra !== rb) parent[rb] = ra;
    };
    const indexByKey = new Map<string, number>();
    allTasks.forEach((t, i) => indexByKey.set(t.key, i));
    const firstByBusinessId = new Map<string, number>();
    allTasks.forEach((t, i) => {
      if (!t.businessId) return;
      const prev = firstByBusinessId.get(t.businessId);
      if (prev === undefined) firstByBusinessId.set(t.businessId, i);
      else union(prev, i);
    });
    allTasks.forEach((t, i) => {
      if (t.kind !== "pull") return;
      for (const n of explicitIssueRefs.get(t.key) ?? []) {
        const j = indexByKey.get(`${t.repo}#${n}`);
        if (j !== undefined) union(i, j);
      }
    });
    const taskGroups = new Map<number, GitHubTask[]>();
    allTasks.forEach((t, i) => {
      const r = findRoot(i);
      const g = taskGroups.get(r);
      if (g) g.push(t);
      else taskGroups.set(r, [t]);
    });
    let deduped = 0;
    const kept: GitHubTask[] = [];
    for (const group of taskGroups.values()) {
      group.sort(compareCanonicalTasks);
      kept.push(group[0]);
      deduped += group.length - 1;
    }

    const tasks = kept.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const fetchedAt = new Date(now()).toISOString();
    cache.snapshot = { tasks, fetchedAt, skippedUnmarked, deduped };
    cache.blockedUntil = 0;
    saveCache(storage, cacheKey, cache);
    return {
      ok: true,
      status: "ok",
      message: "",
      tasks,
      fetchedAt,
      fromCache: false,
      stale: false,
      skippedUnmarked,
      deduped,
      retryAt: null,
      nextPollAllowedAt: toIsoOrNull(computeNextPollAllowedAt(now(), rate, requests)),
      rate,
      stats: { requests, notModified, durationMs: Date.now() - startedWall },
    };
  } catch (e) {
    const err = e instanceof GitHubSourceError ? e : new GitHubSourceError("network", e instanceof Error ? e.message : "GitHub 조회 실패");
    let status: GitHubSyncStatus = "error";
    let retryAt: number | null = null;
    if (err.code === "rate_limited") {
      status = "rate_limited";
      retryAt = now() + (err.retryAfterMs ?? 60_000);
      blockedUntil = retryAt;
    } else if (err.code === "network") {
      status = "offline";
    }
    cache.blockedUntil = Math.max(cache.blockedUntil, blockedUntil || 0);
    saveCache(storage, cacheKey, cache);
    return snapshotResult(status, false, err.message, retryAt);
  }
}
