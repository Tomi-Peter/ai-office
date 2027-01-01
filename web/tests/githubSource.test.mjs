import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  ALLOWED_GITHUB_REPOS,
  QA_PASS_NOTE,
  GITHUB_CACHE_KEY,
  GITHUB_POLL_INTERVAL_MS,
  GitHubSourceError,
  isAllowedRepo,
  assertAllowedRepo,
  githubApiUrl,
  extractLeadingMarker,
  extractBusinessId,
  extractHeadSha,
  extractTargetRepo,
  isCrossRepoNotice,
  resolveGitHubStatus,
  normalizeComments,
  githubTaskToReport,
  computeNextPollAllowedAt,
  fetchGitHubTasks,
  CLOSED_PULLS_PER_PAGE,
  isTrustedAuthor,
  extractHandoffCommentIds,
  extractLinkedIssueNumbers,
  hasConcreteEvidence,
} from "../.test-build/githubSource.js";
import {
  REPORT_STATUS_META,
  REPORT_STATUS_VALUES,
  normalizeReportStatus,
  statusLabel,
  statusTone,
  isReportStatus,
  canSetReportStatus,
} from "../.test-build/statuses.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = "Tomi-Peter/sword-rune";
const REPO2 = "Tomi-Peter/ai-office";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

function issueUrl(repo, page = 1) {
  return `https://api.github.com/repos/${repo}/issues?state=open&sort=updated&direction=desc&per_page=10&page=${page}`;
}
function pullsUrl(repo, page = 1) {
  return `https://api.github.com/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=10&page=${page}`;
}
function commentsUrl(repo, number, page = 1) {
  return `https://api.github.com/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`;
}
function closedPullsUrl(repo) {
  return `https://api.github.com/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${CLOSED_PULLS_PER_PAGE}&page=1`;
}

function makeResponse(status, body, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    json: async () => body,
  };
}

function makeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, headers: { ...(init?.headers ?? {}) } });
    const r = routes[url];
    if (typeof r === "function") return r(url, init);
    if (!r) throw new Error("unexpected request: " + url);
    if (r.networkError) throw new Error("network down");
    if (typeof r.body !== "undefined") return makeResponse(r.status ?? 200, r.body, r.headers ?? {});
    return makeResponse(r.status ?? 200, r.body ?? null, r.headers ?? {});
  };
  fn.calls = calls;
  return fn;
}

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _map: m,
  };
}

function ghIssue(number, over = {}) {
  return {
    number,
    title: `작업 ${number}`,
    state: "open",
    html_url: `https://github.com/${REPO}/issues/${number}`,
    body: "",
    created_at: "2027-01-01T00:00:00Z",
    updated_at: new Date(Date.UTC(2027, 0, 1, 0, 60 - (number % 60))).toISOString(),
    user: { login: "Tomi-Peter" },
    comments: 0,
    ...over,
  };
}
function ghComment(id, body, createdAt = "2027-01-01T00:10:00Z", user = { login: "Tomi-Peter" }, author_association = "OWNER") {
  return { id, body, created_at: createdAt, updated_at: createdAt, html_url: `https://github.com/x/y/issues/1#issuecomment-${id}`, user, author_association };
}

// ---------------------------------------------------------------------------
// Allowlist
// ---------------------------------------------------------------------------

test("allowlist accepts exactly the two public repos and rejects any third repo", () => {
  assert.deepEqual([...ALLOWED_GITHUB_REPOS], [REPO, REPO2]);
  assert.equal(isAllowedRepo(REPO), true);
  assert.equal(isAllowedRepo(REPO2), true);
  assert.equal(isAllowedRepo("Tomi-Peter/sword-rune-2"), false);
  assert.equal(isAllowedRepo("Tomi-Peter/sword-rune/extra"), false);
  assert.equal(isAllowedRepo("someone/other"), false);
  assert.equal(isAllowedRepo(""), false);
  assert.throws(() => assertAllowedRepo("attacker/repo"), (e) => e instanceof GitHubSourceError && e.code === "repo_not_allowed");
  assert.throws(() => githubApiUrl("attacker/repo", "/issues"), (e) => e instanceof GitHubSourceError && e.code === "repo_not_allowed");
  assert.throws(() => githubApiUrl(REPO, "/../../attacker/repo/issues"), (e) => e.code === "repo_not_allowed");
  assert.throws(() => githubApiUrl(REPO, "https://evil.example/x"), (e) => e.code === "repo_not_allowed");
  assert.equal(githubApiUrl(REPO, "/issues?per_page=1"), `https://api.github.com/repos/${REPO}/issues?per_page=1`);
});

test("fetchGitHubTasks rejects a non-allowlisted repo without sending any request", async () => {
  let called = 0;
  const res = await fetchGitHubTasks({
    repos: ["attacker/evil"],
    fetchImpl: async () => {
      called++;
      return makeResponse(200, []);
    },
    storage: memStorage(),
  });
  assert.equal(called, 0);
  assert.equal(res.ok, false);
  assert.equal(res.status, "error");
  assert.deepEqual(res.tasks, []);
});

// ---------------------------------------------------------------------------
// Marker parsing & 5-status mapping
// ---------------------------------------------------------------------------

test("all explicit markers map to the standard 5 statuses (QA_PASS stays QA 검증중)", () => {
  const withHead = (tag) => resolveGitHubStatus({ repo: REPO, headSha: SHA_A, comments: [ghComment(1, `[${tag}]\nHEAD: ${SHA_A}\n업무 ID: T-1`)] });

  assert.equal(resolveGitHubStatus({ repo: REPO, headSha: SHA_A, comments: [ghComment(1, "[WORK_REQUEST]\n승인 범위: UI")] }).status, "대기");
  assert.equal(resolveGitHubStatus({ repo: REPO, headSha: SHA_A, comments: [ghComment(1, "[OWNER_APPROVED] — 피클 즉시 착수")] }).status, "대기");
  assert.equal(resolveGitHubStatus({ repo: REPO, headSha: SHA_A, comments: [ghComment(1, "[WORK_STARTED]\n수신 확인")] }).status, "진행중");

  const ready = withHead("QA_READY");
  assert.equal(ready.status, "QA 검증중");
  assert.equal(ready.note, "");
  assert.equal(ready.marker, "QA_READY");

  const hold = withHead("QA_HOLD");
  assert.equal(hold.status, "HOLD");

  // QA_PASS keeps the QA 검증중 status with the QA PASS note, but only through an explicit
  // handoff comment ID matching a trusted QA_READY on the same HEAD + 업무 ID.
  const pass = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    comments: [
      ghComment(11, `[QA_READY]\nHEAD: ${SHA_A}\n업무 ID: T-1`, "2027-01-01T00:01:00Z"),
      ghComment(12, `[QA_PASS]\nHEAD: ${SHA_A}\n업무 ID: T-1\n인계 GitHub 댓글 ID: 11`, "2027-01-01T00:02:00Z"),
    ],
  });
  assert.equal(pass.status, "QA 검증중", "QA_PASS must never become 완료 or 대표 승인 대기 aggregation");
  assert.equal(pass.note, QA_PASS_NOTE);
  assert.equal(pass.note, "QA PASS (최종 승인 대기)");
});

test("only a leading marker counts: [QA_READY_TEST] and quoted mid-body markers are ignored", () => {
  assert.equal(extractLeadingMarker("[QA_READY_TEST]\n시험"), null);
  assert.equal(extractLeadingMarker("## 보고\n\n[QA_READY]\nHEAD: x"), null);
  assert.equal(extractLeadingMarker("\n\n  [QA_HOLD] — 판정").tag, "QA_HOLD");
  assert.equal(extractLeadingMarker("[WORK_STARTED]\n아래 인용:\n[QA_READY]\nHEAD: x").tag, "WORK_STARTED");
  assert.equal(extractLeadingMarker("[QA_READY](https://example.com)"), null);
  // A WORK_STARTED body quoting a QA_READY block stays 진행중.
  const resolved = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    comments: [ghComment(1, `[WORK_STARTED]\n수신\n\n[QA_READY]\n업무 ID: X\nHEAD: ${SHA_A}`)],
  });
  assert.equal(resolved.status, "진행중");
  assert.equal(resolved.marker, "WORK_STARTED");
});

test("business ID and SHA extractors read explicit labels only", () => {
  assert.equal(extractBusinessId("업무 ID: SWORD-RUNE-PR42-QA45-FIXES\nHEAD: x"), "SWORD-RUNE-PR42-QA45-FIXES");
  assert.equal(extractBusinessId("업무ID：ABC-123"), "ABC-123");
  assert.equal(extractBusinessId("제목만 있음"), null);
  assert.equal(extractHeadSha(`HEAD SHA: ${SHA_B} (base: main)`), SHA_B);
  assert.equal(extractHeadSha(`현재 HEAD: ${SHA_A}`), SHA_A);
  assert.equal(extractHeadSha(`기준 HEAD: ${SHA_C} (PR #42)`), SHA_C);
  assert.equal(extractHeadSha(`검증 대상: ${SHA_B} (현재 PR HEAD)`), SHA_B);
  assert.equal(extractHeadSha("no sha here"), null);
  assert.equal(extractTargetRepo("대상 저장소: https://github.com/Tomi-Peter/ai-office (별도)"), REPO2);
  assert.equal(extractTargetRepo("대상 PR: https://github.com/Tomi-Peter/ai-office/pull/6"), REPO2);
  assert.equal(isCrossRepoNotice("대상 저장소: https://github.com/Tomi-Peter/ai-office", REPO), true);
  assert.equal(isCrossRepoNotice("대상 저장소: https://github.com/Tomi-Peter/sword-rune", REPO), false);
});

test("cross-repo OWNER_APPROVED notice on a PR does not hijack that PR status", () => {
  const resolved = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_B,
    comments: [
      ghComment(1, `[QA_READY]\n업무 ID: SWORD-RUNE-PR42-QA45-FIXES\nHEAD: ${SHA_B}`, "2027-01-01T01:00:00Z"),
      ghComment(2, `[QA_HOLD]\n업무 ID: SWORD-RUNE-PR42-QA45-FIXES\n현재 HEAD: ${SHA_B}`, "2027-01-01T02:00:00Z"),
      ghComment(3, "[OWNER_APPROVED]\n업무 ID: AI-OFFICE-GITHUB-SOURCE-20270101\n대상 저장소: https://github.com/Tomi-Peter/ai-office", "2027-01-01T03:00:00Z"),
    ],
  });
  assert.equal(resolved.status, "HOLD");
  assert.equal(resolved.ignoredNoticeMarkers, 1);
  assert.equal(resolved.businessId, "SWORD-RUNE-PR42-QA45-FIXES");
});

// ---------------------------------------------------------------------------
// Stale SHA & inference prevention
// ---------------------------------------------------------------------------

test("stale SHA comment does not override current HEAD state", () => {
  // QA_HOLD for old SHA must not override a fresh QA_READY on the current HEAD.
  const freshReadyOldHold = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_B,
    comments: [
      ghComment(1, `[WORK_STARTED]`, "2027-01-01T00:01:00Z"),
      ghComment(2, `[QA_READY]\nHEAD: ${SHA_B}`, "2027-01-01T00:02:00Z"),
      ghComment(3, `[QA_HOLD]\nHEAD: ${SHA_A}`, "2027-01-01T00:03:00Z"),
    ],
  });
  assert.equal(freshReadyOldHold.status, "QA 검증중");
  assert.equal(freshReadyOldHold.staleShaMarkers, 1);

  // Stale QA_READY for old SHA must not apply to a newer HEAD.
  const newHeadOldReady = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_B,
    comments: [
      ghComment(1, `[WORK_STARTED]`, "2027-01-01T00:01:00Z"),
      ghComment(2, `[QA_READY]\nHEAD: ${SHA_A}`, "2027-01-01T00:02:00Z"),
    ],
  });
  assert.equal(newHeadOldReady.status, "진행중");
  assert.equal(newHeadOldReady.staleShaMarkers, 1);

  // Stale QA_PASS for old SHA must not produce the QA PASS note.
  const stalePass = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_B,
    comments: [ghComment(1, `[QA_PASS]\nHEAD: ${SHA_A}`, "2027-01-01T00:02:00Z")],
  });
  assert.equal(stalePass, null);
});

test("plain comments, closed state or merge alone never infer PASS or 완료", () => {
  assert.equal(resolveGitHubStatus({ repo: REPO, headSha: SHA_A, comments: [ghComment(1, "QA PASS 완료했습니다 ✅ merged")] }), null);
  assert.equal(
    resolveGitHubStatus({ repo: REPO, headSha: SHA_A, comments: [ghComment(1, "본문\n[QA_PASS]\nHEAD: " + SHA_A)] }),
    null,
  );
  assert.equal(resolveGitHubStatus({ repo: REPO, headSha: null, comments: [ghComment(1, "LGTM, merged")] }), null);

  // Issue/PR without a HEAD cannot satisfy SHA-bound QA markers (no guessing from closed/merged).
  const noHead = resolveGitHubStatus({ repo: REPO, headSha: null, comments: [ghComment(1, `[QA_READY]\nHEAD: ${SHA_A}`)] });
  assert.equal(noHead, null);
});

test("완료 requires the full trusted chain (QA_READY → QA_PASS handoff → FINAL_APPROVED evidence → WORK_COMPLETED evidence) on the same current HEAD and 업무 ID", () => {
  // Evidence anchors point at real thread comments that verify the action: the approval cites
  // the trusted QA_PASS comment (12), the completion cites the trusted FINAL_APPROVED comment (13).
  const APPROVAL_URL = `https://github.com/${REPO}/pull/9#issuecomment-12`;
  const COMPLETION_URL = `https://github.com/${REPO}/pull/9#issuecomment-13`;
  const complete = resolveGitHubStatus({
    repo: REPO,
    number: 9,
    headSha: SHA_B,
    body: "업무 ID: T-9",
    comments: [
      ghComment(11, `[QA_READY]\n업무 ID: T-9\nHEAD: ${SHA_B}`, "2027-01-01T00:01:00Z"),
      ghComment(12, `[QA_PASS]\n업무 ID: T-9\nHEAD: ${SHA_B}\n인계 GitHub 댓글 ID: 11`, "2027-01-01T00:02:00Z"),
      ghComment(13, `[FINAL_APPROVED]\n업무 ID: T-9\nHEAD: ${SHA_B}\n승인: ${APPROVAL_URL}`, "2027-01-01T00:03:00Z"),
      ghComment(14, `[WORK_COMPLETED]\n업무 ID: T-9\nHEAD: ${SHA_B}\n완료: ${COMPLETION_URL}`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(complete.status, "완료");
  assert.equal(complete.marker, "WORK_COMPLETED");

  // Final approval (with evidence) without completion evidence stays QA 검증중.
  const onlyApproval = resolveGitHubStatus({
    repo: REPO,
    number: 9,
    headSha: SHA_B,
    body: "업무 ID: T-9",
    comments: [
      ghComment(11, `[QA_READY]\n업무 ID: T-9\nHEAD: ${SHA_B}`, "2027-01-01T00:01:00Z"),
      ghComment(12, `[QA_PASS]\n업무 ID: T-9\nHEAD: ${SHA_B}\n인계 GitHub 댓글 ID: 11`, "2027-01-01T00:02:00Z"),
      ghComment(13, `[FINAL_APPROVED]\n업무 ID: T-9\nHEAD: ${SHA_B}\n승인: ${APPROVAL_URL}`, "2027-01-01T00:03:00Z"),
    ],
  });
  assert.equal(onlyApproval.status, "QA 검증중");
  assert.equal(onlyApproval.note, QA_PASS_NOTE);
  assert.equal(onlyApproval.pendingFinalApproval, true);

  // Business ID mismatch → not 완료.
  const mismatch = resolveGitHubStatus({
    repo: REPO,
    number: 9,
    headSha: SHA_B,
    body: "업무 ID: T-9",
    comments: [
      ghComment(11, `[QA_READY]\n업무 ID: T-9\nHEAD: ${SHA_B}`, "2027-01-01T00:01:00Z"),
      ghComment(12, `[QA_PASS]\n업무 ID: T-9\nHEAD: ${SHA_B}\n인계 GitHub 댓글 ID: 11`, "2027-01-01T00:02:00Z"),
      ghComment(13, `[FINAL_APPROVED]\n업무 ID: T-9\nHEAD: ${SHA_B}\n승인: ${APPROVAL_URL}`, "2027-01-01T00:03:00Z"),
      ghComment(14, `[WORK_COMPLETED]\n업무 ID: T-OTHER\nHEAD: ${SHA_B}\n완료: ${COMPLETION_URL}`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(mismatch.status, "QA 검증중");
  assert.equal(mismatch.note, QA_PASS_NOTE);

  // Completion evidence on stale SHA → not 완료.
  const staleComplete = resolveGitHubStatus({
    repo: REPO,
    number: 9,
    headSha: SHA_B,
    body: "업무 ID: T-9",
    comments: [
      ghComment(11, `[QA_READY]\n업무 ID: T-9\nHEAD: ${SHA_B}`, "2027-01-01T00:01:00Z"),
      ghComment(12, `[QA_PASS]\n업무 ID: T-9\nHEAD: ${SHA_B}\n인계 GitHub 댓글 ID: 11`, "2027-01-01T00:02:00Z"),
      ghComment(13, `[FINAL_APPROVED]\n업무 ID: T-9\nHEAD: ${SHA_C}\n승인: ${APPROVAL_URL}`, "2027-01-01T00:03:00Z"),
      ghComment(14, `[WORK_COMPLETED]\n업무 ID: T-9\nHEAD: ${SHA_C}\n완료: ${COMPLETION_URL}`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(staleComplete.status, "QA 검증중");
  assert.equal(staleComplete.note, QA_PASS_NOTE);
  assert.equal(staleComplete.staleShaMarkers, 2);

  // A newer QA_HOLD after completion starts a new round → HOLD.
  const reopened = resolveGitHubStatus({
    repo: REPO,
    number: 9,
    headSha: SHA_B,
    body: "업무 ID: T-9",
    comments: [
      ghComment(11, `[QA_READY]\n업무 ID: T-9\nHEAD: ${SHA_B}`, "2027-01-01T00:01:00Z"),
      ghComment(12, `[QA_PASS]\n업무 ID: T-9\nHEAD: ${SHA_B}\n인계 GitHub 댓글 ID: 11`, "2027-01-01T00:02:00Z"),
      ghComment(13, `[FINAL_APPROVED]\n업무 ID: T-9\nHEAD: ${SHA_B}\n승인: ${APPROVAL_URL}`, "2027-01-01T00:03:00Z"),
      ghComment(14, `[WORK_COMPLETED]\n업무 ID: T-9\nHEAD: ${SHA_B}\n완료: ${COMPLETION_URL}`, "2027-01-01T00:04:00Z"),
      ghComment(15, `[QA_HOLD]\n업무 ID: T-9\nHEAD: ${SHA_B}\n인계 GitHub 댓글 ID: 11`, "2027-01-01T00:05:00Z"),
    ],
  });
  assert.equal(reopened.status, "HOLD");
});

// ---------------------------------------------------------------------------
// Fetch pipeline: pagination, dedup, ETag/304, rate limit, network
// ---------------------------------------------------------------------------

function baseRoutes({ repo = REPO, issues, pulls = [], comments = {}, closedPulls = [] }) {
  const routes = {};
  routes[issueUrl(repo, 1)] = { body: issues };
  routes[pullsUrl(repo, 1)] = { body: pulls };
  routes[closedPullsUrl(repo)] = { body: closedPulls };
  for (const [n, pages] of Object.entries(comments)) {
    routes[commentsUrl(repo, Number(n), 1)] = Array.isArray(pages) ? { body: pages } : pages;
  }
  return routes;
}

test("pagination, comment dedup and repo#number dedup", async () => {
  const issuesPage1 = Array.from({ length: 10 }, (_, i) => ghIssue(i + 1, { pull_request: { url: "x" } }));
  issuesPage1[1] = ghIssue(2, { pull_request: { url: "x" }, updated_at: "2027-01-01T01:00:00Z" });
  const issuesPage2 = [ghIssue(1, { pull_request: { url: "x" } }), ghIssue(11, { pull_request: { url: "x" } })];
  // The same item (repo#1) appears on both pages; duplicate comment id appears on both comment pages.
  const routes = {
    [issueUrl(REPO, 1)]: { body: issuesPage1, headers: { link: `<${issueUrl(REPO, 2)}>; rel="next"` } },
    [issueUrl(REPO, 2)]: { body: issuesPage2 },
    [pullsUrl(REPO, 1)]: {
      body: Array.from({ length: 10 }, (_, i) => ({ number: i + 1, draft: true, head: { sha: SHA_A } })),
    },
    [closedPullsUrl(REPO)]: { body: [] },
    [commentsUrl(REPO, 1, 1)]: {
      body: [ghComment(100, `[WORK_STARTED]\n업무 ID: T-DUP`, "2027-01-01T00:01:00Z")],
      headers: { link: `<${commentsUrl(REPO, 1, 2)}>; rel="next"` },
    },
    [commentsUrl(REPO, 1, 2)]: {
      body: [ghComment(100, `[WORK_STARTED]\n업무 ID: T-DUP`, "2027-01-01T00:01:00Z"), ghComment(101, `[QA_READY]\n업무 ID: T-DUP\nHEAD: ${SHA_A}`, "2027-01-01T00:02:00Z")],
    },
  };
  for (let n = 2; n <= 6; n++) {
    routes[pullsUrl(REPO, 1)].body[n - 1] = { number: n, draft: false, head: { sha: SHA_A } };
  }
  // items 2..6: item 2 shares the same 업무 ID as item 1 (dedup by business ID, newer updated_at wins)
  routes[commentsUrl(REPO, 2, 1)] = { body: [ghComment(200, `[WORK_STARTED]\n업무 ID: T-DUP`, "2027-01-01T00:05:00Z")] };
  for (let n = 3; n <= 6; n++) {
    routes[commentsUrl(REPO, n, 1)] = { body: [] }; // unmarked → skipped
  }

  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl: makeFetch(routes), storage: memStorage(), now: () => 1000 });
  assert.equal(res.ok, true);
  assert.equal(res.status, "ok");
  // page 2 fetched for issues (pagination followed)
  assert.ok(res.stats.requests >= 2);
  // Canonical entry is repo#1: its later valid explicit QA_READY (00:02, QA 검증중) cannot be
  // regressed by repo#2's newer WORK_STARTED (00:05, 진행중) even though #2's updated_at is later.
  assert.equal(res.tasks.length, 1);
  assert.equal(res.tasks[0].key, `${REPO}#1`);
  assert.equal(res.tasks[0].status, "QA 검증중");
  assert.equal(res.deduped, 1);
  assert.equal(res.skippedUnmarked, 4);
  // latestCommentId cursor is tracked for polling dedup
  assert.equal(res.tasks[0].latestCommentId, "101");
});

test("similar titles without explicit 업무 ID are not fuzzy-merged", async () => {
  const routes = baseRoutes({
    issues: [ghIssue(1, { title: "같은 제목" }), ghIssue(2, { title: "같은 제목" })],
    comments: {
      1: [ghComment(11, "[WORK_STARTED]")],
      2: [ghComment(21, "[WORK_STARTED]")],
    },
  });
  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl: makeFetch(routes), storage: memStorage(), now: () => 1000 });
  assert.equal(res.tasks.length, 2);
  assert.equal(res.deduped, 0);
});

test("ETag conditional requests send If-None-Match and reuse 304 cached bodies without re-parsing network", async () => {
  const storage = memStorage();
  let mode = "200";
  const routes = {};
  const serve = (body, etag) => ({ body, headers: { etag } });
  const issueBody = [ghIssue(1, { pull_request: { url: "x" } })];
  const pullBody = [{ number: 1, draft: true, head: { sha: SHA_A } }];
  const commentBody = [ghComment(1, `[QA_READY]\n업무 ID: T-ETAG\nHEAD: ${SHA_A}`)];
  routes[issueUrl(REPO, 1)] = () => (mode === "304" ? makeResponse(304, null, { etag: 'W/"i2"', "x-ratelimit-remaining": "59" }) : makeResponse(200, issueBody, { etag: 'W/"i2"', "x-ratelimit-remaining": "59" }));
  routes[pullsUrl(REPO, 1)] = () => (mode === "304" ? makeResponse(304, null, { etag: 'W/"p1"' }) : makeResponse(200, pullBody, { etag: 'W/"p1"' }));
  routes[closedPullsUrl(REPO)] = () => (mode === "304" ? makeResponse(304, null, { etag: 'W/"cl1"' }) : makeResponse(200, [], { etag: 'W/"cl1"' }));
  routes[commentsUrl(REPO, 1, 1)] = () => (mode === "304" ? makeResponse(304, null, { etag: 'W/"c1"' }) : makeResponse(200, commentBody, { etag: 'W/"c1"' }));

  const first = await fetchGitHubTasks({ repos: [REPO], fetchImpl: makeFetch(routes), storage, now: () => 1000 });
  assert.equal(first.ok, true);
  assert.equal(first.tasks.length, 1);
  assert.equal(first.stats.requests, 4);
  assert.equal(first.stats.notModified, 0);

  mode = "304";
  const fetch2 = makeFetch(routes);
  const second = await fetchGitHubTasks({ repos: [REPO], fetchImpl: fetch2, storage, now: () => 5000 });
  assert.equal(second.ok, true);
  assert.equal(second.stats.requests, 4);
  assert.equal(second.stats.notModified, 4);
  assert.equal(second.tasks.length, 1);
  assert.equal(second.tasks[0].status, "QA 검증중");
  assert.equal(second.tasks[0].businessId, "T-ETAG");
  assert.ok(fetch2.calls.every((c) => typeof c.headers["If-None-Match"] === "string" && c.headers["If-None-Match"].length > 0));
  assert.equal(second.rate.remaining, 59);
});

test("rate limit 403 with X-RateLimit-Remaining: 0 blocks further requests until reset", async () => {
  const storage = memStorage();
  let nowMs = 1_000_000;
  let allow = false;
  const okRoutes = baseRoutes({
    issues: [ghIssue(1, { pull_request: { url: "x" } })],
    pulls: [{ number: 1, draft: true, head: { sha: SHA_A } }],
    comments: { 1: [ghComment(1, `[WORK_STARTED]\n업무 ID: T-RL\nHEAD: ${SHA_A}`)] },
  });
  const fetchImpl = makeFetch({
    ...okRoutes,
    [issueUrl(REPO, 1)]: () =>
      allow
        ? makeResponse(200, [ghIssue(1, { pull_request: { url: "x" } })], { "x-ratelimit-remaining": "1" })
        : makeResponse(403, { message: "API rate limit exceeded" }, {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor((nowMs + 600_000) / 1000)),
            "x-ratelimit-limit": "60",
          }),
  });

  const blocked = await fetchGitHubTasks({ repos: [REPO], fetchImpl, storage, now: () => nowMs });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, "rate_limited");
  assert.ok(blocked.retryAt);
  assert.deepEqual(blocked.tasks, []);
  const callsAfterBlock = fetchImpl.calls.length;

  // Before retryAt: no new network request is attempted.
  nowMs += 60_000;
  const stillBlocked = await fetchGitHubTasks({ repos: [REPO], fetchImpl, storage, now: () => nowMs });
  assert.equal(stillBlocked.status, "rate_limited");
  assert.equal(fetchImpl.calls.length, callsAfterBlock);

  // After retryAt: fetching resumes.
  allow = true;
  nowMs += 700_000;
  const recovered = await fetchGitHubTasks({ repos: [REPO], fetchImpl, storage, now: () => nowMs });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.tasks.length, 1);
});

test("429 with Retry-After returns rate_limited with retryAt from Retry-After seconds", async () => {
  const nowMs = 5_000_000;
  const fetchImpl = makeFetch({
    [issueUrl(REPO, 1)]: { status: 429, headers: { "retry-after": "120" }, body: { message: "slow down" } },
  });
  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl, storage: memStorage(), now: () => nowMs });
  assert.equal(res.ok, false);
  assert.equal(res.status, "rate_limited");
  assert.equal(Date.parse(res.retryAt), nowMs + 120_000);
});

test("403 without rate-limit headers is reported as an error, not rate_limited", async () => {
  const fetchImpl = makeFetch({
    [issueUrl(REPO, 1)]: { status: 403, body: { message: "forbidden" }, headers: { "x-ratelimit-remaining": "42" } },
  });
  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl, storage: memStorage(), now: () => 1000 });
  assert.equal(res.ok, false);
  assert.equal(res.status, "error");
});

test("network failure degrades to stale cached snapshot and reports offline", async () => {
  const storage = memStorage();
  const okRoutes = baseRoutes({
    issues: [ghIssue(1, { pull_request: { url: "x" } })],
    pulls: [{ number: 1, draft: true, head: { sha: SHA_A } }],
    comments: { 1: [ghComment(1, `[QA_HOLD]\n업무 ID: T-OFF\nHEAD: ${SHA_A}`)] },
  });
  const first = await fetchGitHubTasks({ repos: [REPO], fetchImpl: makeFetch(okRoutes), storage, now: () => 1000 });
  assert.equal(first.ok, true);
  assert.equal(first.tasks.length, 1);

  // Simulate offline: all requests throw.
  const offlineFetch = async () => {
    throw new Error("offline");
  };
  const offline = await fetchGitHubTasks({ repos: [REPO], fetchImpl: offlineFetch, storage, now: () => 5000 });
  assert.equal(offline.ok, false);
  assert.equal(offline.status, "offline");
  assert.equal(offline.stale, true);
  assert.equal(offline.fromCache, true);
  assert.equal(offline.tasks.length, 1);
  assert.equal(offline.tasks[0].status, "HOLD");
  assert.equal(offline.fetchedAt, new Date(1000).toISOString());
});

test("explicit offline result with no cache has empty tasks and no fabricated state", async () => {
  const res = await fetchGitHubTasks({
    repos: [REPO],
    fetchImpl: async () => {
      throw new Error("offline");
    },
    storage: memStorage(),
    now: () => 1000,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "offline");
  assert.deepEqual(res.tasks, []);
  assert.equal(res.fetchedAt, null);
});

test("task view converts to the existing Report shape with 5-status values only", async () => {
  const routes = baseRoutes({
    issues: [ghIssue(7, { title: "테스트 작업", pull_request: { url: "x" } })],
    pulls: [{ number: 7, draft: true, head: { sha: SHA_A } }],
    comments: {
      7: [
        ghComment(69, `[QA_READY]\n업무 ID: T-VIEW\nHEAD: ${SHA_A}`, "2027-01-01T00:01:00Z"),
        ghComment(70, `[QA_PASS]\n업무 ID: T-VIEW\nHEAD: ${SHA_A}\n인계 GitHub 댓글 ID: 69`, "2027-01-01T00:02:00Z"),
      ],
    },
  });
  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl: makeFetch(routes), storage: memStorage(), now: () => 1000 });
  assert.equal(res.tasks.length, 1);
  const view = githubTaskToReport(res.tasks[0]);
  assert.equal(view.id, `gh:${REPO}#7`);
  assert.equal(view.source, "github");
  assert.equal(view.agent, "GitHub");
  assert.equal(view.department, "sword-rune PR #7");
  assert.equal(view.repoLabel, "sword-rune");
  assert.equal(view.status, "QA 검증중");
  assert.equal(view.statusNote, QA_PASS_NOTE);
  assert.equal(view.githubUrl, `https://github.com/${REPO}/issues/7`);
  assert.ok(view.detail.includes("QA PASS (최종 승인 대기)"));
  assert.ok(view.detail.includes("원문: https://github.com/"));
  assert.ok(!["내 차례", "대표 승인 대기"].includes(view.status));
});

test("poll interval is conservative (60-120s) and cache key is versioned", () => {
  assert.ok(GITHUB_POLL_INTERVAL_MS >= 60_000 && GITHUB_POLL_INTERVAL_MS <= 120_000);
  assert.equal(typeof GITHUB_CACHE_KEY, "string");
});

test("auto-refresh pacing spreads the remaining rate-limit budget and waits for reset when exhausted", async () => {
  const now = 1_000_000;
  const resetAt = new Date(now + 3_600_000).toISOString();
  assert.equal(computeNextPollAllowedAt(now, null, 12), null);
  assert.equal(computeNextPollAllowedAt(now, { limit: 60, remaining: 0, resetAt }, 12), now + 3_600_000);
  // 48 remaining / 12 cost = 4 affordable polls → spread over the hour (720s), slower than the 90s base.
  assert.equal(computeNextPollAllowedAt(now, { limit: 60, remaining: 48, resetAt }, 12), now + 720_000);
  // Plenty of budget: never faster than the 90s base interval.
  assert.equal(computeNextPollAllowedAt(now, { limit: 60, remaining: 600, resetAt }, 12), now + GITHUB_POLL_INTERVAL_MS);

  // Through the fetch pipeline: low remaining header → nextPollAllowedAt set to the reset time.
  const resetSec = Math.floor((now + 600_000) / 1000);
  const headers = { "x-ratelimit-limit": "60", "x-ratelimit-remaining": "1", "x-ratelimit-reset": String(resetSec) };
  const routes = {
    [issueUrl(REPO, 1)]: { body: [], headers },
    [pullsUrl(REPO, 1)]: { body: [], headers },
    [closedPullsUrl(REPO)]: { body: [], headers },
  };
  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl: makeFetch(routes), storage: memStorage(), now: () => now });
  assert.equal(res.ok, true);
  assert.equal(res.nextPollAllowedAt, new Date(resetSec * 1000).toISOString());
});

// ---------------------------------------------------------------------------
// PR #8 P1 regression fixes (QA comment 8276184901)
// ---------------------------------------------------------------------------

test("P1-2a: [QA_PASS] with a different 업무 ID does NOT overwrite the item's HOLD", () => {
  const resolved = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    body: "업무 ID: T-9",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_HOLD]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[QA_PASS]\n업무 ID: T-OTHER\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z"),
    ],
  });
  assert.equal(resolved.status, "HOLD");
  assert.equal(resolved.marker, "QA_HOLD");
  assert.equal(resolved.markerCommentId, "101");
  assert.equal(resolved.ignoredBusinessIdMarkers, 1);
});

test("P1-2b: [QA_PASS] with a mismatched handoff comment ID (999) does NOT overwrite HOLD", () => {
  const resolved = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    body: "업무 ID: T-9",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_HOLD]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[QA_PASS]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 ID: 999`, "2027-01-01T00:03:00Z"),
    ],
  });
  assert.equal(resolved.status, "HOLD");
  assert.equal(resolved.markerCommentId, "101");
  assert.equal(resolved.ignoredHandoffMarkers, 1);

  // The same QA_PASS with the matching handoff ID is accepted (stays QA 검증중 + note).
  const valid = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    body: "업무 ID: T-9",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_HOLD]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[QA_PASS]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100\n인계 URL: https://github.com/${REPO}/pull/8#issuecomment-100`, "2027-01-01T00:03:00Z"),
    ],
  });
  assert.equal(valid.status, "QA 검증중");
  assert.equal(valid.note, QA_PASS_NOTE);
  assert.equal(valid.markerCommentId, "102");
  assert.equal(valid.ignoredHandoffMarkers, 0);

  // A developer [QA_READY] without an explicit 업무 ID is still bound to the item's thread,
  // so a later owner QA_HOLD referencing its comment ID is verified and applied.
  const readyWithoutId = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    body: "업무 ID: T-9",
    comments: [
      ghComment(100, `[QA_READY]\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_HOLD]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
    ],
  });
  assert.equal(readyWithoutId.status, "HOLD");
  assert.equal(readyWithoutId.ignoredHandoffMarkers, 0);
});

test("P1-2c: untrusted third-party FINAL_APPROVED + WORK_COMPLETED never marks 완료", () => {
  const attacker = { login: "mallory-qa" };
  const resolved = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    body: "업무 ID: T-9",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z", attacker, "NONE"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:04:00Z", attacker, "NONE"),
    ],
  });
  assert.equal(resolved.status, "QA 검증중");
  assert.equal(resolved.note, QA_PASS_NOTE);
  assert.equal(resolved.ignoredUntrustedMarkers, 2);

  // Even an OWNER/MEMBER/CONTRIBUTOR association on another login is rejected.
  for (const assoc of ["NONE", "CONTRIBUTOR", "MEMBER", "COLLABORATOR", "FIRST_TIME_CONTRIBUTOR"]) {
    const r = resolveGitHubStatus({
      repo: REPO,
      headSha: SHA_A,
      body: "업무 ID: T-9",
      comments: [
        ghComment(100, `[QA_READY]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
        ghComment(101, `[QA_HOLD]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:02:00Z"),
        ghComment(102, `[QA_PASS]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z", attacker, assoc),
      ],
    });
    assert.equal(r.status, "HOLD", `assoc ${assoc} must not promote`);
    assert.equal(r.ignoredUntrustedMarkers, 1);
  }

  // Repo owner login match (even with association NONE) and association OWNER are trusted per rule.
  assert.equal(isTrustedAuthor({ user: { login: "tomi-peter" }, author_association: "NONE" }, REPO), true);
  assert.equal(isTrustedAuthor({ user: { login: "Tomi-Peter" }, author_association: null }, REPO), true);
  assert.equal(isTrustedAuthor({ user: { login: "someone-else" }, author_association: "OWNER" }, REPO), true);
  assert.equal(isTrustedAuthor({ user: { login: "member-user" }, author_association: "MEMBER" }, REPO), false);
  assert.equal(isTrustedAuthor({ user: null, author_association: "OWNER" }, REPO), true);
  assert.equal(isTrustedAuthor({}, REPO), false);
});

test("P1-2: handoff ID extractor accepts label formats and ignores UUID report IDs", () => {
  assert.deepEqual(extractHandoffCommentIds("인계 GitHub 댓글 ID: 8276112223\n인계 URL: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-8276112223"), ["8276112223"]);
  assert.deepEqual(extractHandoffCommentIds("인계 ID: 999"), ["999"]);
  assert.deepEqual(extractHandoffCommentIds("인계: 999"), ["999"]);
  assert.deepEqual(extractHandoffCommentIds("handoff id: 999"), ["999"]);
  assert.deepEqual(extractHandoffCommentIds("handoff: 999"), ["999"]);
  assert.deepEqual(extractHandoffCommentIds("인계 댓글 ID: 999"), ["999"]);
  assert.deepEqual(extractHandoffCommentIds("피클 인계 보고 ID: 34c3d2c0-9d04-4149-9fe9-5102fdaca0fc"), []);
  assert.deepEqual(extractHandoffCommentIds("인계 ID: 34c3d2c0-9d04-4149-9fe9-5102fdaca0fc"), []);
  assert.deepEqual(extractHandoffCommentIds("인계 없음"), []);
});

test("P1-2: untrusted QA_READY/QA_HOLD/QA_PASS markers are still ignored (a third party cannot become the handoff anchor)", () => {
  const attacker = { login: "mallory-qa" };
  // Untrusted QA_READY alone must not promote 진행중 → QA 검증중, nor anchor an untrusted QA_PASS.
  const untrustedReadyOnly = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    body: "업무 ID: T-9",
    comments: [
      ghComment(90, `[WORK_STARTED]\n업무 ID: T-9`, "2027-01-01T00:00:30Z"),
      ghComment(100, `[QA_READY]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z", attacker, "NONE"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 ID: 100`, "2027-01-01T00:02:00Z", attacker, "NONE"),
    ],
  });
  assert.equal(untrustedReadyOnly.status, "진행중");
  assert.equal(untrustedReadyOnly.markerCommentId, "90");
  assert.equal(untrustedReadyOnly.ignoredUntrustedMarkers, 2);

  // With a trusted QA_READY anchor present, an untrusted QA_PASS referencing it is still ignored.
  const mixed = resolveGitHubStatus({
    repo: REPO,
    headSha: SHA_A,
    body: "업무 ID: T-9",
    comments: [
      ghComment(89, `[QA_READY]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:00:40Z"),
      ghComment(100, `[QA_READY]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z", attacker, "NONE"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-9\nHEAD SHA: ${SHA_A}\n인계 ID: 89`, "2027-01-01T00:02:00Z", attacker, "NONE"),
    ],
  });
  assert.equal(mixed.status, "QA 검증중");
  assert.equal(mixed.note, "");
  assert.equal(mixed.markerCommentId, "89");
  assert.equal(mixed.ignoredUntrustedMarkers, 2);
});

test("P1-3a: a late plain comment on parent issue #7 does not drop linked PR #8 HOLD or regress to 진행중", async () => {
  const BID = "AI-OFFICE-GITHUB-SOURCE-20270101";
  const routes = baseRoutes({
    repo: REPO2,
    issues: [
      ghIssue(7, { title: "부모 이슈 #7", body: `업무 ID: ${BID}`, updated_at: "2027-01-01T05:00:00Z" }),
      ghIssue(8, { title: "PR #8 후보", body: `Ref #7\n업무 ID: ${BID}`, pull_request: { url: "x" }, updated_at: "2027-01-01T00:03:00Z" }),
    ],
    pulls: [{ number: 8, draft: true, head: { sha: SHA_A } }],
    comments: {
      7: [
        ghComment(700, `[WORK_STARTED]\n업무 ID: ${BID}`, "2027-01-01T00:01:00Z"),
        ghComment(701, "늦게 추가된 일반 댓글 (표지 없음)", "2027-01-01T05:00:00Z"),
      ],
      8: [
        ghComment(800, `[QA_READY]\n업무 ID: ${BID}\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:02:00Z"),
        ghComment(801, `[QA_HOLD]\n업무 ID: ${BID}\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 800`, "2027-01-01T00:03:00Z"),
      ],
    },
  });
  const res = await fetchGitHubTasks({ repos: [REPO2], fetchImpl: makeFetch(routes), storage: memStorage(), now: () => 1000 });
  assert.equal(res.ok, true);
  assert.equal(res.tasks.length, 1);
  assert.equal(res.deduped, 1);
  assert.equal(res.tasks[0].key, `${REPO2}#8`);
  assert.equal(res.tasks[0].kind, "pull");
  assert.equal(res.tasks[0].status, "HOLD");
});

test("P1-3a: explicit issue reference links PR and issue even when their 업무 ID labels differ", () => {
  assert.deepEqual(extractLinkedIssueNumbers("Ref #7 (자동 종료용 Closes 아님)\n원본 이슈: https://github.com/Tomi-Peter/ai-office/issues/7"), [7]);
  assert.deepEqual(extractLinkedIssueNumbers("Fixes #12, closes #13"), [12, 13]);
  assert.deepEqual(extractLinkedIssueNumbers("관련 이슈 없음"), []);
});

test("P1-3b: closed/merged PR without trusted FINAL_APPROVED + WORK_COMPLETED is NOT shown as 완료", async () => {
  const closedPulls = [
    ghIssue(90, { title: "닫힌 PR (미완료 증거)", state: "closed", pull_request: { url: "x" }, head: { sha: SHA_A }, merged_at: "2027-01-01T00:10:00Z" }),
    ghIssue(91, { title: "닫힌 PR (승인만 있음)", state: "closed", pull_request: { url: "x" }, head: { sha: SHA_A } }),
    ghIssue(92, { title: "닫힌 PR (제3자 승인)", state: "closed", pull_request: { url: "x" }, head: { sha: SHA_A } }),
  ];
  const routes = baseRoutes({
    issues: [],
    closedPulls,
    comments: {
      90: [ghComment(900, `[QA_READY]\n업무 ID: T-C\nHEAD SHA: ${SHA_A}`), ghComment(901, `[QA_PASS]\n업무 ID: T-C\nHEAD SHA: ${SHA_A}`)],
      91: [
        ghComment(910, `[QA_READY]\n업무 ID: T-C2\nHEAD SHA: ${SHA_A}`),
        ghComment(911, `[FINAL_APPROVED]\n업무 ID: T-C2\nHEAD SHA: ${SHA_A}`),
      ],
      92: [
        ghComment(920, `[QA_READY]\n업무 ID: T-C3\nHEAD SHA: ${SHA_A}`),
        ghComment(921, `[FINAL_APPROVED]\n업무 ID: T-C3\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:02:00Z", { login: "mallory-qa" }, "NONE"),
        ghComment(922, `[WORK_COMPLETED]\n업무 ID: T-C3\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z", { login: "mallory-qa" }, "NONE"),
      ],
    },
  });
  const fetchImpl = makeFetch(routes);
  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl, storage: memStorage(), now: () => 1000 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.tasks, []);
  assert.ok(fetchImpl.calls.some((c) => c.url === closedPullsUrl(REPO)));
  assert.equal(fetchImpl.calls.filter((c) => c.url === closedPullsUrl(REPO)).length, 1);
});

test("P1-3b: closed/merged PR WITH trusted FINAL_APPROVED + WORK_COMPLETED is fetched and shown as 완료", async () => {
  const closedPulls = [
    ghIssue(94, { title: "닫힌 PR (증거 불일치)", state: "closed", pull_request: { url: "x" }, head: { sha: SHA_A } }),
    ghIssue(95, { title: "닫힌 완료 PR", state: "closed", body: "업무 ID: T-DONE", pull_request: { url: "x" }, head: { sha: SHA_B }, merged_at: "2027-01-01T04:00:00Z", updated_at: "2027-01-01T04:00:00Z" }),
  ];
  const routes = baseRoutes({
    issues: [],
    closedPulls,
    comments: {
      94: [
        ghComment(940, `[QA_READY]\n업무 ID: T-BAD\nHEAD SHA: ${SHA_A}`),
        ghComment(941, `[FINAL_APPROVED]\n업무 ID: T-BAD\nHEAD SHA: ${SHA_A}`),
        ghComment(942, `[WORK_COMPLETED]\n업무 ID: T-OTHER\nHEAD SHA: ${SHA_A}`),
      ],
      95: [
        ghComment(950, `[QA_READY]\n업무 ID: T-DONE\nHEAD SHA: ${SHA_B}`, "2027-01-01T01:00:00Z"),
        ghComment(951, `[QA_PASS]\n업무 ID: T-DONE\nHEAD SHA: ${SHA_B}\n인계 GitHub 댓글 ID: 950`, "2027-01-01T02:00:00Z"),
        ghComment(952, `[FINAL_APPROVED]\n업무 ID: T-DONE\nHEAD SHA: ${SHA_B}\n승인: https://github.com/${REPO}/pull/95#issuecomment-951`, "2027-01-01T03:00:00Z"),
        ghComment(953, `[WORK_COMPLETED]\n업무 ID: T-DONE\nHEAD SHA: ${SHA_B}\n완료: https://github.com/${REPO}/pull/95#issuecomment-952`, "2027-01-01T04:00:00Z"),
      ],
    },
  });
  const fetchImpl = makeFetch(routes);
  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl, storage: memStorage(), now: () => 1000 });
  assert.equal(res.ok, true);
  assert.equal(res.tasks.length, 1);
  const task = res.tasks[0];
  assert.equal(task.key, `${REPO}#95`);
  assert.equal(task.kind, "pull");
  assert.equal(task.state, "closed");
  assert.equal(task.status, "완료");
  assert.equal(task.businessId, "T-DONE");
  assert.equal(task.marker, "WORK_COMPLETED");
  assert.ok(task.detail.includes("MERGED"));
  assert.equal(fetchImpl.calls.filter((c) => c.url === closedPullsUrl(REPO)).length, 1);
});

test("P1-1: UI exposes exactly the 5 statuses and maps legacy '내 차례' rows to HOLD for display/aggregation", () => {
  assert.deepEqual([...REPORT_STATUS_VALUES], ["대기", "진행중", "QA 검증중", "HOLD", "완료"]);
  assert.deepEqual(REPORT_STATUS_META.map((m) => m.label), ["대기", "진행중", "QA 검증중", "HOLD", "완료"]);
  assert.equal(JSON.stringify(REPORT_STATUS_META).includes("대표 승인 " + "대기"), false);
  assert.equal(isReportStatus("내 차례"), false, "legacy value is not a visible/writable status");
  assert.equal(normalizeReportStatus("내 차례"), "HOLD");
  assert.equal(normalizeReportStatus("HOLD"), "HOLD");
  assert.equal(normalizeReportStatus("완료"), "완료");
  assert.equal(statusLabel("내 차례"), "HOLD");
  assert.equal(statusTone("내 차례"), "red");
  assert.equal(statusLabel("대기"), "대기");
  assert.equal(statusLabel("알 수 없음"), "알 수 없음");
  assert.equal(canSetReportStatus("owner", "내 차례"), false);
  assert.deepEqual([...REPORT_STATUS_META.map((m) => m.value)], ["대기", "진행중", "QA 검증중", "HOLD", "완료"]);
});

// ---------------------------------------------------------------------------
// PR #8 QA comment 8276485016: 4 state-trust/transition defects
// ---------------------------------------------------------------------------

test("QA 8276485016 #1: [QA_PASS] without an explicit handoff comment ID never clears HOLD or sets QA PASS", () => {
  const base = [
    ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
    ghComment(101, `[QA_HOLD]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
  ];
  // Same current HEAD + same 업무 ID, but NO handoff ID → ignored; HOLD must remain.
  const untagged = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [...base, ghComment(102, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z")],
  });
  assert.equal(untagged.status, "HOLD");
  assert.equal(untagged.marker, "QA_HOLD");
  assert.equal(untagged.markerCommentId, "101");
  assert.equal(untagged.note, "");
  assert.equal(untagged.ignoredHandoffMarkers, 1);

  // A UUID handoff report ID is not a comment ID → still ignored.
  const uuidOnly = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ...base,
      ghComment(104, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n피클 인계 보고 ID: 34c3d2c0-9d04-4149-9fe9-5102fdaca0fc`, "2027-01-01T00:03:30Z"),
    ],
  });
  assert.equal(uuidOnly.status, "HOLD");
  assert.equal(uuidOnly.ignoredHandoffMarkers, 1);

  // An untagged [QA_PASS] with no [QA_READY] at all is never a standalone PASS.
  const alone = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [ghComment(103, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z")],
  });
  assert.equal(alone, null);

  // Control: the same QA_PASS with the explicit matching handoff ID applies to the QA PASS note.
  const tagged = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ...base,
      ghComment(105, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100\n인계 URL: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-100`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(tagged.status, "QA 검증중");
  assert.equal(tagged.note, QA_PASS_NOTE);
  assert.equal(tagged.markerCommentId, "105");
  assert.equal(tagged.ignoredHandoffMarkers, 0);
});

test("QA 8276485016 #2: untrusted third-party [QA_READY] never overwrites HOLD or becomes the handoff anchor", () => {
  const attacker = { login: "mallory-qa" };
  const resolved = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_HOLD]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      // Same HEAD + same 업무 ID, but third-party author → ignored, HOLD stays.
      ghComment(102, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z", attacker, "NONE"),
      // Even a trusted QA_PASS pointing at the untrusted QA_READY (102) is ignored because the
      // latest valid trusted QA_READY is still 100.
      ghComment(103, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 102`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(resolved.status, "HOLD");
  assert.equal(resolved.marker, "QA_HOLD");
  assert.equal(resolved.markerCommentId, "101");
  assert.equal(resolved.ignoredUntrustedMarkers, 1);
  assert.equal(resolved.ignoredHandoffMarkers, 1);

  // Without a prior HOLD, an untrusted QA_READY cannot promote 진행중 → QA 검증중 either.
  const noHold = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[WORK_STARTED]\n업무 ID: T-8`, "2027-01-01T00:01:00Z"),
      ghComment(102, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:02:00Z", attacker, "NONE"),
    ],
  });
  assert.equal(noHold.status, "진행중");
  assert.equal(noHold.ignoredUntrustedMarkers, 1);
});

test("QA 8276485016 #3: bare [FINAL_APPROVED] + [WORK_COMPLETED] (even owner) never promote HOLD → 완료; only the full evidence chain does", () => {
  // Anchors point at real thread comments that verify the action: QA_PASS (101) for approval,
  // FINAL_APPROVED (102) for completion.
  const APPROVAL = `https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-101`;
  const COMPLETION = `https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-102`;

  // Exact reproduction: active HOLD + bare owner FINAL_APPROVED/WORK_COMPLETED (same HEAD + 업무 ID,
  // no prior QA_PASS, no evidence links) → stays HOLD; both are counted as ignored/unverified.
  const bareOnHold = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_HOLD]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(bareOnHold.status, "HOLD");
  assert.equal(bareOnHold.marker, "QA_HOLD");
  assert.equal(bareOnHold.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(bareOnHold.ignoredUnverifiedCompletionMarkers, 1);

  // Evidence links present but NO valid QA_PASS chain → not 완료 (stays QA_READY state).
  const noPass = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n승인: ${APPROVAL}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n완료: ${COMPLETION}`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(noPass.status, "QA 검증중");
  assert.equal(noPass.note, "");
  assert.equal(noPass.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(noPass.ignoredUnverifiedCompletionMarkers, 1);

  // Valid QA_PASS (matching handoff) but bare FINAL_APPROVED/WORK_COMPLETED without evidence →
  // stays QA PASS (최종 승인 대기), never 완료.
  const noEvidence = resolveGitHubStatus({
    repo: REPO2,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(noEvidence.status, "QA 검증중");
  assert.equal(noEvidence.note, QA_PASS_NOTE);
  assert.equal(noEvidence.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(noEvidence.ignoredUnverifiedCompletionMarkers, 1);

  // Approval has evidence but WORK_COMPLETED lacks concrete completion evidence → not 완료.
  const noCompletionEvidence = resolveGitHubStatus({
    repo: REPO2,
    number: 8,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n승인: ${APPROVAL}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(noCompletionEvidence.status, "QA 검증중");
  assert.equal(noCompletionEvidence.note, QA_PASS_NOTE);
  assert.equal(noCompletionEvidence.ignoredUnverifiedCompletionMarkers, 1);

  // Full valid chain (trusted QA_READY → QA_PASS with matching handoff → FINAL_APPROVED with
  // evidence URL → WORK_COMPLETED with evidence URL) → 완료.
  const full = resolveGitHubStatus({
    repo: REPO2,
    number: 8,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n승인: ${APPROVAL}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n완료: ${COMPLETION}`, "2027-01-01T00:04:00Z"),
    ],
  });
  assert.equal(full.status, "완료");
  assert.equal(full.marker, "WORK_COMPLETED");
  assert.equal(full.businessId, "T-8");

  // A later valid QA_HOLD in the same round blocks the completed chain → HOLD.
  const holdAfterPass = resolveGitHubStatus({
    repo: REPO2,
    number: 8,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n승인: ${APPROVAL}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n완료: ${COMPLETION}`, "2027-01-01T00:04:00Z"),
      ghComment(104, `[QA_HOLD]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:05:00Z"),
    ],
  });
  assert.equal(holdAfterPass.status, "HOLD");
  assert.equal(holdAfterPass.markerCommentId, "104");

  // Evidence helper: the marker's own HEAD SHA alone is never evidence; an extra merge commit
  // SHA / release tag is.
  assert.equal(hasConcreteEvidence(`[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, SHA_A, "approval"), false);
  assert.equal(hasConcreteEvidence(`[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, SHA_A, "completion"), false);
  assert.equal(hasConcreteEvidence(`[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\nPR #8 승인`, SHA_A, "approval"), true);
  assert.equal(hasConcreteEvidence(`[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n머지 커밋: ${SHA_B}`, SHA_A, "completion"), true);
  assert.equal(hasConcreteEvidence(`[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n릴리스: https://github.com/${REPO}/releases/tag/v1.0.0`, SHA_A, "completion"), true);
});

test("QA 8276485016 #4: exact real PR #8 sequence stays HOLD after [WORK_STARTED]; only a newer trusted [QA_READY] reopens QA 검증중", () => {
  const BID = "AI-OFFICE-GITHUB-SOURCE-20270101";
  const OLD_HEAD = "e2da8a3cc1eff455c77b399c618ada2f389f617c";
  const seq = [
    ghComment(
      8276112223,
      `[QA_READY]\n업무 ID: ${BID}\n대상 PR: https://github.com/Tomi-Peter/ai-office/pull/8 (Draft · OPEN)\nHEAD SHA: ${OLD_HEAD}`,
      "2027-01-01T07:37:41Z",
    ),
    ghComment(
      8276184901,
      `[QA_HOLD]\n업무 ID: ${BID}\nHEAD SHA: ${OLD_HEAD}\n인계 GitHub 댓글 ID: 8276112223\n인계 URL: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-8276112223`,
      "2027-01-01T07:41:49Z",
    ),
    ghComment(
      8276217080,
      `[WORK_STARTED]\n업무 ID: ${BID}\n대상 QA 코멘트: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-8276184901\n\`QA_HOLD\` (\`8276184901\`) 수신 확인했습니다.`,
      "2027-01-01T07:43:55Z",
    ),
  ];
  const held = resolveGitHubStatus({ repo: REPO2, headSha: OLD_HEAD, body: `업무 ID: ${BID}`, comments: seq });
  assert.equal(held.status, "HOLD");
  assert.equal(held.marker, "QA_HOLD");
  assert.equal(held.markerCommentId, "8276184901");
  assert.equal(held.holdSuppressedMarkers, 1);
  assert.ok(held.note.includes("작업 수신"));
  assert.ok(held.note.includes("HOLD 유지"));

  // Repeated acknowledgements still cannot regress HOLD.
  const heldAgain = resolveGitHubStatus({
    repo: REPO2,
    headSha: OLD_HEAD,
    body: `업무 ID: ${BID}`,
    comments: [...seq, ghComment(8276217081, `[WORK_STARTED]\n업무 ID: ${BID}\n재확인`, "2027-01-01T07:44:00Z")],
  });
  assert.equal(heldAgain.status, "HOLD");
  assert.equal(heldAgain.holdSuppressedMarkers, 2);

  // An untrusted newer QA_READY still does not release HOLD.
  const untrustedNewer = resolveGitHubStatus({
    repo: REPO2,
    headSha: OLD_HEAD,
    body: `업무 ID: ${BID}`,
    comments: [...seq, ghComment(8276436822, `[QA_READY]\n업무 ID: ${BID}\nHEAD SHA: ${OLD_HEAD}`, "2027-01-01T07:50:00Z", { login: "mallory-qa" }, "NONE")],
  });
  assert.equal(untrustedNewer.status, "HOLD");
  assert.equal(untrustedNewer.ignoredUntrustedMarkers, 1);

  // Only a newer trusted QA_READY reopens QA 검증중.
  const reopened = resolveGitHubStatus({
    repo: REPO2,
    headSha: OLD_HEAD,
    body: `업무 ID: ${BID}`,
    comments: [
      ...seq,
      ghComment(
        8276436821,
        `[QA_READY]\n업무 ID: ${BID}\n새 HEAD SHA: ${OLD_HEAD}\n보완 대상 QA 코멘트: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-8276184901`,
        "2027-01-01T07:55:08Z",
      ),
    ],
  });
  assert.equal(reopened.status, "QA 검증중");
  assert.equal(reopened.marker, "QA_READY");
  assert.equal(reopened.markerCommentId, "8276436821");
  assert.equal(reopened.note, "");

  // Then a new QA_HOLD referencing the newer handoff applies again, and a later WORK_STARTED
  // again stays HOLD (the exact PR #8 sequence repeats on the next round).
  const reheld = resolveGitHubStatus({
    repo: REPO2,
    headSha: OLD_HEAD,
    body: `업무 ID: ${BID}`,
    comments: [
      ...seq,
      ghComment(
        8276436821,
        `[QA_READY]\n업무 ID: ${BID}\n새 HEAD SHA: ${OLD_HEAD}\n보완 대상 QA 코멘트: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-8276184901`,
        "2027-01-01T07:55:08Z",
      ),
      ghComment(
        8276485016,
        `[QA_HOLD]\n업무 ID: ${BID}\nHEAD SHA: ${OLD_HEAD}\n인계 GitHub 댓글 ID: 8276436821\n인계 URL: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-8276436821`,
        "2027-01-01T07:57:34Z",
      ),
      ghComment(8276485099, `[WORK_STARTED]\n업무 ID: ${BID}\n수신 확인`, "2027-01-01T07:58:00Z"),
    ],
  });
  assert.equal(reheld.status, "HOLD");
  assert.equal(reheld.markerCommentId, "8276485016");
  assert.equal(reheld.holdSuppressedMarkers, 2);
});

// ---------------------------------------------------------------------------
// PR #8 QA comment 8276686429: concrete evidence linkage + strict chain order
// ---------------------------------------------------------------------------

test("QA 8276686429 #1: empty / punctuation-only labels are NOT concrete evidence; real linked values are", () => {
  const ctx = { repo: REPO2, number: 8, headSha: SHA_A };
  const body = (tag, line) => `[${tag}]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${line}`;

  // Exact case: bare '승인 근거:' (and friends) with no value.
  for (const label of ["승인 근거:", "승인 근거:   ", "승인 근거: ---", "승인 근거: ...", "승인 근거:\n", "승인 ID:", "approval id:", "approval id: ...", "완료 근거:"]) {
    assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", label), SHA_A, "approval", ctx), false, `approval label ${JSON.stringify(label)}`);
  }
  for (const label of ["완료 근거:", "완료 근거:   ", "완료 근거: ---", "머지 커밋:", "merge commit:", "commit: ..."]) {
    assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", label), SHA_A, "completion", ctx), false, `completion label ${JSON.stringify(label)}`);
  }
  // Short / letter-only / digit-only / symbol-only approval tokens are rejected (need >=8 chars with letters + digits).
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", "승인 ID: T-8"), SHA_A, "approval", ctx), false);
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", "승인 ID: --------"), SHA_A, "approval", ctx), false);
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", "승인 ID: abcdefgh"), SHA_A, "approval", ctx), false);

  // Positive controls: approval ID token, same-repo item URL, labeled merge commit SHA, commit/release URL.
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", "승인 ID: AI-OFFICE-APPROVAL-20270101"), SHA_A, "approval", ctx), true);
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/pull/8#issuecomment-501`), SHA_A, "approval", ctx), true);
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", `머지 커밋: ${SHA_B}`), SHA_A, "completion", ctx), true);
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", `완료: https://github.com/${REPO2}/commit/${SHA_B}`), SHA_A, "completion", ctx), true);
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", `완료: https://github.com/${REPO2}/releases/tag/v1.0.0`), SHA_A, "completion", ctx), true);

  // Unrelated third-party repo URL is rejected on either marker.
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", "승인: https://github.com/other/unrelated/pull/99"), SHA_A, "approval", ctx), false);
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", "완료: https://github.com/other/unrelated/pull/99"), SHA_A, "completion", ctx), false);
  // Same repo but another PR/issue number is not this item (unless explicitly linked).
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/pull/999`), SHA_A, "approval", ctx), false);
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", `완료: https://github.com/${REPO2}/issues/999`), SHA_A, "completion", ctx), false);
  // Bare self/linked issue URL (no comment anchor) is never evidence, even for a linked issue.
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/issues/7`), SHA_A, "approval", { ...ctx, linkedIssueNumbers: [7] }), false);
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/pull/8`), SHA_A, "approval", ctx), false);
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", `완료: https://github.com/${REPO2}/pull/8`), SHA_A, "completion", ctx), false);
  // A linked issue URL is accepted only with a real, meaning-verified thread comment anchor.
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/issues/7#issuecomment-501`), SHA_A, "approval", { ...ctx, linkedIssueNumbers: [7], validCommentIds: ["501"], handoffCommentId: "501" }), true);
  // The marker's own HEAD SHA is never evidence (labeled or as /commit/<HEADSHA> URL, full or prefix).
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", `머지 커밋: ${SHA_A}`), SHA_A, "completion", ctx), false);
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", `완료: https://github.com/${REPO2}/commit/${SHA_A}`), SHA_A, "completion", ctx), false);
  assert.equal(hasConcreteEvidence(body("WORK_COMPLETED", `완료: https://github.com/${REPO2}/commit/${SHA_A.slice(0, 12)}`), SHA_A, "completion", ctx), false);
  // Explicit #issuecomment-N counts only when the ID is a real comment in this item's thread
  // AND that comment carries the meaning that verifies the claimed action (QA/approval anchor).
  const threadCtx = { ...ctx, validCommentIds: ["501", "502"], qaPassCommentId: "501", handoffCommentId: "501" };
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", "승인: #issuecomment-777"), SHA_A, "approval", threadCtx), false);
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", "승인: #issuecomment-501"), SHA_A, "approval", threadCtx), true);
  // 502 exists in the thread but is not an approval/QA anchor comment → not approval evidence.
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", "승인: #issuecomment-502"), SHA_A, "approval", threadCtx), false);
  // The same comment anchor rules apply to full URLs with #issuecomment anchors.
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/pull/8#issuecomment-777`), SHA_A, "approval", threadCtx), false);
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/pull/8#issuecomment-502`), SHA_A, "approval", threadCtx), false);
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/pull/8#issuecomment-501`), SHA_A, "approval", threadCtx), true);
  // Self-citation (the marker citing its own comment ID) is never independent evidence.
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/pull/8#issuecomment-501`), SHA_A, "approval", { ...threadCtx, selfCommentId: "501" }), false);
  // A malformed comment anchor is rejected.
  assert.equal(hasConcreteEvidence(body("FINAL_APPROVED", `승인: https://github.com/${REPO2}/pull/8#issuecomment-`), SHA_A, "approval", ctx), false);
});

test("QA 8276686429 #2: valid QA_PASS then FINAL_APPROVED/WORK_COMPLETED with empty '승인 근거:' does NOT promote to 완료", () => {
  const flow = (approvalLine, completionLine) => resolveGitHubStatus({
    repo: REPO2,
    number: 8,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${approvalLine}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${completionLine}`, "2027-01-01T00:04:00Z"),
    ],
  });

  const empty = flow("승인 근거:", "승인 근거:");
  assert.equal(empty.status, "QA 검증중");
  assert.equal(empty.note, QA_PASS_NOTE);
  assert.equal(empty.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(empty.ignoredUnverifiedCompletionMarkers, 1);

  // #3 exact case: unrelated third-party repo URL on both markers never promotes either.
  const thirdParty = flow(
    "승인: https://github.com/other/unrelated/pull/99",
    "완료: https://github.com/other/unrelated/pull/99",
  );
  assert.equal(thirdParty.status, "QA 검증중");
  assert.equal(thirdParty.note, QA_PASS_NOTE);
  assert.equal(thirdParty.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(thirdParty.ignoredUnverifiedCompletionMarkers, 1);

  // Same repo but an unrelated item number is rejected too.
  const otherNumber = flow(
    `승인: https://github.com/${REPO2}/pull/999`,
    `완료: https://github.com/${REPO2}/issues/999`,
  );
  assert.equal(otherNumber.status, "QA 검증중");
  assert.equal(otherNumber.note, QA_PASS_NOTE);
});

test("QA 8276686429 #4: out-of-order chain (QA_PASS → WORK_COMPLETED → FINAL_APPROVED) does NOT promote; later valid WORK_COMPLETED after approval does", () => {
  const ready = ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z");
  const pass = ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z");
  const completedBefore = ghComment(102, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n완료: https://github.com/${REPO2}/pull/8#issuecomment-101`, "2027-01-01T00:03:00Z");
  const approved = ghComment(103, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n승인: https://github.com/${REPO2}/pull/8#issuecomment-101`, "2027-01-01T00:04:00Z");
  const reversed = resolveGitHubStatus({ repo: REPO2, number: 8, headSha: SHA_A, body: "업무 ID: T-8", comments: [ready, pass, completedBefore, approved] });
  assert.equal(reversed.status, "QA 검증중");
  assert.equal(reversed.note, QA_PASS_NOTE);
  assert.equal(reversed.ignoredUnverifiedCompletionMarkers, 1);
  assert.equal(reversed.pendingFinalApproval, true);

  // A WORK_COMPLETED that comes before QA_PASS never satisfies the chain either.
  const beforePass = resolveGitHubStatus({
    repo: REPO2, number: 8, headSha: SHA_A, body: "업무 ID: T-8",
    comments: [
      ready,
      ghComment(104, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n머지 커밋: ${SHA_B}`, "2027-01-01T00:01:30Z"),
      pass,
      approved,
    ],
  });
  assert.equal(beforePass.status, "QA 검증중");
  assert.equal(beforePass.ignoredUnverifiedCompletionMarkers, 1);

  // If a later valid WORK_COMPLETED appears AFTER the FINAL_APPROVED, the chain resolves to 완료.
  const laterCompleted = resolveGitHubStatus({
    repo: REPO2, number: 8, headSha: SHA_A, body: "업무 ID: T-8",
    comments: [
      ready, pass, completedBefore, approved,
      ghComment(105, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n완료: https://github.com/${REPO2}/pull/8#issuecomment-103`, "2027-01-01T00:05:00Z"),
    ],
  });
  assert.equal(laterCompleted.status, "완료");
  assert.equal(laterCompleted.marker, "WORK_COMPLETED");
});

test("QA 8276686429: full valid ordered chain with same-repo evidence URLs / approval ID / merge commit SHA resolves to 완료", () => {
  const flow = (approvalLine, completionLine) => resolveGitHubStatus({
    repo: REPO2,
    number: 8,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${approvalLine}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${completionLine}`, "2027-01-01T00:04:00Z"),
    ],
  });

  // (a) same-repo evidence URLs pointing at this PR (#8) with real in-thread comment anchors
  const withUrls = flow(
    `승인: https://github.com/${REPO2}/pull/8#issuecomment-101`,
    `완료: https://github.com/${REPO2}/pull/8#issuecomment-102`,
  );
  assert.equal(withUrls.status, "완료");
  assert.equal(withUrls.marker, "WORK_COMPLETED");
  assert.equal(withUrls.businessId, "T-8");
  assert.equal(withUrls.ignoredUnverifiedApprovalMarkers, 0);
  assert.equal(withUrls.ignoredUnverifiedCompletionMarkers, 0);

  // (b) approval ID token + explicitly labeled merge commit SHA
  const withIdAndSha = flow("승인 ID: AI-OFFICE-APPROVAL-20270101", `머지 커밋: ${SHA_B}`);
  assert.equal(withIdAndSha.status, "완료");

  // (c) approval ID token + same-repo commit URL (SHA distinct from HEAD)
  const withCommitUrl = flow("승인 ID: AI-OFFICE-APPROVAL-20270101", `완료: https://github.com/${REPO2}/commit/${SHA_B}`);
  assert.equal(withCommitUrl.status, "완료");

  // (d) explicit #issuecomment-N pointing at a real comment in this item's thread
  const withThreadRef = flow("승인: #issuecomment-101", "완료: #issuecomment-102");
  assert.equal(withThreadRef.status, "완료");
});

// ---------------------------------------------------------------------------
// PR #8 QA comment 8276924314: evidence reference existence & meaning verification
// ---------------------------------------------------------------------------

test("QA 8276924314 (a): valid QA_READY → QA_PASS then FINAL_APPROVED + WORK_COMPLETED with only the bare self-PR URL never promotes to 완료", () => {
  const SELF_PR = `https://github.com/${REPO2}/pull/8`;
  const flow = (approvalLine, completionLine) => resolveGitHubStatus({
    repo: REPO2,
    number: 8,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${approvalLine}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${completionLine}`, "2027-01-01T00:04:00Z"),
    ],
  });

  const bare = flow(`승인: ${SELF_PR}`, `완료: ${SELF_PR}`);
  assert.equal(bare.status, "QA 검증중");
  assert.equal(bare.note, QA_PASS_NOTE);
  assert.equal(bare.note, "QA PASS (최종 승인 대기)");
  assert.equal(bare.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(bare.ignoredUnverifiedCompletionMarkers, 1);

  // The same bare link to the /issues/ form with this item's number is rejected too.
  const bareIssue = flow(`승인: https://github.com/${REPO2}/issues/8`, `완료: https://github.com/${REPO2}/issues/8`);
  assert.equal(bareIssue.status, "QA 검증중");
  assert.equal(bareIssue.note, QA_PASS_NOTE);
  assert.equal(bareIssue.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(bareIssue.ignoredUnverifiedCompletionMarkers, 1);

  // Direct helper checks: no item URL without a comment anchor counts on either marker.
  const ctx = { repo: REPO2, number: 8, headSha: SHA_A };
  assert.equal(hasConcreteEvidence(`[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n승인: ${SELF_PR}`, SHA_A, "approval", ctx), false);
  assert.equal(hasConcreteEvidence(`[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n완료: ${SELF_PR}`, SHA_A, "completion", ctx), false);
});

test("QA 8276924314 (b): non-existent #issuecomment-999999999999999 anchor never promotes to 완료 (stays QA 검증중)", () => {
  const FAKE_URL = `https://github.com/${REPO2}/pull/8#issuecomment-999999999999999`;
  const flow = (approvalLine, completionLine) => resolveGitHubStatus({
    repo: REPO2,
    number: 8,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${approvalLine}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${completionLine}`, "2027-01-01T00:04:00Z"),
    ],
  });

  const withUrl = flow(`승인: ${FAKE_URL}`, `완료: ${FAKE_URL}`);
  assert.equal(withUrl.status, "QA 검증중");
  assert.equal(withUrl.note, QA_PASS_NOTE);
  assert.equal(withUrl.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(withUrl.ignoredUnverifiedCompletionMarkers, 1);

  // The same non-existent ID written as a bare `#issuecomment-N` token is rejected as well.
  const withToken = flow("승인: #issuecomment-999999999999999", "완료: #issuecomment-999999999999999");
  assert.equal(withToken.status, "QA 검증중");
  assert.equal(withToken.note, QA_PASS_NOTE);
  assert.equal(withToken.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(withToken.ignoredUnverifiedCompletionMarkers, 1);
});

test("QA 8276924314: real thread comment anchors must match the claimed action's meaning; plain/untrusted/self references never count", () => {
  const flow = (extraComments, approvalLine, completionLine) => resolveGitHubStatus({
    repo: REPO2,
    number: 8,
    headSha: SHA_A,
    body: "업무 ID: T-8",
    comments: [
      ghComment(100, `[QA_READY]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}`, "2027-01-01T00:01:00Z"),
      ghComment(101, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:00Z"),
      ...extraComments,
      ghComment(102, `[FINAL_APPROVED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${approvalLine}`, "2027-01-01T00:03:00Z"),
      ghComment(103, `[WORK_COMPLETED]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n${completionLine}`, "2027-01-01T00:04:00Z"),
    ],
  });

  // (1) A real plain comment exists in the thread, but it cannot verify an approval/completion action.
  const plainComment = ghComment(150, "LGTM 👍", "2027-01-01T00:02:30Z");
  const plain = flow([plainComment], `승인: https://github.com/${REPO2}/pull/8#issuecomment-150`, `완료: https://github.com/${REPO2}/pull/8#issuecomment-150`);
  assert.equal(plain.status, "QA 검증중");
  assert.equal(plain.note, QA_PASS_NOTE);
  assert.equal(plain.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(plain.ignoredUnverifiedCompletionMarkers, 1);

  // (2) A trusted [QA_READY] comment is an approval anchor, but it cannot verify WORK_COMPLETED.
  const readyAsCompletion = flow([], `승인: https://github.com/${REPO2}/pull/8#issuecomment-101`, "완료: https://github.com/${REPO2}/pull/8#issuecomment-100");
  assert.equal(readyAsCompletion.status, "QA 검증중");
  assert.equal(readyAsCompletion.note, QA_PASS_NOTE);
  assert.equal(readyAsCompletion.ignoredUnverifiedCompletionMarkers, 1);
  assert.equal(readyAsCompletion.pendingFinalApproval, true);

  // (3) A marker citing its own comment ID is never independent evidence.
  const selfRef = flow([], "승인: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-102", "완료: https://github.com/Tomi-Peter/ai-office/pull/8#issuecomment-103");
  assert.equal(selfRef.status, "QA 검증중");
  assert.equal(selfRef.note, QA_PASS_NOTE);
  assert.equal(selfRef.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(selfRef.ignoredUnverifiedCompletionMarkers, 1);

  // (4) An untrusted third-party comment (even marked [QA_PASS]) is not a valid anchor.
  const untrustedPass = ghComment(160, `[QA_PASS]\n업무 ID: T-8\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 100`, "2027-01-01T00:02:40Z", { login: "mallory-qa" }, "NONE");
  const untrustedAnchor = flow([untrustedPass], `승인: https://github.com/${REPO2}/pull/8#issuecomment-160`, `완료: https://github.com/${REPO2}/pull/8#issuecomment-160`);
  assert.equal(untrustedAnchor.status, "QA 검증중");
  assert.equal(untrustedAnchor.note, QA_PASS_NOTE);
  assert.equal(untrustedAnchor.ignoredUnverifiedApprovalMarkers, 1);
  assert.equal(untrustedAnchor.ignoredUnverifiedCompletionMarkers, 1);

  // (5) Positive controls: the valid handoff QA_READY (100) verifies approval, and trusted
  // QA_PASS (101) / FINAL_APPROVED (102) verify completion.
  const approvedViaHandoff = flow([], `승인: https://github.com/${REPO2}/pull/8#issuecomment-100`, `완료: https://github.com/${REPO2}/pull/8#issuecomment-101`);
  assert.equal(approvedViaHandoff.status, "완료");
  assert.equal(approvedViaHandoff.marker, "WORK_COMPLETED");
  const approvedViaQaPass = flow([], `승인: https://github.com/${REPO2}/pull/8#issuecomment-101`, `완료: https://github.com/${REPO2}/pull/8#issuecomment-102`);
  assert.equal(approvedViaQaPass.status, "완료");
});

test("QA 8276924314: a closed/merged PR with bare self-PR link or non-existent anchor evidence is NOT shown as 완료", async () => {
  const closedPulls = [
    ghIssue(96, { title: "닫힌 PR (자체 링크만)", state: "closed", body: "업무 ID: T-CLOSE-A", pull_request: { url: "x" }, head: { sha: SHA_A }, merged_at: "2027-01-01T04:00:00Z", updated_at: "2027-01-01T04:00:00Z" }),
    ghIssue(97, { title: "닫힌 PR (가짜 앵커)", state: "closed", body: "업무 ID: T-CLOSE-B", pull_request: { url: "x" }, head: { sha: SHA_B }, merged_at: "2027-01-01T04:00:00Z", updated_at: "2027-01-01T04:00:00Z" }),
  ];
  const routes = baseRoutes({
    issues: [],
    closedPulls,
    comments: {
      96: [
        ghComment(960, `[QA_READY]\n업무 ID: T-CLOSE-A\nHEAD SHA: ${SHA_A}`, "2027-01-01T01:00:00Z"),
        ghComment(961, `[QA_PASS]\n업무 ID: T-CLOSE-A\nHEAD SHA: ${SHA_A}\n인계 GitHub 댓글 ID: 960`, "2027-01-01T02:00:00Z"),
        ghComment(962, `[FINAL_APPROVED]\n업무 ID: T-CLOSE-A\nHEAD SHA: ${SHA_A}\n승인: https://github.com/${REPO}/pull/96`, "2027-01-01T03:00:00Z"),
        ghComment(963, `[WORK_COMPLETED]\n업무 ID: T-CLOSE-A\nHEAD SHA: ${SHA_A}\n완료: https://github.com/${REPO}/pull/96`, "2027-01-01T04:00:00Z"),
      ],
      97: [
        ghComment(970, `[QA_READY]\n업무 ID: T-CLOSE-B\nHEAD SHA: ${SHA_B}`, "2027-01-01T01:00:00Z"),
        ghComment(971, `[QA_PASS]\n업무 ID: T-CLOSE-B\nHEAD SHA: ${SHA_B}\n인계 GitHub 댓글 ID: 970`, "2027-01-01T02:00:00Z"),
        ghComment(972, `[FINAL_APPROVED]\n업무 ID: T-CLOSE-B\nHEAD SHA: ${SHA_B}\n승인: https://github.com/${REPO}/pull/97#issuecomment-999999999999999`, "2027-01-01T03:00:00Z"),
        ghComment(973, `[WORK_COMPLETED]\n업무 ID: T-CLOSE-B\nHEAD SHA: ${SHA_B}\n완료: https://github.com/${REPO}/pull/97#issuecomment-999999999999999`, "2027-01-01T04:00:00Z"),
      ],
    },
  });
  const res = await fetchGitHubTasks({ repos: [REPO], fetchImpl: makeFetch(routes), storage: memStorage(), now: () => 1000 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.tasks, []);
});

// ---------------------------------------------------------------------------
// CSP verification (source + built root index.html)
// ---------------------------------------------------------------------------

function cspOf(html) {
  const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
  assert.ok(m, "CSP meta tag present");
  return m[1];
}

test("CSP allows exactly https://api.github.com in connect-src in source and root output (no wildcard, no weakening)", () => {
  const files = [resolve(HERE, "../index.html"), resolve(HERE, "../../index.html")];
  for (const file of files) {
    const csp = cspOf(readFileSync(file, "utf8"));
    const directives = Object.fromEntries(csp.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
      const [k, ...rest] = d.split(/\s+/);
      return [k, rest];
    }));
    assert.ok(directives["connect-src"].includes("https://api.github.com"), `${file}: api.github.com allowed`);
    assert.ok(directives["connect-src"].includes("https://urghqmfpwhbzzgnijomx.supabase.co"), `${file}: supabase still allowed`);
    assert.equal(directives["connect-src"].filter((s) => s.includes("api.github.com")).length, 1);
    assert.equal(directives["connect-src"].some((s) => s.includes("*")), false, "no wildcard in connect-src");
    assert.equal(csp.includes("unsafe-inline"), false, "no unsafe-inline");
    assert.deepEqual(directives["default-src"], ["'self'"]);
    assert.deepEqual(directives["script-src"], ["'self'"]);
    assert.deepEqual(directives["object-src"], ["'none'"]);
    assert.deepEqual(directives["base-uri"], ["'self'"]);
    assert.deepEqual(directives["form-action"], ["'self'"]);
  }
});


test("Metaverse: explicit assignment and later owner update, no name-only guesses", async () => {
  const {readOfficeAssignment}=await import("../.test-build/githubSource.js");
  const owner={id:10,user:{login:"Tomi-Peter"}};
  const body="[WORK_REQUEST]\n토미 승인: 피클 실행 PM/개발 책임자에게 전달.";
  assert.deepEqual(readOfficeAssignment(REPO2,body,owner,[]),{agent:"pickle",commentId:null});
  const change={id:8283612962,body:"[OWNER_UPDATE] 토미 지시로 본 이슈의 구현 담당을 ChatGPT로 변경. 피클은 이 작업을 착수하지 말고 검과 룬에 집중.",user:{login:"Tomi-Peter"},created_at:"2027-01-01T00:00:00Z"};
  assert.deepEqual(readOfficeAssignment(REPO2,body,owner,[change]),{agent:"chatgpt",commentId:"8283612962"});
  assert.equal(readOfficeAssignment(REPO2,"일반 보고서: 피클이 개발하고 ChatGPT가 검토.",owner,[]),null);
  assert.deepEqual(readOfficeAssignment(REPO2,body,owner,[{...change,user:{login:"someone-else"}}]),{agent:"pickle",commentId:null});
  assert.equal(readOfficeAssignment(REPO2,"[WORK_REQUEST]\n담당: 뮤즈",{id:11,user:{login:"other"}},[]),null);
});
