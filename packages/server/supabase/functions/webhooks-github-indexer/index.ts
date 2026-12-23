/**
 * V5.3 §2.3.4: GitHub App webhook handler for the RAG codebase indexer.
 *
 * - Verifies X-Hub-Signature-256 against the webhook secret (timing-safe).
 * - Mints a short-lived installation access token via the GitHub App private key.
 * - Diff-walks the push (added + modified + removed paths), pulls file
 *   contents via the contents API, chunks them, embeds, and upserts into
 *   project_codebase_files. Removed paths are tombstoned, not hard-deleted.
 *
 * Env required:
 *   GITHUB_APP_ID                — numeric App ID
 *   GITHUB_APP_PRIVATE_KEY       — PEM (no passphrase)
 *   GITHUB_APP_WEBHOOK_SECRET    — secret configured on the App
 */

import { Hono } from 'npm:hono@4';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { limitBody } from '../_shared/body-limit.ts';
import { answerAfterBody } from '../_shared/read-body-capped.ts';
import { chunk, sha256Hex } from '../_shared/code-indexer.ts';
import type { CodebaseScopeSettings } from '../_shared/codebase-scope.ts';
import {
  dispatchInternalIndexerRequest,
  handleInternalPushRequest,
  INTERNAL_PUSH_REPO_COLUMNS,
  type InternalIndexerBody,
  type InternalPushRepoRow,
} from '../_shared/indexer-internal.ts';
import { createEmbedding, createEmbeddingBatch } from '../_shared/embeddings.ts';
import { log as rootLog } from '../_shared/logger.ts';
import { deliveryLogFields } from '../_shared/github-delivery-log.ts';
import { ensureSentry, sentryHonoErrorHandler } from '../_shared/sentry.ts';
import { requireServiceRoleAuth } from '../_shared/auth.ts';
import { finalizeFixClosedUnmerged, finalizeFixMerge, holdReportsFoldedLate } from '../_shared/fix-merge.ts';
import { deciderFromGithub, mushiAppSlug, type GithubActor } from '../_shared/fix-decisions.ts';
import {
  fetchPullReviews,
  recordAttention,
  reviewCommentRow,
  reviewRow,
  reviewRowsFromList,
  type GithubReview,
  type GithubReviewComment,
} from '../_shared/fix-attention.ts';
import { isReadRow } from '../_shared/diff-read-gate.ts';
import { requeueAfterRead } from '../_shared/diff-read-db.ts';
import { mushiReportIds } from '../_shared/release-ship.ts';
import { adoptOutsideFixPr, type OutsidePrPayload } from '../_shared/outside-fix-pr.ts';
import { findFoldingPr, shipCheckClosedFix, shipScanMergedPr, type ShipAttemptRow } from '../_shared/fix-release-ship.ts';
import { ShipGithub, toPullFacts } from '../_shared/release-ship-github.ts';
import { requeueReviewForNewHead } from '../_shared/fix-review-db.ts';
import { canonicalPrUrl } from '../_shared/pr-substance.ts';
import { classifyIndexerError } from '../_shared/sweep-error-classifier.ts';
import { fetchRepoTreeWithBranchFallback, lookupBranchHeadSha } from '../_shared/github-branch.ts';
import { isAdvisoryCheckRun, parseGithubRepoUrl, platformGithubTokenFor, resolveProjectGithubToken as resolveCiGithubToken } from '../_shared/github.ts';
import { applyHeadCheckRollup, type HeadCheckDb } from '../_shared/check-run-head.ts';
import {
  ciGithub,
  ciJobRow,
  fetchJob,
  fetchJobAnnotations,
  fixCiInfraFromRows,
  needsAnnotations,
  noteRunnersFromJobs,
  repoFullName,
  upsertCiJobs,
  type GhJob,
} from '../_shared/ci-jobs.ts';
import { describeCiInfra, type FixCiInfra } from '../_shared/ci-infra.ts';
import { applyGuardMergeForPr } from '../_shared/bug-guards-db.ts';
import { ciCheckEvent } from '../_shared/fix-timeline.ts';
import { extractImportSpecifiers } from '../_shared/import-resolve.ts';
import {
  chunkKey,
  planChunkWrites,
  pushBranchDecision,
  type PlannedChunk,
  type StoredChunk,
} from '../_shared/codebase-index-plan.ts';
import {
  CODEBASE_CHUNK_UPSERT_BATCH,
  upsertCodebaseChunks,
  type CodebaseChunkWrite,
} from '../_shared/codebase-chunk-upsert.ts';
import { envInt } from '../_shared/env-int.ts';
import { runInBackground } from '../_shared/background.ts';
import { recheckPrCheck, startPrCheck, type PrEvent } from '../_shared/pr-check-db.ts';
import { PR_CHECK_NAME } from '../_shared/pr-check.ts';
import { liveDetailsUrl, liveGithub } from '../_shared/pr-check-github.ts';
import {
  DEFAULT_SWEEP_RUN_FILES,
  INDEX_FILE_CAP_ENV,
  MAX_INDEXED_FILE_BYTES,
  admitPushPaths,
  emptyEligibleError,
  isStorableBlob,
  indexFileCapForPlan,
  indexPathFilter,
  measureIndexCoverage,
  pushCoverageUpdate,
  selectSweepFiles,
  pathsOutsideFilter,
  sweepOutcome,
  type IndexCoverage,
  type IndexFileCap,
} from '../_shared/index-coverage.ts';
import { clearResolvedPushIndexError } from '../_shared/github-push-forward.ts';
import { resolveProjectPlan } from '../_shared/quota.ts';
import { syncInventoryFromPush } from '../_shared/inventory-push-sync.ts';
import { matchFramePathsToTree, normalizeFramePath } from '../_shared/sentry-frames.ts';
import { reportFramePaths } from '../_shared/report-seeds.ts';
import { createWebhookMiddleware, ReplayAttackError, RateLimitError } from '../_shared/webhook-middleware.ts';
import {
  DISPATCHABLE_CLOUD_AGENTS,
  applyCloudAgentOutcome,
  parseCloudAgentBranchRef,
} from '../_shared/agent-adapters.ts';
import { routeGithubShipEvent, type GithubShipPayload } from '../_shared/auto-release.ts';
import { routeGithubDeployOps } from '../_shared/ops-sources.ts';
import { pgSafeSlice, pgSafeText } from '../_shared/pg-text.ts';
import { dbDiagnosticMessage, isTransientDbConnectionError, logDbFailure } from '../_shared/error-codes.ts';
import { projectIdsForRepo, RepoLookupError } from './repo-projects.ts';
import { invokeVulnWatchWithTrigger, listPrFileNames, rescanAfterDependencyMerge } from '../_shared/dep-pr-rescan.ts';
import { cachedLoadFreeze } from '../_shared/health-signals.ts';
import { RADAR_VULN_GATE } from '../_shared/radar/gates.ts';
import { projectOrgRow } from '../_shared/project-org.ts';
import { clientIpOf } from '../_shared/edge-proxy.ts';

ensureSentry('webhooks-github-indexer');

const log = rootLog.child('webhooks-github-indexer');
const app = new Hono();
// A repo-binding lookup that hit a pooler outage (MUSHI-MUSHI-SERVER-2S) or
// the hosted gateway body "Project not specified." is a warn and a 503: the
// delivery still shows failed and can be redelivered, but Sentry gets no
// event. Anything else is reported.
app.onError((err, c) => {
  if (err instanceof RepoLookupError && isTransientDbConnectionError(err.dbError)) {
    log.warn(err.message, { db_code: err.dbError.code ?? null, transient: true });
    return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Database briefly unavailable; redeliver.' } }, 503);
  }
  return sentryHonoErrorHandler(err, c);
});

function getDb() {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { persistSession: false } },
  );
}

async function verifySignature(req: Request, raw: string): Promise<boolean> {
  const secret = Deno.env.get('GITHUB_APP_WEBHOOK_SECRET');
  if (!secret) return false;
  const sig = req.headers.get('X-Hub-Signature-256') ?? '';
  if (!sig.startsWith('sha256=')) return false;
  const expected = await hmacSha256Hex(secret, raw);
  return timingSafeEqual(sig.slice(7), expected);
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

/**
 * A commit's subject (its first line) through the App installation, for the
 * Ops release post. Null on any failure: the post then goes out without one.
 */
async function githubCommitSubject(repo: string, sha: string, installationId: number): Promise<string | null> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9a-f]{7,64}$/i.test(sha)) return null;
  try {
    const token = await mintInstallationToken(installationId);
    const res = await fetch(`https://api.github.com/repos/${repo}/commits/${sha}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mushi-mushi-ops' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { commit?: { message?: string } };
    const subject = (body.commit?.message ?? '').split('\n')[0].trim();
    return subject || null;
  } catch {
    return null;
  }
}

/**
 * Mint a JWT for the App, exchange for an installation token. JWTs are tiny —
 * we sign in-process via Web Crypto rather than pulling jose into the bundle.
 */
async function mintInstallationToken(installationId: number): Promise<string> {
  const appId = Deno.env.get('GITHUB_APP_ID');
  const pem = Deno.env.get('GITHUB_APP_PRIVATE_KEY');
  if (!appId || !pem) throw new Error('GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY required');

  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = { iat: now - 30, exp: now + 540, iss: appId };
  const enc = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const data = `${enc(header)}.${enc(payload)}`;

  const key = await importPkcs8(pem);
  const sig = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    key,
    new TextEncoder().encode(data),
  );
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  const jwt = `${data}.${sigB64}`;

  const res = await fetch(
    `https://api.github.com/app/installations/${installationId}/access_tokens`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    },
  );
  if (!res.ok) throw new Error(`installation token mint failed: ${res.status}`);
  const body = (await res.json()) as { token: string };
  return body.token;
}

async function importPkcs8(pem: string): Promise<CryptoKey> {
  const stripped = pem
    .replace(/-----BEGIN [A-Z ]+-----/, '')
    .replace(/-----END [A-Z ]+-----/, '')
    .replace(/\s+/g, '');
  const der = Uint8Array.from(atob(stripped), (c) => c.charCodeAt(0));
  return await crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

/**
 * Encode a repo-relative file path for the GitHub Contents API. Each segment
 * is percent-encoded independently so characters like `#` or spaces are escaped
 * but the path separators stay as literal `/` — `encodeURIComponent` on the
 * whole string would convert `/` to `%2F` and turn every subdirectory file
 * into a 404.
 */
function encodeRepoPath(path: string): string {
  return path
    .split('/')
    .filter((seg) => seg.length > 0)
    .map(encodeURIComponent)
    .join('/');
}

/**
 * One file's text at `ref`. `unstorable` (gone, empty, over the size limit)
 * can never be indexed; `error` is transient and retried by the next sweep.
 */
async function fetchFileForIndex(
  token: string,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<{ text: string } | { skip: 'unstorable' } | { skip: 'error'; detail: string }> {
  const res = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/contents/${encodeRepoPath(path)}?ref=${encodeURIComponent(ref)}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.raw',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    },
  );
  if (res.status === 404) return { skip: 'unstorable' };
  if (!res.ok) {
    log.warn('contents fetch failed', { path, status: res.status });
    return { skip: 'error', detail: `contents fetch ${res.status} for ${path}` };
  }
  const text = await res.text();
  if (text.length === 0 || text.length > MAX_INDEXED_FILE_BYTES) return { skip: 'unstorable' };
  return { text };
}

async function fetchFileContents(
  token: string,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  const got = await fetchFileForIndex(token, owner, repo, path, ref);
  return 'text' in got ? got.text : null;
}

app.get('/webhooks-github-indexer/health', (c) => c.json({ ok: true }));

/**
 * Append one row to `fix_events` for a given fix_attempt. Idempotent via
 * `dedupe_key` — re-delivered GitHub webhooks won't duplicate.
 *
 * This is a best-effort observability write: if it fails we just log and
 * move on, because the downstream endpoint will still synthesise a
 * (lower-fidelity) timeline from the columns on `fix_attempts` itself.
 */
async function emitFixEvent(
  db: ReturnType<typeof getDb>,
  row: {
    fix_attempt_id: string;
    project_id: string;
    kind:
      | 'dispatched'
      | 'started'
      | 'branch'
      | 'commit'
      | 'pr_opened'
      | 'ci_started'
      | 'ci_resolved'
      | 'pr_state_changed'
      | 'completed'
      | 'failed';
    status?: 'ok' | 'fail' | 'pending' | null;
    label: string;
    detail?: string | null;
    at?: string | null;
    dedupe_key?: string | null;
    payload?: Record<string, unknown> | null;
  },
): Promise<void> {
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: row.fix_attempt_id,
    project_id: row.project_id,
    kind: row.kind,
    status: row.status ?? null,
    label: row.label,
    detail: row.detail ?? null,
    at: row.at ?? new Date().toISOString(),
    dedupe_key: row.dedupe_key ?? null,
    payload: row.payload ?? null,
  });
  if (error) {
    // Unique-violation on dedupe_key is expected on retries — don't warn.
    if (error.code !== '23505') {
      log.warn('fix_events insert failed (non-fatal)', { err: error.message, kind: row.kind });
    }
  }
}

/**
 * Handle every `pull_request.*` action we care about for the fix graph:
 * opened / reopened / ready_for_review / converted_to_draft / closed.
 * Updates `fix_attempts.pr_state` and emits one `pr_state_changed` event per
 * webhook so the graph can show the full lifecycle (draft -> open -> merged).
 * Merges still fall through to the billing-specific handler below.
 */
/**
 * Cloud-agent fallback for `pull_request` webhooks whose PR is not yet on any
 * `fix_attempts.pr_url`: Cursor Cloud / GitHub cloud-agent PRs are opened by
 * the VENDOR, so the first `pull_request.opened` delivery usually beats the
 * poller. Match the head ref against `fix_attempts.branch_name` (the branch
 * the fix-worker asked for, or the head_ref the poller learned) and then
 * against the `MUSHI-<report uuid>-<cursor-cloud|github-agent>` pattern that
 * generateCursorCloudBranchName produces. Only attempts that still have no
 * PR and belong to a cloud agent qualify, and only in `projectIds` (the
 * projects bound to the PR's repository, see repo-projects.ts): a head ref
 * is just a name, so the same ref in another tenant's repo must not match.
 */
async function matchCloudAttemptByHeadRef(
  db: ReturnType<typeof getDb>,
  headRef: string,
  projectIds: string[],
): Promise<{ id: string; project_id: string; report_id: string; agent: string } | null> {
  const cloudKinds = [...DISPATCHABLE_CLOUD_AGENTS];
  const { data: byBranch } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, agent')
    .in('project_id', projectIds)
    .eq('branch_name', headRef)
    .is('pr_url', null)
    // A combined fix's lead owns its branch and PR (ADR 0111).
    .is('combined_into', null)
    .in('agent', cloudKinds)
    .order('started_at', { ascending: false })
    .limit(1);
  if (byBranch && byBranch.length > 0) return byBranch[0];

  const parsed = parseCloudAgentBranchRef(headRef);
  if (!parsed) return null;
  const { data: byReport } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, agent')
    .in('project_id', projectIds)
    .eq('report_id', parsed.reportId)
    .is('pr_url', null)
    .is('combined_into', null)
    .in('agent', cloudKinds)
    .in('status', ['running', 'queued'])
    .order('started_at', { ascending: false })
    .limit(1);
  return byReport && byReport.length > 0 ? byReport[0] : null;
}

type PullRequestStatePayload = {
  action?: string;
  pull_request?: {
    merged?: boolean;
    html_url?: string;
    number?: number;
    draft?: boolean;
    state?: string;
    closed_at?: string | null;
    merged_at?: string | null;
    created_at?: string | null;
    title?: string | null;
    body?: string | null;
    delivery_id?: string;
    head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null };
    base?: { ref?: string };
    /** Who merged it (ADR 0124). */
    merged_by?: GithubActor | null;
  };
  repository?: { full_name?: string; default_branch?: string };
  installation?: { id?: number };
  /** Who acted: for `closed` without a merge, who closed it (ADR 0124). */
  sender?: GithubActor | null;
};

/**
 * A pull request that is not a Mushi fix merged into the default branch: a
 * release PR may carry fixes whose own PRs were closed without merging
 * (_shared/fix-release-ship.ts). Runs in the background: the webhook answers
 * inside GitHub's 10 s.
 */
async function scanMergedPrForShippedFixes(db: ReturnType<typeof getDb>, payload: PullRequestStatePayload): Promise<void> {
  const repo = repoFullName(payload.repository?.full_name ?? null)?.toLowerCase() ?? null;
  const release = toPullFacts(payload.pull_request);
  if (!repo || !release?.merged) return;
  const projectIds = await projectIdsForRepo(db, repo).catch(() => [] as string[]);
  if (projectIds.length === 0) return;
  const token = await resolveCiGithubToken(db, projectIds[0], payload.installation?.id ?? null).catch(() => null);
  if (!token) return;
  const promoted = await shipScanMergedPr(db as never, new ShipGithub((u, i) => fetch(u, i), token, 60), {
    repo,
    release,
    projectIds,
    now: new Date(),
    defaultBranch: payload.repository?.default_branch ?? null,
  });
  if (promoted > 0) log.info('release PR shipped closed fixes', { repo, pr: release.number, promoted });
}

/**
 * A merged pull request that changed a lockfile or a dependency manifest on the
 * default branch runs the vulnerability watch again for the repo's apps, once
 * per PR (_shared/dep-pr-rescan.ts). Background, never throws.
 */
async function rescanDependencyPr(db: ReturnType<typeof getDb>, payload: PullRequestStatePayload): Promise<void> {
  const repo = repoFullName(payload.repository?.full_name ?? null)?.toLowerCase() ?? null;
  const pr = payload.pull_request;
  if (!repo || typeof pr?.number !== 'number') return;
  const n = pr.number;
  const projectIds = await projectIdsForRepo(db, repo).catch(() => [] as string[]);
  await rescanAfterDependencyMerge(
    {
      repo,
      number: n,
      merged: pr.merged === true || !!pr.merged_at,
      baseRef: pr.base?.ref ?? null,
      defaultBranch: payload.repository?.default_branch ?? null,
      projectIds,
    },
    {
      listFiles: async () => {
        const token = await resolveCiGithubToken(db, projectIds[0], payload.installation?.id ?? null).catch(() => null);
        return token ? listPrFileNames((u, i) => fetch(u, i), token, repo, n) : null;
      },
      loadFrozen: () => cachedLoadFreeze(),
      alreadyScanned: async (projectId, trigger) => {
        const { data } = await db
          .from('gate_runs')
          .select('id')
          .eq('project_id', projectId)
          .eq('gate', RADAR_VULN_GATE)
          .eq('triggered_by', trigger)
          .limit(1);
        return (data ?? []).length > 0;
      },
      invoke: (projectId, trigger) => {
        const sent = invokeVulnWatchWithTrigger(projectId, trigger);
        if (sent) runInBackground(sent, 'dep-pr vuln-watch');
      },
      log: (message, fields) => log.info(message, fields),
    },
  );
}

/**
 * A pull request that is not a Mushi fix opened, or its body changed: it may
 * be a batch that lists reports whose fix PRs were closed before it existed
 * (_shared/fix-merge.ts holdReportsFoldedLate). Only a branch of the same
 * repository counts: a fork's PR text says nothing about this app's fixes.
 */
async function holdFoldedFromOpenPr(db: ReturnType<typeof getDb>, payload: PullRequestStatePayload): Promise<void> {
  const repo = repoFullName(payload.repository?.full_name ?? null)?.toLowerCase() ?? null;
  const pr = payload.pull_request;
  if (!repo || !pr?.number || !pr.html_url || pr.state !== 'open') return;
  if (pr.head?.repo?.full_name?.toLowerCase() !== repo) return;
  const reportIds = mushiReportIds(pr.body);
  if (reportIds.length === 0) return;
  const projectIds = await projectIdsForRepo(db, repo).catch(() => [] as string[]);
  const moved = await holdReportsFoldedLate(db as never, {
    repo,
    batch: { number: pr.number, url: pr.html_url },
    reportIds,
    projectIds,
    now: new Date(),
  });
  if (moved.length > 0) log.info('batch PR lists closed fixes: reports back in Fixing', { repo, pr: pr.number, moved: moved.length });
}

/**
 * A fix PR was decided: record the reviews it got (ADR 0124). The fallback
 * while the GitHub App does not send pull_request_review events; the rows are
 * the same ones those events write, so both never double-count. Background,
 * never throws.
 */
async function recordReviewsOnDecision(
  db: ReturnType<typeof getDb>,
  attempt: { id: string; project_id: string; pr_number?: number | null },
  payload: PullRequestStatePayload,
): Promise<void> {
  const repo = repoFullName(payload.repository?.full_name ?? null);
  const n = payload.pull_request?.number ?? attempt.pr_number ?? null;
  if (!repo || !n) return;
  const token = await resolveCiGithubToken(db, attempt.project_id, payload.installation?.id ?? null).catch(() => null);
  if (!token) return;
  const reviews = await fetchPullReviews((u, i) => fetch(u, i), token, repo, n);
  await recordAttention(db, reviewRowsFromList(attempt, reviews, mushiAppSlug()));
}

/**
 * `pull_request_review` (submitted / dismissed) and `pull_request_review_comment`
 * (created) on a fix PR: one attention row each (ADR 0124). Actor kind only.
 * A PR that is not a fix is ignored.
 */
async function handleReviewAttention(
  event: 'pull_request_review' | 'pull_request_review_comment',
  payload: {
    action?: string;
    review?: GithubReview;
    comment?: GithubReviewComment;
    pull_request?: { html_url?: string };
  },
): Promise<Response> {
  const json = (body: Record<string, unknown>, status = 202) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const wanted = event === 'pull_request_review' ? ['submitted', 'dismissed'] : ['created'];
  if (!wanted.includes(payload.action ?? '')) return json({ ok: true, ignored: `${event}.${payload.action ?? 'unknown'}` });
  const rawPrUrl = payload.pull_request?.html_url;
  if (!rawPrUrl) return json({ ok: true, ignored: 'no_pr_url' });
  const prUrl = canonicalPrUrl(rawPrUrl) ?? rawPrUrl;
  const db = getDb();
  const { data: attempt, error: attemptError } = await db
    .from('fix_attempts')
    .select('id, project_id')
    .in('pr_url', [...new Set([prUrl, rawPrUrl])])
    .is('combined_into', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (attemptError) throw new RepoLookupError(`fix_attempts lookup failed: ${attemptError.message}`, attemptError);
  if (!attempt) return json({ ok: true, ignored: 'pr_not_a_mushi_fix' });
  const row =
    event === 'pull_request_review'
      ? reviewRow(attempt, payload.review ?? {}, mushiAppSlug())
      : reviewCommentRow(attempt, payload.comment ?? {}, mushiAppSlug());
  if (!row) return json({ ok: true, ignored: 'no_review_id' });
  const recorded = await recordAttention(db, [row]);
  // ADR 0132: a person's review frees the merge queue row the gate blocked for it.
  if (recorded && isReadRow(row)) await requeueAfterRead(db as never, [attempt.id]);
  return json({ ok: true, fix_attempt_id: attempt.id, recorded }, 200);
}

/** A fix PR closed without merging: did its change ship in a release PR? Background, never throws. */
async function shipCheckClosedFixFromWebhook(
  db: ReturnType<typeof getDb>,
  attempt: ShipAttemptRow,
  payload: PullRequestStatePayload,
): Promise<void> {
  const token = await resolveCiGithubToken(db, attempt.project_id, payload.installation?.id ?? null).catch(() => null);
  if (!token) return;
  await shipCheckClosedFix(db as never, new ShipGithub((u, i) => fetch(u, i), token, 30), attempt, {
    now: new Date(),
    pull: toPullFacts(payload.pull_request),
  });
}

async function handlePullRequestState(
  payload: PullRequestStatePayload,
  deliveryId: string,
): Promise<Response> {
  const rawPrUrl = payload.pull_request?.html_url;
  if (!rawPrUrl)
    return new Response(JSON.stringify({ ok: true, ignored: 'no_pr_url' }), { status: 202 });
  // ADR 0030: Mushi stores PR URLs canonical (lowercase owner/repo); rows
  // written before that keep GitHub's casing, so match either spelling.
  const prUrl = canonicalPrUrl(rawPrUrl) ?? rawPrUrl;
  const prUrlForms = [...new Set([prUrl, rawPrUrl])];

  const db = getDb();
  const found = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, merged_at, pr_state')
    .in('pr_url', prUrlForms)
    // A combined fix's children carry its PR too; the lead owns it (ADR 0111).
    .is('combined_into', null)
    // Both spellings can match (a row from before canonical URLs and one
    // after): newest first, so maybeSingle never errors on two rows.
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (found.error) throw new RepoLookupError(`fix_attempts lookup failed: ${found.error.message}`, found.error);
  let attempt = found.data;
  // Any merged PR, a Mushi fix too: a lockfile change re-runs the vulnerability watch.
  // ADR 0129: a merged pull request moves the bug guards it renamed and retires the ones it deleted.
  if (payload.action === 'closed' && payload.pull_request?.merged && payload.repository?.full_name && payload.pull_request.number && payload.pull_request.head?.sha) {
    runInBackground(applyGuardMergeForPr(db as never, { repo: payload.repository.full_name, prNumber: payload.pull_request.number, headSha: payload.pull_request.head.sha }), 'bug-guards-merge');
  }
  if (payload.action === 'closed' && payload.pull_request?.merged) runInBackground(rescanDependencyPr(db, payload), 'dep-pr-rescan');
  if (!attempt && payload.action === 'closed' && payload.pull_request?.merged) {
    // Not a fix, merged: a release PR may have shipped closed fixes.
    runInBackground(scanMergedPrForShippedFixes(db, payload), 'release-ship-scan');
    return new Response(
      JSON.stringify({ ok: true, ignored: 'pr_not_a_mushi_fix', pr_url: prUrl, release_scan: true }),
      { status: 202, headers: { 'Content-Type': 'application/json' } },
    );
  }
  if (!attempt) {
    // Cloud-agent fallback: match by head ref while pr_url is still NULL.
    // applyCloudAgentOutcome guards on pr_url IS NULL at write time, so a
    // poller tick / v0 webhook racing this delivery still yields exactly one
    // PR write and one 'fix_pr_opened' notification.
    const headRef = payload.pull_request?.head?.ref ?? null;
    const isOpening =
      payload.action === 'opened' || payload.action === 'reopened' || payload.action === 'ready_for_review';
    const repoProjectIds = headRef && isOpening ? await projectIdsForRepo(db, payload.repository?.full_name) : [];
    const cloudAttempt =
      headRef && repoProjectIds.length > 0 ? await matchCloudAttemptByHeadRef(db, headRef, repoProjectIds) : null;
    // A person's own PR that names a report with no fix running becomes its fix (outside-fix-pr.ts,
    // ring 0 first). It then follows the same bookkeeping as a Mushi fix PR below.
    const outside =
      !cloudAttempt && (isOpening || payload.action === 'edited')
        ? await adoptOutsideFixPr(db as never, payload as OutsidePrPayload, (name) => projectIdsForRepo(db, name)).catch((err) => {
          log.warn('outside fix PR adoption failed', { prUrl, err: String(err).slice(0, 200) });
          return null;
        })
        : null;
    if (!cloudAttempt && !outside?.adopted.length) {
      // Not a fix: perhaps a batch opened after the fix PRs it folds closed.
      if (isOpening || payload.action === 'edited') runInBackground(holdFoldedFromOpenPr(db, payload), 'late-fold');
      return new Response(
        JSON.stringify({ ok: true, ignored: 'pr_not_a_mushi_fix', pr_url: prUrl }),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (outside?.adopted.length) log.info('outside fix PR adopted', { prUrl, adopted: outside.adopted, skipped: outside.skipped });
    const applied = cloudAttempt
      ? await applyCloudAgentOutcome(
        db,
        {
          attemptId: cloudAttempt.id,
          projectId: cloudAttempt.project_id,
          reportId: cloudAttempt.report_id,
          agent: cloudAttempt.agent,
        },
        { kind: 'pr_opened', prUrl, branch: headRef },
      )
      : { applied: true };
    if (cloudAttempt) {
      log.info('cloud-agent PR matched by head ref', {
        fixAttemptId: cloudAttempt.id,
        agent: cloudAttempt.agent,
        headRef,
        prUrl,
        applied: applied.applied,
        reason: applied.reason ?? null,
      });
    }
    // Re-read by pr_url so the pr_state bookkeeping below runs on the row
    // that now owns this PR (ours, or the one that won the race).
    const reread = await db
      .from('fix_attempts')
      .select('id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, merged_at, pr_state')
      .in('pr_url', prUrlForms)
      .is('combined_into', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (reread.error) throw new RepoLookupError(`fix_attempts lookup failed: ${reread.error.message}`, reread.error);
    attempt = reread.data;
    if (!attempt) {
      return new Response(
        JSON.stringify({ ok: true, matched_by: 'head_ref', applied: applied.applied, reason: applied.reason ?? null }),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      );
    }
  }

  // A fix PR's own title or body changed: nothing to record.
  if (payload.action === 'edited') {
    return new Response(JSON.stringify({ ok: true, ignored: 'pull_request.edited', fix_attempt_id: attempt.id }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // New commits on a reviewed PR (ADR 0030): follow the head and queue a
  // review of it. The old verdict keeps gating merges (a hold stays a hold)
  // until the new review completes.
  if (payload.action === 'synchronize') {
    const head = payload.pull_request?.head?.sha ?? null;
    if (head && head !== attempt.commit_sha) {
      const { error } = await db.from('fix_attempts').update({ commit_sha: head }).eq('id', attempt.id);
      if (error) throw new RepoLookupError(`the new head of a fix could not be saved: ${error.message}`, error);
    }
    const requeued = await requeueReviewForNewHead(
      db,
      { fixAttemptId: attempt.id, projectId: attempt.project_id, reportId: attempt.report_id, prUrl: attempt.pr_url },
      head,
    );
    log.info('PR synchronize: agent PR review', { fixAttemptId: attempt.id, head, review: requeued });
    // A push does not change the PR's lifecycle state: no pr_state event.
    return new Response(
      JSON.stringify({ ok: true, fix_attempt_id: attempt.id, synchronize: true, review: requeued }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  // Derive the new lifecycle state.
  let newState: 'open' | 'closed' | 'merged' | 'draft';
  if (payload.pull_request?.merged) newState = 'merged';
  else if (payload.pull_request?.state === 'closed') newState = 'closed';
  else if (payload.pull_request?.draft) newState = 'draft';
  else newState = 'open';

  // The attempt as the folded-PR check below reads it (a closure loses the narrowing).
  const closing = attempt;

  // Closed without merge: shared bookkeeping (pr_state, one "PR closed
  // without merge" event, report back out of 'fixing') so ci-sync and this
  // webhook agree and never double-emit.
  if (newState === 'closed') {
    const closed = await finalizeFixClosedUnmerged(db, attempt, {
      prNumber: payload.pull_request?.number ?? null,
      closedAt: payload.pull_request?.closed_at ?? null,
      source: 'webhook',
      decider: deciderFromGithub(payload.sender, mushiAppSlug()),
      // Folded into a batch PR that lists the report? Then it stays in Fixing (F8).
      findFold: async () => {
        const token = await resolveCiGithubToken(db, closing.project_id, payload.installation?.id ?? null).catch(() => null);
        return token ? findFoldingPr(new ShipGithub((u, i) => fetch(u, i), token, 6), closing as ShipAttemptRow, new Date()) : null;
      },
    });
    runInBackground(shipCheckClosedFixFromWebhook(db, attempt, payload), 'release-ship-check');
    runInBackground(recordReviewsOnDecision(db, attempt, payload), 'review-attention');
    if (closed.unsaved) throw new RepoLookupError(`a closed fix was not saved completely: ${closed.unsaved.message}`, closed.unsaved);
    return new Response(
      JSON.stringify({ ok: true, fix_attempt_id: attempt.id, pr_state: newState, report_status: closed.reportStatus }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const { error: stateError } = attempt.pr_state !== newState
    ? await db.from('fix_attempts').update({ pr_state: newState }).eq('id', attempt.id)
    : { error: null };
  // Thrown last: the rest of the delivery is still worth having now.
  const stateSaved = (res: Response): Response => {
    if (stateError) throw new RepoLookupError(`the state of a pull request could not be saved: ${stateError.message}`, stateError);
    return res;
  };

  await emitFixEvent(db, {
    fix_attempt_id: attempt.id,
    project_id: attempt.project_id,
    kind: 'pr_state_changed',
    status: newState === 'merged' ? 'ok' : 'pending',
    label: `PR ${newState}`,
    detail: `#${payload.pull_request?.number ?? '—'}`,
    dedupe_key: `pr:${deliveryId}`,
    payload: { action: payload.action, state: newState },
  });

  // If this is a merge, delegate to the existing billing handler so we still
  // record the `fixes_succeeded` usage_event.
  if (newState === 'merged') {
    runInBackground(recordReviewsOnDecision(db, attempt, payload), 'review-attention');
    return stateSaved(await handleFixPrMerged(payload));
  }

  return stateSaved(new Response(
    JSON.stringify({ ok: true, fix_attempt_id: attempt.id, pr_state: newState }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  ));
}

/**
 * Handle `check_run.*` events. Emits a `ci_started` (pending) or
 * `ci_resolved` (ok/fail) event for every check run attached to a PR branch
 * we're tracking. We also keep `fix_attempts.check_run_status` /
 * `check_run_conclusion` up to date so the legacy synth path in the
 * timeline endpoint stays consistent for pre-`fix_events` attempts.
 */
async function handleCheckRun(
  payload: {
    action?: string;
    check_run?: {
      id?: number;
      name?: string;
      status?: string;
      conclusion?: string | null;
      completed_at?: string | null;
      started_at?: string | null;
      html_url?: string | null;
      head_sha?: string | null;
      pull_requests?: Array<{ head?: { ref?: string } }>;
    };
    repository?: { full_name?: string };
    installation?: { id?: number };
  },
  deliveryId: string,
): Promise<Response> {
  const run = payload.check_run;
  if (!run)
    return new Response(JSON.stringify({ ok: true, ignored: 'no_check_run' }), { status: 202 });

  if (isAdvisoryCheckRun(run))
    return new Response(JSON.stringify({ ok: true, ignored: 'advisory_check_run' }), { status: 202 });

  const headRef = run.pull_requests?.[0]?.head?.ref;
  const headSha = run.head_sha;
  if (!headRef && !headSha) {
    return new Response(JSON.stringify({ ok: true, ignored: 'check_run_no_ref' }), { status: 202 });
  }

  const db = getDb();
  // A branch name or SHA is only meaningful inside the repository it came
  // from: match only attempts of projects bound to it (repo-projects.ts).
  const projectIds = await projectIdsForRepo(db, payload.repository?.full_name);
  if (projectIds.length === 0) {
    return new Response(
      JSON.stringify({ ok: true, ignored: 'no_project_for_repo', repo: payload.repository?.full_name ?? null }),
      { status: 202, headers: { 'Content-Type': 'application/json' } },
    );
  }
  // Prefer matching by branch name; fall back to commit SHA for CI runs
  // that only report a detached head. Newest first: a retried dispatch
  // reuses its branch name, and maybeSingle errors on two rows.
  // Lead rows only: a combined fix's children take its CI from the lead (ADR 0111).
  const q = db.from('fix_attempts').select('id, project_id, check_run_status, check_run_conclusion, ci_infra').in('project_id', projectIds).is('combined_into', null);
  const { data: attempt, error: attemptError } = await (headRef ? q.eq('branch', headRef) : q.eq('commit_sha', headSha))
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (attemptError) throw new RepoLookupError(`fix_attempts lookup failed: ${attemptError.message}`, attemptError);
  if (!attempt) {
    return new Response(
      JSON.stringify({ ok: true, ignored: 'check_not_a_mushi_fix', headRef, headSha }),
      { status: 202, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const eventStatus = (run.status ?? '').toLowerCase();
  const eventConclusion = (run.conclusion ?? '').toLowerCase();
  // The row the report page reads is the head's rollup, not this one event.
  // A failed or cancelled run of a workflow GitHub already replaced stays on
  // the check-run list; storing it said "CI failed" while mergeStateStatus
  // was CLEAN (report 9e2ec6f0). The timeline event below still records this
  // delivery. A green rollup clears a stale ci_infra flag.
  const full = repoFullName(payload.repository?.full_name);
  const ghRef = full ? parseGithubRepoUrl(`https://github.com/${full}`) : null;
  let token: string | null = null;
  if (ghRef && headSha) {
    try {
      token = await resolveCiGithubToken(db, attempt.project_id, payload.installation?.id ?? null);
    } catch (err) {
      log.warn('check_run rollup read failed (non-fatal)', {
        headSha,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  const { head, infra } = await applyHeadCheckRollup(db as unknown as HeadCheckDb, [attempt.id], 'one', {
    // Unchanged rollup: no write (check-run-head.ts).
    stored: attempt as { check_run_status: string | null; check_run_conclusion: string | null; ci_infra: unknown },
    eventStatus,
    eventConclusion,
    token,
    ref: ghRef,
    sha: headSha ?? null,
    onRollupError: (err) => log.warn('check_run rollup read failed (non-fatal)', {
      headSha,
      err: err instanceof Error ? err.message : String(err),
    }),
    // A cancelled / failed job may be the machine, not the code (Plan 022,
    // ADR 0033): read the job and its annotations (two calls at most) before
    // telling the timeline "CI failed". Skip that when the head's rollup is
    // already green — this delivery is an older run GitHub no longer scores.
    classifyInfra: (stored): Promise<FixCiInfra | null> => {
      const eventResolvedNow = eventConclusion.length > 0;
      const eventRed = eventConclusion === 'cancelled' || eventConclusion === 'failure';
      const storedRed = stored.conclusion === 'cancelled' || stored.conclusion === 'failure';
      if (!(eventResolvedNow && eventRed && (!stored.rolledUp || storedRed))) return Promise.resolve(null);
      return classifyCheckRunJob(db, {
        projectId: attempt.project_id,
        repo: payload.repository?.full_name ?? null,
        checkRunId: run.id ?? null,
        installationId: payload.installation?.id ?? null,
      });
    },
  });
  const eventResolved = eventConclusion.length > 0;
  const ciEvent = ciCheckEvent(eventConclusion, eventStatus);
  const infraStop = ciEvent.status === 'fail' && infra?.infra;

  await emitFixEvent(db, {
    fix_attempt_id: attempt.id,
    project_id: attempt.project_id,
    kind: ciEvent.kind,
    status: infraStop ? 'pending' : ciEvent.status,
    label: infraStop ? `Tests did not run — ${describeCiInfra(infra)}` : ciEvent.label,
    detail: run.name ?? null,
    at: run.completed_at ?? run.started_at ?? new Date().toISOString(),
    dedupe_key: `check_run:${run.id ?? deliveryId}:${eventResolved ? 'done' : 'start'}`,
    payload: { name: run.name, url: run.html_url },
  });

  return new Response(
    JSON.stringify({ ok: true, fix_attempt_id: attempt.id, ci: head.conclusion || head.status }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/**
 * Classify the job behind a cancelled / failed Actions check run (an
 * Actions check run's id is its job id): one job read and one annotation
 * read, stored in ci_jobs. Returns the verdict in `fix_attempts.ci_infra`
 * shape, or null when the job could not be read (not an Actions check, no
 * token, no Actions: read). Never throws: the webhook still records CI.
 */
async function classifyCheckRunJob(
  db: ReturnType<typeof getDb>,
  input: { projectId: string; repo: string | null; checkRunId: number | null; installationId: number | null },
): Promise<FixCiInfra | null> {
  const repo = repoFullName(input.repo);
  if (!repo || !input.checkRunId) return null;
  try {
    const token = await resolveCiGithubToken(db, input.projectId, input.installationId);
    if (!token) return null;
    const gh = ciGithub(token, 2);
    const job = await fetchJob(gh, repo, input.checkRunId);
    if (!job) return null;
    const annotations = needsAnnotations(job) ? await fetchJobAnnotations(gh, job.check_run_url) : null;
    const now = new Date();
    const row = ciJobRow({ projectId: input.projectId, repo, job, annotations, source: 'webhook', now });
    if (!row) return null;
    await upsertCiJobs(db, [row]);
    await noteRunnersFromJobs(db, [row], now);
    return fixCiInfraFromRows([row], now);
  } catch (err) {
    log.warn('check_run job classification failed (non-fatal)', {
      repo,
      checkRunId: input.checkRunId,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Handle `workflow_job.*` (queued, waiting, in_progress, completed): store
 * the job in ci_jobs for every project bound to the repository, through
 * the same mapper as the poll (Plan 022). A completed cancelled / failed job
 * gets one annotation read so a lost runner is told apart from a code
 * failure. Deliveries need the App (or a repo webhook) subscribed to
 * workflow_job; without them the 10-minute ci-jobs-collector covers it.
 */
async function handleWorkflowJob(
  payload: { action?: string; workflow_job?: GhJob; repository?: { full_name?: string }; installation?: { id?: number } },
): Promise<Response> {
  const job = payload.workflow_job;
  const repo = repoFullName(payload.repository?.full_name ?? null);
  if (!job || !repo) {
    return new Response(JSON.stringify({ ok: true, ignored: 'no_workflow_job' }), { status: 202 });
  }
  const db = getDb();
  const projectIds = await projectIdsForRepo(db, repo);
  if (projectIds.length === 0) {
    return new Response(JSON.stringify({ ok: true, ignored: 'no_project_for_repo', repo }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  let annotations: string[] | null = null;
  if (needsAnnotations(job)) {
    try {
      const token = await resolveCiGithubToken(db, projectIds[0], payload.installation?.id ?? null);
      if (token) annotations = await fetchJobAnnotations(ciGithub(token, 1), job.check_run_url);
    } catch (err) {
      log.warn('workflow_job annotation read failed (non-fatal)', { repo, err: err instanceof Error ? err.message : String(err) });
    }
  }
  const now = new Date();
  const rows = projectIds
    .map((projectId) => ciJobRow({ projectId, repo, job, annotations, source: 'webhook', now }))
    .filter((r): r is NonNullable<typeof r> => r != null);
  const stored = await upsertCiJobs(db, rows);
  if (stored.error) {
    log.warn('workflow_job upsert failed', { repo, err: stored.error });
    return new Response(JSON.stringify({ ok: false, error: { code: 'DB_ERROR', message: stored.error } }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  await noteRunnersFromJobs(db, rows, now);
  return new Response(
    JSON.stringify({ ok: true, stored: stored.written, ci: rows[0]?.ci_kind ?? null }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/**
 * Emit a `commit` fix_event for every push to a branch that matches a
 * known fix_attempt. Multi-commit pushes on the same agent branch (e.g.
 * "fix lint, then fix types") each get their own row so the timeline can
 * render the progression. Safe to call even when no fix_attempt matches.
 * Scoped to `projectId` (the project this push was routed to): a branch
 * name is not unique across tenants.
 */
async function emitCommitEventsForPush(
  db: ReturnType<typeof getDb>,
  projectId: string,
  payload: {
    ref?: string;
    commits?: Array<{
      id?: string;
      message?: string;
      timestamp?: string;
      added?: string[];
      modified?: string[];
      removed?: string[];
    }>;
    head_commit?: { id?: string; timestamp?: string };
  },
  deliveryId: string,
): Promise<void> {
  const branch = (payload.ref ?? '').replace(/^refs\/heads\//, '');
  if (!branch || !payload.commits?.length) return;

  const { data: attempt } = await db
    .from('fix_attempts')
    .select('id, project_id, commit_sha')
    .eq('project_id', projectId)
    .eq('branch', branch)
    .is('combined_into', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!attempt) return;

  for (const commit of payload.commits) {
    if (!commit.id) continue;
    const changedCount =
      (commit.added?.length ?? 0) + (commit.modified?.length ?? 0) + (commit.removed?.length ?? 0);
    await emitFixEvent(db, {
      fix_attempt_id: attempt.id,
      project_id: attempt.project_id,
      kind: 'commit',
      status: 'ok',
      label: `Commit ${commit.id.slice(0, 7)}`,
      detail: commit.message?.split('\n')[0]?.slice(0, 140) ?? `${changedCount} files`,
      at: commit.timestamp ?? new Date().toISOString(),
      dedupe_key: `commit:${commit.id}`,
      payload: { files: changedCount },
    });
  }

  // Keep the canonical commit_sha pointing at HEAD of the push so the
  // report-detail chip + diff modal link-out land on the latest commit.
  if (payload.head_commit?.id && payload.head_commit.id !== attempt.commit_sha) {
    await db
      .from('fix_attempts')
      .update({ commit_sha: payload.head_commit.id })
      .eq('id', attempt.id);
  }
  // deliveryId is kept in the dedupe_key for branches where the head_commit
  // isn't known (rare — GitHub always sets head_commit on push events).
  void deliveryId;
}

/**
 * Handle a `pull_request.closed` event with `merged: true`.
 *
 * Looks up the `fix_attempts` row whose `pr_url` matches the merged PR — if
 * it's one of ours, append a `fixes_succeeded` usage_event so the aggregator
 * pushes it to Stripe Meter Events on the next tick. Idempotent: a `pr_url`
 * unique constraint on the metadata field would be ideal, but for now we
 * `select first` and bail if a `fixes_succeeded` event already exists for
 * the same PR. This is best-effort billing — we never 500 on a billing
 * write so GitHub doesn't retry the webhook for non-billing reasons.
 */
async function handleFixPrMerged(payload: {
  pull_request?: { html_url?: string; number?: number; merged_at?: string | null; merged_by?: GithubActor | null };
  repository?: { full_name?: string };
}): Promise<Response> {
  const rawPrUrl = payload.pull_request?.html_url;
  if (!rawPrUrl)
    return new Response(JSON.stringify({ ok: true, ignored: 'no_pr_url' }), { status: 202 });
  const prUrl = canonicalPrUrl(rawPrUrl) ?? rawPrUrl;
  const prUrlForms = [...new Set([prUrl, rawPrUrl])];

  const db = getDb();
  const { data: attempt, error: attemptError } = await db
    .from('fix_attempts')
    .select(
      'id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, merged_at, summary, rationale, files_changed',
    )
    .in('pr_url', prUrlForms)
    // A combined fix's children carry its PR too; the lead owns it (ADR 0111).
    .is('combined_into', null)
    // Both spellings can match (a row from before canonical URLs and one
    // after): newest first, so maybeSingle never errors on two rows.
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (attemptError) throw new RepoLookupError(`fix_attempts lookup failed: ${attemptError.message}`, attemptError);

  if (!attempt) {
    return new Response(
      JSON.stringify({ ok: true, ignored: 'pr_not_a_mushi_fix', pr_url: prUrl }),
      { status: 202, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const { justMerged, unsaved } = await finalizeFixMerge(db, attempt, {
    prUrl,
    prNumber: payload.pull_request?.number,
    repository: payload.repository?.full_name,
    mergedAt: payload.pull_request?.merged_at ?? null,
    source: 'github_webhook',
    decider: deciderFromGithub(payload.pull_request?.merged_by, mushiAppSlug()),
  });

  if (justMerged) {
    try {
      await indexFixIntoCorpus(db, attempt, prUrl);
    } catch (err) {
      log.warn('fix_corpus indexing failed (non-fatal)', {
        fix_attempt_id: attempt.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (unsaved) throw new RepoLookupError(`the merge of a fix could not be saved: ${unsaved.message}`, unsaved);

  return new Response(
    JSON.stringify({
      ok: true,
      justMerged,
      fix_attempt_id: attempt.id,
      project_id: attempt.project_id,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/**
 * Loop-closure helper: turn a merged fix_attempt into a `fix_corpus` row
 * that the fix-worker can retrieve as "past similar fixes" context for
 * future PDCA cycles. This is the highest-quality teaching example we
 * can produce — a real bug, a real diff, validated by a human merge.
 *
 * Idempotency: caller already gates on `justMerged`; on top of that we
 * `select existing → bail` so a manual re-trigger (e.g. operator running
 * the webhook test endpoint) doesn't double-index. Embedding cost is
 * paid once per unique merge.
 *
 * The bug summary comes from `reports.summary` (set by the classify
 * worker) so the embedding reflects what the user *meant*, not what the
 * fix authors wrote — the goal is "find me a fix for this NEW bug that
 * looks like an OLD bug we already fixed", which is symmetric on the
 * report side.
 */
async function indexFixIntoCorpus(
  db: ReturnType<typeof getDb>,
  attempt: {
    id: string;
    project_id: string;
    report_id: string;
    summary: string | null;
    rationale: string | null;
    files_changed: string[] | null;
  },
  _prUrl: string,
): Promise<void> {
  // Bail if we already indexed this fix.
  const { data: existing } = await db
    .from('fix_corpus')
    .select('id')
    .eq('fix_attempt_id', attempt.id)
    .maybeSingle();
  if (existing) return;

  const { data: report } = await db
    .from('reports')
    .select('summary, description')
    .eq('id', attempt.report_id)
    .maybeSingle();

  const bugSummary =
    (report?.summary && String(report.summary).trim()) ||
    (report?.description && String(report.description).slice(0, 240).trim()) ||
    '(no report summary)';
  const fixSummary = (attempt.summary && String(attempt.summary).trim()) || '(no fix summary)';
  const rationale = (attempt.rationale && String(attempt.rationale).trim()) || null;

  // Truncate to fit text-embedding-3-small's 8191-token window. Practical
  // cap: ~7000 chars keeps us well under the limit even with multibyte
  // characters and lets the bug + fix + rationale all carry weight.
  const embeddingInput = [
    `Bug: ${bugSummary}`,
    `Fix: ${fixSummary}`,
    rationale ? `Rationale: ${rationale}` : null,
    Array.isArray(attempt.files_changed) && attempt.files_changed.length > 0
      ? `Files: ${attempt.files_changed.slice(0, 20).join(', ')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 7000);

  let embedding: number[] | null = null;
  try {
    embedding = await createEmbedding(embeddingInput, { projectId: attempt.project_id, functionName: 'webhooks-github-indexer' });
  } catch (err) {
    // Non-fatal — we still insert the row sans embedding so the audit
    // trail is intact; a backfill cron can re-embed later.
    log.warn('fix_corpus embedding failed (will insert without)', {
      fix_attempt_id: attempt.id,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  const { error } = await db.from('fix_corpus').insert({
    project_id: attempt.project_id,
    fix_attempt_id: attempt.id,
    report_id: attempt.report_id,
    bug_summary: bugSummary.slice(0, 1000),
    fix_summary: fixSummary.slice(0, 1000),
    rationale: rationale ? rationale.slice(0, 4000) : null,
    files_changed: Array.isArray(attempt.files_changed) ? attempt.files_changed : [],
    embedding_input: embeddingInput,
    embedding: embedding ?? null,
    embedding_model: 'text-embedding-3-small',
    merged_at: new Date().toISOString(),
  });

  if (error) {
    log.warn('fix_corpus insert failed', {
      fix_attempt_id: attempt.id,
      err: error.message,
    });
  }
}

/**
 * Resolve a GitHub token for a project. Preference order:
 *   1. `project_settings.github_installation_token_ref` (PAT in vault or raw)
 *   2. `organization_integration_settings.github_installation_token_ref` (org default)
 *   3. `GITHUB_TOKEN` env fallback (self-host / founder dogfood)
 * Returns null if nothing resolves. Callers that prefer App installs should
 * call `mintInstallationToken` first and fall through to this helper.
 */
async function resolveProjectGithubToken(
  db: ReturnType<typeof getDb>,
  projectId: string,
): Promise<string | null> {
  const resolveRef = async (ref: string): Promise<string | null> => {
    if (ref.startsWith('vault://')) {
      const id = ref.slice('vault://'.length);
      const { data: secret, error: vaultErr } = await db.rpc('vault_get_secret', { secret_id: id });
      return !vaultErr && typeof secret === 'string' && secret.length > 0 ? secret : null;
    }
    return ref.length > 0 ? ref : null;
  };

  // Step 1: project-level.
  const { data, error } = await db
    .from('project_settings')
    .select('github_installation_token_ref')
    .eq('project_id', projectId)
    .maybeSingle();

  if (!error && data?.github_installation_token_ref) {
    const resolved = await resolveRef(String(data.github_installation_token_ref));
    if (resolved) return resolved;
  }

  // Step 2: org-level default.
  const { data: projectRow } = await projectOrgRow(db, projectId);
  const orgId = (projectRow as { organization_id: string | null } | null)?.organization_id ?? null;
  if (orgId) {
    const { data: orgRow } = await db
      .from('organization_integration_settings')
      .select('github_installation_token_ref')
      .eq('organization_id', orgId)
      .maybeSingle();
    if (orgRow?.github_installation_token_ref) {
      const resolved = await resolveRef(String(orgRow.github_installation_token_ref));
      if (resolved) return resolved;
    }
  }

  // Step 3: the platform token, for the operator's own apps only.
  return platformGithubTokenFor(db, projectId);
}

/**
 * The project's codebase scope (Settings: scope paths, excludes). Unlike
 * getProjectCodebaseScope this throws on a read error: a sweep or push that
 * silently lost its scope would index (and count as eligible) the whole repo.
 */
async function loadIndexScopeStrict(
  db: ReturnType<typeof getDb>,
  projectId: string,
): Promise<CodebaseScopeSettings> {
  const { data, error } = await db
    .from('project_settings')
    .select('codebase_index_scope_paths, codebase_index_exclude_globs')
    .eq('project_id', projectId)
    .maybeSingle();
  if (error) throw new Error(`codebase scope read failed: ${error.message}`);
  return {
    scope_paths: (data?.codebase_index_scope_paths as string[] | null) ?? null,
    exclude_globs: (data?.codebase_index_exclude_globs as string[] | null) ?? null,
  };
}

/**
 * Sweep mode: invoked hourly by pg_cron (see migration
 * 20260418003200_repo_indexer_cron.sql). Re-indexes every project_repos row
 * whose last sweep (`index_swept_at`) is older than `staleAfterHours`
 * (default 24h), never swept, or whose coverage is still `filling` (a
 * capped run that later runs will extend). Oldest attempt first, so a big
 * repo that is filling cannot hold a batch slot every hour. A `stalled` repo
 * (its last sweep added no file) waits for the normal staleness cutoff.
 *
 * Authenticated via Authorization: Bearer <service_role_key>; we never accept
 * external sweep requests.
 *
 * Token resolution prefers a GitHub App install (`github_app_installation_id`
 * on the row) but falls back to the project's PAT stored in
 * `project_settings.github_installation_token_ref` so repos can be indexed
 * without going through the App flow.
 */
async function handleSweep(
  req: Request,
  parsedBody: { project_id?: string; frame_paths?: unknown } | null,
): Promise<Response> {
  // Accept either the auto-injected SUPABASE_SERVICE_ROLE_KEY (edge-to-edge
  // calls) or MUSHI_INTERNAL_CALLER_SECRET (pg_cron → pg_net callers, which
  // cannot read the reserved Supabase env var). See packages/server/README.md
  // §"Internal-caller authentication" for the rationale.
  const unauthorized = requireServiceRoleAuth(req);
  if (unauthorized) return unauthorized;

  const db = getDb();
  const staleAfterHours = envInt('MUSHI_REPO_INDEX_STALE_HOURS', 24, { min: 1 });
  const cutoff = new Date(Date.now() - staleAfterHours * 3_600_000).toISOString();
  const limit = envInt('MUSHI_REPO_INDEX_SWEEP_BATCH', 5, { min: 1, max: 100 });

  // Optional body filter: `{ mode:'sweep', project_id? }` scopes the sweep to a
  // single project (used by the new `/v1/admin/projects/:id/codebase/enable`
  // endpoint to index-now without blocking the whole hourly batch).
  let scopedProjectId: string | null = null;
  if (parsedBody?.project_id && /^[0-9a-f-]{36}$/i.test(parsedBody.project_id)) {
    scopedProjectId = parsedBody.project_id;
  }

  let query = db
    .from('project_repos')
    .select('id, project_id, repo_url, default_branch, github_app_installation_id, last_indexed_at, index_file_cap, path_globs')
    .eq('indexing_enabled', true);

  // `{ mode:'sweep', project_id, frame_paths }` (from the Sentry import
  // route) embeds only the files those stack frames name — a few files, not
  // a full sweep — and leaves the repo's sweep bookkeeping alone.
  const targetFramePaths = scopedProjectId ? parseTargetFramePaths(parsedBody?.frame_paths) : [];

  if (scopedProjectId) {
    query = query.eq('project_id', scopedProjectId);
  } else {
    query = query
      .or(
        `index_swept_at.is.null,index_swept_at.lt.${cutoff},` +
          'index_coverage_state.is.null,index_coverage_state.eq.filling',
      )
      .order('last_index_attempt_at', { ascending: true, nullsFirst: true })
      .limit(limit);
  }

  const { data: repos, error } = await query;

  if (error) {
    log.error('sweep: project_repos query failed', { error: error.message });
    return new Response(JSON.stringify({ ok: false, error: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // The per-repo sweep is CPU+IO bound (tree walk + per-file contents +
  // OpenAI embeddings) and with batch > 1 easily exceeds the 150s Edge
  // Function idle timeout — which is why the hourly cron was logging
  // `504 IDLE_TIMEOUT` instead of completing. The hourly cron fires-and-
  // forgets (it never reads the response body), so for the unscoped
  // (no `project_id`) path we detach via `EdgeRuntime.waitUntil` and
  // return 202 immediately. The runtime keeps the worker alive until the
  // background promise resolves, independent of the request's idle timer.
  //
  // Scoped-per-project calls (admin UI "Index now" button) still run
  // inline because the UI waits for the response to refresh the repo's
  // last_indexed_at chip, and single-repo sweeps almost always fit inside
  // 150s.
  const runSweep = async (): Promise<Array<{ repo: string; ok: boolean; error?: string }>> => {
    const summary: Array<{ repo: string; ok: boolean; error?: string }> = [];
    for (const repo of repos ?? []) {
      const [owner, name] = String(repo.repo_url).split('/').slice(-2);
      if (!owner || !name) {
        summary.push({ repo: repo.repo_url, ok: false, error: 'bad_repo_url' });
        continue;
      }

      // The repo's GitHub App install first, then the project's or org's token.
      // Every row's installation id is bound by a verified path: the
      // "Connect GitHub" grant (api/routes/github-connect.ts), or an
      // unverified binding only where a single-tenant self-host opted in
      // (github-install-trust.ts gates those writes). The indexer alone
      // used to skip the id, so an app connected through the App read
      // "no_token" while its fixes, CI and secrets used the same install
      // (owner, 2026-11-17, kensaur.us).
      let token: string | null = null;
      const installationId = Number(repo.github_app_installation_id ?? 0);
      try {
        token = installationId > 0
          ? await mintInstallationToken(installationId)
          : await resolveProjectGithubToken(db, repo.project_id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn('sweep: App install token mint failed; falling back to PAT', {
          repo: repo.repo_url,
          error: msg,
        });
        token = await resolveProjectGithubToken(db, repo.project_id);
      }

      if (!token) {
        summary.push({ repo: repo.repo_url, ok: false, error: 'no_token' });
        await db
          .from('project_repos')
          .update({
            last_index_attempt_at: new Date().toISOString(),
            last_index_error:
              'no_token: neither github_app_installation_id nor project_settings.github_installation_token_ref resolved',
          })
          .eq('id', repo.id);
        continue;
      }

      try {
        const fileCap = targetFramePaths.length > 0
          ? null
          : await projectIndexFileCap(db, repo.project_id, (repo as { index_file_cap?: number | null }).index_file_cap ?? null);
        // The project scope and the repo's path filter decide which files are
        // fetched and which count as eligible (coverage reads the same set).
        const pathFilter = indexPathFilter({
          scope: await loadIndexScopeStrict(db, repo.project_id),
          pathGlobs: (repo as { path_globs?: string[] | null }).path_globs ?? null,
        });
        const stats = await sweepIndexRepo(
          db,
          repo.project_id,
          token,
          owner,
          name,
          repo.default_branch ?? 'main',
          { targetFramePaths, fileCap, pathFilter, pathGlobs: (repo as { path_globs?: string[] | null }).path_globs ?? null },
        );
        if (targetFramePaths.length > 0) {
          log.info('sweep: frame-path index', { repo: repo.repo_url, ...stats });
          summary.push({ repo: repo.repo_url, ok: stats.inserted > 0 || stats.failed === 0, ...stats });
          continue;
        }
        // Coverage (gap 16a/16b): last_indexed_at moves only when every
        // eligible file is indexed; a partial sweep records its coverage and
        // index_swept_at. A run that embedded nothing and lost chunks is a
        // failed run, but a filling repo still records its coverage, so one
        // whose only unindexed files always fail embedding reads as stalled
        // and leaves the hourly batch (see sweepOutcome).
        if (!stats.coverage) throw new Error('sweep finished without a coverage measurement');
        const outcome = sweepOutcome({
          inserted: stats.inserted,
          failed: stats.failed,
          lastError: stats.lastError,
          fetchErrors: stats.fetchErrors,
          lastFetchError: stats.lastFetchError,
          coverage: stats.coverage,
          nowIso: new Date().toISOString(),
        });
        if (!outcome.ok) {
          const msg = outcome.error ?? stats.lastError ?? 'all chunk embeddings failed';
          const kind = classifyIndexerError(stats.lastError ?? msg);
          // Auth / permission / transient errors are operator-config or
          // upstream issues — surface via `last_index_error` (admin UI
          // shows it) and a structured `log.warn` so we don't generate a
          // recurring Sentry Issue (regression history: MUSHI-MUSHI-SERVER-B).
          const ctx = { repo: repo.repo_url, error: msg, failed: stats.failed, skipped: stats.skipped, kind, coverage: stats.coverage.state };
          if (kind === 'unknown') log.error('sweep: repo index failed', ctx);
          else log.warn('sweep: repo index skipped', ctx);
        }
        // project_repos.commit_sha / indexed_branch feed impact-resolve and
        // the radar's index checks, so only a run that indexed moves them.
        // A failed write is reported, not hidden.
        const { error: bookkeepingErr } = await db
          .from('project_repos')
          .update({
            ...(outcome.ok
              ? { indexed_branch: stats.branch, ...(stats.headSha ? { commit_sha: stats.headSha } : {}) }
              : {}),
            ...outcome.update,
            // Persist the branch GitHub actually serves so the next sweep,
            // the fix-worker base and the console all agree. The tree fetch
            // on that branch succeeded even when embeddings failed.
            ...(stats.correctedBranch ? { default_branch: stats.correctedBranch } : {}),
          })
          .eq('id', repo.id);
        if (bookkeepingErr) {
          log.error('sweep: project_repos update failed', { repo: repo.repo_url, error: bookkeepingErr.message });
          summary.push({ repo: repo.repo_url, ok: false, error: `project_repos update failed: ${bookkeepingErr.message}` });
          continue;
        }
        if (outcome.ok) summary.push({ repo: repo.repo_url, ok: true, ...stats });
        else summary.push({ repo: repo.repo_url, ok: false, error: outcome.error ?? 'sweep failed' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const kind = classifyIndexerError(err);
        // See classifyIndexerError docblock for routing rationale (Sentry
        // MUSHI-MUSHI-SERVER-B regression history).
        if (kind === 'unknown') {
          log.error('sweep: repo index failed', { repo: repo.repo_url, error: msg, kind });
        } else {
          log.warn('sweep: repo index skipped', { repo: repo.repo_url, error: msg, kind });
        }
        await db
          .from('project_repos')
          .update({
            last_index_attempt_at: new Date().toISOString(),
            last_index_error: msg.slice(0, 500),
          })
          .eq('id', repo.id);
        summary.push({ repo: repo.repo_url, ok: false, error: msg });
      }
    }
    return summary;
  };

  const ranOutOfBand = !scopedProjectId;
  const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } })
    .EdgeRuntime;
  if (ranOutOfBand && edgeRuntime && typeof edgeRuntime.waitUntil === 'function') {
    edgeRuntime.waitUntil(
      runSweep().catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        log.error('sweep: background task crashed', { error: msg });
      }),
    );
    return new Response(
      JSON.stringify({ ok: true, queued: repos?.length ?? 0, mode: 'background' }),
      { status: 202, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const summary = await runSweep();
  return new Response(JSON.stringify({ ok: true, swept: summary.length, results: summary }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Index every indexable file at HEAD for `ref`. Used by sweep mode for repos
 * that have never been indexed (or are stale). Push events stick with the
 * narrower diff-walk path because it's much cheaper.
 *
 * Accepts an already-resolved bearer token so the caller can choose between
 * a GitHub App installation token and a user PAT. Both authenticate the same
 * read-only `tree` + `contents` endpoints used below.
 */
interface IndexChunk extends PlannedChunk {
  chunk: ReturnType<typeof chunk>[number];
  text: string;
}

/** Chunk one file, hashing each chunk and extracting the whole file's imports up front. */
async function chunksForFile(path: string, rawSource: string): Promise<IndexChunk[]> {
  // A NUL in a source file failed every chunk row of it (MUSHI-MUSHI-SERVER-2B).
  const source = pgSafeText(rawSource);
  const imports = extractImportSpecifiers(source);
  const out: IndexChunk[] = [];
  for (const ch of chunk(path, source)) {
    out.push({
      path,
      symbolName: ch.symbolName,
      hash: await sha256Hex(ch.body),
      imports,
      chunk: ch,
      text: `${path}::${ch.symbolName ?? 'whole'}\n${ch.body}`,
    });
  }
  return out;
}

/**
 * Stored chunks for `paths` that already have an embedding. A failed read
 * throws: guessing "nothing stored" would re-embed everything, guessing
 * "all stored" would skip changed code.
 */
async function loadStoredChunks(
  db: ReturnType<typeof getDb>,
  projectId: string,
  paths: string[],
): Promise<Map<string, StoredChunk>> {
  const stored = new Map<string, StoredChunk>();
  for (let i = 0; i < paths.length; i += 50) {
    const { data, error } = await db
      .from('project_codebase_files')
      .select('file_path, symbol_name, content_hash, imports, tombstoned_at')
      .eq('project_id', projectId)
      .in('file_path', paths.slice(i, i + 50))
      .not('embedding_768', 'is', null);
    if (error) throw new Error(`stored chunk lookup failed: ${error.message}`);
    for (const r of (data ?? []) as Array<StoredChunk & { file_path: string; symbol_name: string | null }>) {
      stored.set(chunkKey(r.file_path, r.symbol_name), r);
    }
  }
  return stored;
}

/** Row columns for a chunk, without the embedding. */
function chunkRow(projectId: string, c: IndexChunk): CodebaseChunkWrite {
  return {
    project_id: projectId,
    file_path: c.path,
    symbol_name: c.chunk.symbolName,
    signature: c.chunk.signature,
    line_start: c.chunk.lineStart,
    line_end: c.chunk.lineEnd,
    language: c.chunk.language,
    content_hash: c.hash,
    content_preview: pgSafeSlice(c.chunk.body, 600),
    imports: c.imports,
    last_modified: new Date().toISOString(),
    tombstoned_at: null,
  };
}

/**
 * Re-write the metadata of chunks whose text did not change (un-tombstone,
 * new imports, moved lines). The embedding is omitted, so the stored vector
 * stays and the IVFFlat index is not rewritten.
 */
async function refreshChunks(
  db: ReturnType<typeof getDb>,
  projectId: string,
  chunks: IndexChunk[],
): Promise<{ refreshed: number; failed: number; lastError?: string; paths: Set<string> }> {
  let refreshed = 0;
  let failed = 0;
  let lastError: string | undefined;
  const paths = new Set<string>();
  for (let i = 0; i < chunks.length; i += CODEBASE_CHUNK_UPSERT_BATCH) {
    const batch = chunks.slice(i, i + CODEBASE_CHUNK_UPSERT_BATCH);
    const { error } = await upsertCodebaseChunks(db, batch.map((c) => chunkRow(projectId, c)));
    if (error) {
      failed += batch.length;
      lastError = `chunk refresh failed: ${error.message}`;
      log.error('chunk refresh failed', { projectId, batchSize: batch.length, error: error.message });
    } else {
      refreshed += batch.length;
      for (const c of batch) paths.add(c.path);
    }
  }
  return { refreshed, failed, lastError, paths };
}

/**
 * Tombstone every live chunk of `paths`. Throws on a write error: the sweep
 * records it in last_index_error rather than measuring coverage over files
 * it meant to drop.
 */
async function tombstonePaths(
  db: ReturnType<typeof getDb>,
  projectId: string,
  paths: string[],
): Promise<number> {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await db
      .from('project_codebase_files')
      .update({ tombstoned_at: new Date().toISOString() })
      .eq('project_id', projectId)
      .in('file_path', paths.slice(i, i + 100))
      .is('tombstoned_at', null);
    if (error) throw new Error(`tombstoning files outside the path filter failed: ${error.message}`);
  }
  return paths.length;
}

/**
 * project_repos rows of the project with indexing on. Throws on a read error:
 * guessing one repo could tombstone another repo's files.
 */
async function countIndexingRepos(db: ReturnType<typeof getDb>, projectId: string): Promise<number> {
  const { count, error } = await db
    .from('project_repos')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('indexing_enabled', true);
  if (error) throw new Error(`indexing repo count failed: ${error.message}`);
  if (count == null) throw new Error('indexing repo count failed: no count returned');
  return count;
}

/** Ceiling for a targeted (frame-path) run: an import names ≤10 issues. */
const TARGETED_FILE_CAP = 25;
/** Statuses whose fix site no longer needs to be in the index first. */
const DONE_REPORT_STATUSES = ['fixed', 'resolved', 'verified', 'dismissed'];

function parseTargetFramePaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const v of raw.slice(0, TARGETED_FILE_CAP)) {
    const p = typeof v === 'string' ? normalizeFramePath(v) : null;
    if (p) out.add(p);
  }
  return [...out];
}

/**
 * Stack-frame paths of this project's open Sentry-linked reports (newest 50).
 * Reads `custom_metadata.sentryFrames`, falling back to the stored stack text
 * for reports ingested before that field existed. Best-effort: a failed read
 * just means no frame priority this sweep.
 */
async function loadOpenSentryFramePaths(db: ReturnType<typeof getDb>, projectId: string): Promise<string[]> {
  const { data, error } = await db
    .from('reports')
    .select('custom_metadata, console_logs')
    .eq('project_id', projectId)
    .eq('custom_metadata->>source', 'sentry_webhook')
    .not('status', 'in', `(${DONE_REPORT_STATUSES.join(',')})`)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) {
    log.warn('sweep: sentry frame lookup failed', { projectId, error: error.message });
    return [];
  }
  const out = new Set<string>();
  for (const row of data ?? []) {
    for (const p of reportFramePaths(row)) out.add(p);
  }
  return [...out].slice(0, 100);
}

/**
 * Paths already in the index (live rows), paged past PostgREST's 1000-row
 * cap. Rows are chunks, so the page loop runs over chunks; the 20k ceiling
 * matches MAX_INDEX_FILE_CAP's measurement limit. Null on a read error.
 */
async function loadIndexedPaths(db: ReturnType<typeof getDb>, projectId: string): Promise<Set<string> | null> {
  const out = new Set<string>();
  const page = 1000;
  for (let from = 0; from < 200_000; from += page) {
    const { data, error } = await db
      .from('project_codebase_files')
      .select('file_path')
      .eq('project_id', projectId)
      .is('tombstoned_at', null)
      .order('id', { ascending: true })
      .range(from, from + page - 1);
    if (error) {
      log.warn('sweep: indexed-path lookup failed', { projectId, error: error.message });
      return null;
    }
    for (const r of data ?? []) out.add(r.file_path as string);
    if (!data || data.length < page || out.size >= 20_000) break;
  }
  return out;
}

/**
 * The project's index coverage ceiling (gap #16b): by plan tier, or the
 * MUSHI_REPO_INDEX_SWEEP_FILE_CAP pin. A plan read error keeps the cap the
 * last sweep used (or the default) and says so, rather than guessing free.
 */
async function projectIndexFileCap(
  db: ReturnType<typeof getDb>,
  projectId: string,
  lastCap: number | null,
): Promise<IndexFileCap> {
  const envValue = Deno.env.get(INDEX_FILE_CAP_ENV);
  try {
    return indexFileCapForPlan(await resolveProjectPlan(db, projectId), envValue);
  } catch (err) {
    const fallback = indexFileCapForPlan(null, envValue);
    log.warn('sweep: plan lookup failed; using the last known index cap', {
      projectId,
      error: err instanceof Error ? err.message : String(err),
      lastCap,
    });
    return lastCap && fallback.source !== 'env' ? { cap: lastCap, source: 'default', planId: null } : fallback;
  }
}

async function sweepIndexRepo(
  db: ReturnType<typeof getDb>,
  projectId: string,
  token: string,
  owner: string,
  repo: string,
  branch: string,
  opts: {
    targetFramePaths?: string[];
    fileCap?: IndexFileCap | null;
    pathFilter?: (path: string) => boolean;
    pathGlobs?: string[] | null;
  } = {},
): Promise<{
  /** Chunks embedded (new or changed text). */
  inserted: number;
  /** Chunks whose text was unchanged but whose row was refreshed, no embedding paid. */
  refreshed: number;
  /** Chunks left alone: same text, same imports, already embedded. */
  unchanged: number;
  skipped: number;
  failed: number;
  lastError?: string;
  /** Selected files whose contents fetch failed (transient; retried). */
  fetchErrors: number;
  lastFetchError?: string;
  /** Branch the sweep actually read. */
  branch: string;
  /** Head commit of that branch, when GitHub returned it. */
  headSha: string | null;
  /** Indexed files tombstoned because the scope or path filter now excludes them. */
  tombstonedOutOfFilter: number;
  /** Coverage after this sweep (null for a targeted frame-path run, which measures nothing). */
  coverage: IndexCoverage | null;
  /** Set when the configured branch 404'd and GitHub's default branch was used instead. */
  correctedBranch?: string;
}> {
  // A stale default_branch ('main' on a 'master' repo) used to throw
  // "tree fetch 404" on every sweep; the helper retries once with GitHub's
  // real default and reports it so the success update can persist it.
  const resolved = await fetchRepoTreeWithBranchFallback({ token, owner, repo, branch });
  if (resolved.correctedFrom) {
    log.warn('sweep: configured branch not found, indexed GitHub default branch instead', {
      repo: `${owner}/${repo}`,
      configured: resolved.correctedFrom,
      githubDefault: resolved.branch,
    });
  }
  branch = resolved.branch;
  const tree = resolved.tree;
  // Empty blobs and blobs over the fetch limit can never be stored; leaving
  // them out of the eligible set keeps coverage able to reach complete.
  const indexable = indexPathFilter({ scope: null, pathGlobs: null });
  const eligible = opts.pathFilter ?? indexable;
  const blobs = (tree.tree ?? []).filter((t) => t.type === 'blob' && isStorableBlob(t));
  const files = blobs.filter((t) => eligible(t.path));
  // A scope or path filter that matches nothing must not read as a complete
  // (0 of 0) index: fail the run so last_index_error says what to fix.
  const filteredAway = emptyEligibleError({
    indexableFiles: blobs.filter((t) => indexable(t.path)).length,
    eligibleFiles: files.length,
    pathGlobs: opts.pathGlobs ?? null,
  });
  if (filteredAway && !(opts.targetFramePaths?.length)) throw new Error(filteredAway);
  let inserted = 0;
  let skipped = 0;
  let failed = 0;
  let lastError: string | undefined;
  // The plan's coverage ceiling (files the index may hold) and this run's
  // fetch budget are separate: a large ceiling fills over several hourly
  // runs instead of one run that outlives the edge function.
  const cap = opts.fileCap?.cap ?? indexFileCapForPlan(null, Deno.env.get(INDEX_FILE_CAP_ENV)).cap;
  const runBudget = envInt('MUSHI_REPO_INDEX_SWEEP_RUN_FILES', DEFAULT_SWEEP_RUN_FILES, { min: 1, max: 2000 });
  // Batched embedding sweep (MUSHI-MUSHI-INDEXER-429 fix):
  //
  // Why batching: the previous loop fired one embedding API call per chunk
  // (1077 chunks for the glot.it repo). That overshot OpenAI's TPM budget
  // because each request carries fixed per-call overhead (model name,
  // dimensions, headers) that gets counted toward token usage even when
  // the actual chunk is small. The result was a wave of:
  //   "Request too large for text-embedding-3-small … Limit 50000000,
  //    Requested 114"
  // — OpenAI's confusingly-worded "the next 114 tokens would push you
  // over your 50M-tokens-per-minute cap" error.
  //
  // OpenAI's embeddings endpoint accepts up to 2048 inputs per call and
  // returns embeddings in input order. Batching at 96 inputs cuts the
  // request count to ~11 for a 1077-chunk repo and keeps the token count
  // accurately scoped to the actual chunk text.
  //
  // Throttling between batches stays for two reasons: (1) safety margin
  // against shared-org TPM consumption from other workers, (2) an
  // additional layer of resilience on top of `createEmbeddingBatch`'s
  // built-in exponential backoff. The default 250ms gives ~4 batches/s
  // (~384 inputs/s) which is well inside the published limits.
  const batchSize = envInt('MUSHI_REPO_INDEX_BATCH_SIZE', 96, { min: 1, max: 2048 });
  const throttleMs = envInt('MUSHI_REPO_INDEX_SWEEP_THROTTLE_MS', 250, { min: 0 });

  // Phase 1: walk the file tree and collect every chunk. We materialise the
  // whole list before embedding so we can size batches deterministically.
  // Each pending chunk holds its FULL body (up to MAX_CHUNK_LINES = 200
  // lines), twice: `chunk.body` and the `text` sent to the embedder. Only the
  // stored row is cut to a 600-char preview. Chunks are slices of the file,
  // so memory is bounded by the bytes fetched this run: at most `runBudget`
  // files (default 300) × MAX_INDEXED_FILE_BYTES (500 KB) × 2. Typical source
  // files are a few KB, so a run holds a few MB; a repo of large generated
  // files is the case that approaches the Edge Function memory limit.
  // Which files: see _shared/sweep-file-priority.ts. Stack-frame files of
  // open Sentry-linked reports first, then application source, unindexed
  // before indexed. A targeted run embeds only the given frame files.
  const treePaths = files.map((f) => f.path);
  const targeted = (opts.targetFramePaths?.length ?? 0) > 0;
  let selected: string[];
  let indexedBefore = new Set<string>();
  let tombstonedOutOfFilter = 0;
  if (targeted) {
    selected = matchFramePathsToTree(opts.targetFramePaths ?? [], treePaths).slice(0, TARGETED_FILE_CAP);
  } else {
    const [framePaths, indexedPaths] = await Promise.all([
      loadOpenSentryFramePaths(db, projectId),
      loadIndexedPaths(db, projectId),
    ]);
    // Without the current index we can neither respect the plan ceiling nor
    // measure coverage: fail this run (recorded in last_index_error) instead
    // of reporting a made-up number.
    if (!indexedPaths) throw new Error('indexed-path lookup failed; coverage unknown, sweep skipped');
    indexedBefore = indexedPaths;
    // A narrowed scope or path filter shrinks the index too: indexed files it
    // now excludes are tombstoned before any GitHub fetch, so a failed write
    // stops the run without spending the rate limit. (Re-admitting a file
    // later refreshes its stored chunks; nothing is embedded again.) The
    // index is per project, so a project indexing several repos is left
    // alone; the repo count is read strictly for that reason.
    tombstonedOutOfFilter = await tombstonePaths(
      db,
      projectId,
      pathsOutsideFilter({
        indexedPaths,
        indexableTreePaths: (tree.tree ?? []).filter((t) => t.type === 'blob' && indexable(t.path)).map((t) => t.path),
        eligible,
        indexingRepos: await countIndexingRepos(db, projectId),
      }),
    );
    selected = selectSweepFiles({
      treePaths,
      framePaths: matchFramePathsToTree(framePaths, treePaths),
      indexedPaths,
      planCap: cap,
      runBudget,
    });
  }
  /** Paths with at least one chunk written (embedded or refreshed) this run. */
  const writtenPaths = new Set<string>();

  const pending: IndexChunk[] = [];
  /** Selected files that turned out gone, empty or too large: never indexable. */
  const unstorablePaths = new Set<string>();
  let fetchErrors = 0;
  let lastFetchError: string | undefined;
  for (const path of selected) {
    const got = await fetchFileForIndex(token, owner, repo, path, branch);
    if (!('text' in got)) {
      skipped++;
      if (got.skip === 'unstorable') {
        unstorablePaths.add(path);
      } else {
        fetchErrors++;
        lastFetchError = got.detail;
      }
      continue;
    }
    pending.push(...(await chunksForFile(path, got.text)));
  }

  // Hash before embedding: only new or changed text is embedded (Plan 020
  // §10.2 blocker 5 — every sweep used to pay for every chunk again).
  const stored = await loadStoredChunks(db, projectId, [...new Set(pending.map((p) => p.path))]);
  const plan = planChunkWrites(pending, stored);
  const refresh = await refreshChunks(db, projectId, plan.refresh);
  failed += refresh.failed;
  if (refresh.lastError) lastError = refresh.lastError;
  for (const p of refresh.paths) writtenPaths.add(p);

  // Phase 2: batched embedding + per-chunk upsert of the chunks that need
  // one. If a whole batch fails (e.g. retries exhausted) we count every
  // input in that batch as failed and continue with the next batch.
  for (let i = 0; i < plan.embed.length; i += batchSize) {
    const batch = plan.embed.slice(i, i + batchSize);
    let embeddings: number[][];
    try {
      embeddings = await createEmbeddingBatch(
        batch.map((b) => b.text),
        { projectId, functionName: 'webhooks-github-indexer' },
      );
    } catch (err) {
      failed += batch.length;
      lastError = err instanceof Error ? err.message : String(err);
      log.warn('sweep: batch embed failed (non-fatal)', {
        repo: `${owner}/${repo}`,
        batchSize: batch.length,
        firstPath: batch[0]?.path,
        error: lastError.slice(0, 240),
      });
      continue;
    }
    for (let j = 0; j < batch.length; j++) {
      const { error } = await upsertCodebaseChunks(db, [{
        ...chunkRow(projectId, batch[j]),
        embedding: embeddings[j],
        embedding_model: 'text-embedding-3-small',
      }]);
      if (error) {
        skipped++;
        continue;
      }
      inserted++;
      writtenPaths.add(batch[j].path);
    }
    if (throttleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, throttleMs));
    }
  }
  // Honesty over unconditional success: a capped or truncated sweep used to
  // report clean success, leaving big monorepos silently half-indexed. The
  // index after this run is what it held before plus what this run wrote
  // (a sweep never tombstones); only eligible tree files count.
  // A sweep that adds no file to a filling repo reads as stalled, so a
  // permanently failing file cannot keep the repo in the hourly batch.
  let indexedEligibleBefore = 0;
  for (const p of treePaths) if (indexedBefore.has(p)) indexedEligibleBefore++;
  const coverage = targeted
    ? null
    : measureIndexCoverage({
      eligiblePaths: treePaths,
      indexedPaths: new Set([...indexedBefore, ...writtenPaths]),
      unstorablePaths,
      cap,
      truncated: tree.truncated === true,
      indexedBefore: indexedEligibleBefore,
    });
  const headSha = targeted ? null : await lookupBranchHeadSha(token, owner, repo, branch).catch(() => null);
  return {
    inserted,
    refreshed: refresh.refreshed,
    unchanged: plan.unchanged,
    skipped,
    failed,
    lastError,
    fetchErrors,
    lastFetchError,
    tombstonedOutOfFilter,
    coverage,
    branch,
    headSha,
    ...(resolved.correctedFrom ? { correctedBranch: resolved.branch } : {}),
  };
}

/** Fields of a GitHub `push` payload the indexer reads. */
interface PushPayload {
  repository?: { full_name?: string; owner?: { login?: string }; name?: string; default_branch?: string };
  installation?: { id?: number };
  ref?: string;
  deleted?: boolean;
  after?: string;
  commits?: Array<{ id?: string; message?: string; timestamp?: string; added?: string[]; modified?: string[]; removed?: string[] }>;
  head_commit?: { id?: string; timestamp?: string };
}

/**
 * Index one push for one project: commit fix_events, then (default branch
 * only) tombstone removed paths and embed added/modified ones, update the
 * repo's indexed HEAD and enqueue an analyze job. Shared by the GitHub App
 * delivery (installation token) and the internal `mode: 'push'` call the
 * api forwards for PAT-connected repos (project token).
 *
 * The plan ceiling binds here too (gap 16b): files already in the index are
 * refreshed, a file new to the index is embedded only while the index holds
 * fewer than the plan's files, and the coverage columns follow the push.
 */
async function indexPushForProject(
  db: ReturnType<typeof getDb>,
  args: {
    row: InternalPushRepoRow;
    token: string;
    owner: string;
    repo: string;
    payload: PushPayload;
    deliveryId: string;
  },
): Promise<{ status: 200 | 202 | 500; body: Record<string, unknown> }> {
  const { row, token, owner, repo, payload, deliveryId } = args;
  const projectId = row.project_id;
  const repoFullName = `${owner}/${repo}`;
  const ref = payload.after ?? '';
  const isEligible = indexPathFilter({
    scope: await loadIndexScopeStrict(db, projectId),
    pathGlobs: row.path_globs,
  });

  // Emit `commit` fix_events if this push is on a branch we're tracking
  // (i.e. fix_attempts.branch == ref). Runs before the embedding pipeline so
  // the timeline updates fast even if indexing is slow.
  try {
    await emitCommitEventsForPush(
      db,
      projectId,
      payload as Parameters<typeof emitCommitEventsForPush>[2],
      deliveryId,
    );
  } catch (err) {
    log.warn('emitCommitEventsForPush failed (non-fatal)', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // One index per project, built from the default branch. A push to any
  // other branch used to overwrite default-branch code in the index.
  const branchDecision = pushBranchDecision(payload, row.default_branch);
  if (!branchDecision.index) {
    log.info('push not indexed', { projectId, repoFullName, branch: branchDecision.branch, reason: branchDecision.reason });
    return { status: 202, body: { ok: true, ignored: branchDecision.reason, branch: branchDecision.branch } };
  }

  // Final state per path across the push's commits: GitHub lists a file as
  // `added` when it is new to the repo and `modified` when it existed.
  const added = new Set<string>();
  const newToRepo = new Set<string>();
  const removed = new Set<string>();
  for (const commit of payload.commits ?? []) {
    for (const p of commit.added ?? []) {
      added.add(p);
      if (removed.delete(p)) continue; // removed then re-added: it existed before
      newToRepo.add(p);
    }
    for (const p of commit.modified ?? []) added.add(p);
    for (const p of commit.removed ?? []) {
      added.delete(p);
      if (newToRepo.delete(p)) continue; // added then removed in one push: never counted
      removed.add(p);
    }
  }
  const eligibleChanged = [...added].filter(isEligible);
  const eligibleRemoved = [...removed].filter(isEligible);

  // The stored inventory follows the repo's inventory file. Not limited by
  // the index scope: the inventory is read even when YAML is not indexed.
  try {
    const synced = await syncInventoryFromPush(db, {
      projectId,
      changed: added,
      commitSha: ref,
      readFile: (path) => fetchFileContents(token, owner, repo, path, ref),
    });
    if (synced.status !== 'unchanged-path') log.info('push: inventory sync', { projectId, repoFullName, ...synced });
  } catch (err) {
    log.warn('push: inventory sync failed (non-fatal)', {
      projectId,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // Which of these paths the index holds, and how many files it holds: the
  // ceiling check and the coverage update both need them. A read error fails
  // the push (500, recorded by the caller) instead of indexing past the cap.
  const indexedAmong = await loadIndexedAmong(db, projectId, [...eligibleChanged, ...eligibleRemoved]);
  const cap = (await projectIndexFileCap(db, projectId, row.index_file_cap)).cap;
  let indexedCount = row.index_files_indexed;
  if (indexedCount == null) {
    const all = await loadIndexedPaths(db, projectId);
    if (!all) throw new Error('indexed-path lookup failed; the plan ceiling cannot be checked');
    indexedCount = [...all].filter(isEligible).length;
  }
  const admission = admitPushPaths({ candidates: eligibleChanged, indexed: indexedAmong, indexedCount, cap });
  if (admission.overCap.length > 0) {
    log.info('push: files over the plan index ceiling not indexed', { projectId, repoFullName, cap, overCap: admission.overCap.length });
  }

  let inserted = 0;
  let tombstoned = 0;
  let upsertFailures = 0;
  let tombstoneFailures = 0;
  /** Chunks in embedding batches that failed (the next push or sweep retries them). */
  let embedFailures = 0;
  let unindexed = 0;
  const languageCounts: Record<string, number> = {};

  for (const path of eligibleRemoved) {
    const { error } = await db
      .from('project_codebase_files')
      .update({ tombstoned_at: new Date().toISOString() })
      .eq('project_id', projectId)
      .eq('file_path', path);
    if (error) {
      tombstoneFailures++;
      log.warn('tombstone failed', { projectId, path, error: error.message });
      continue;
    }
    tombstoned++;
    if (indexedAmong.has(path)) unindexed++;
  }

  // Same batching strategy as the sweep path (MUSHI-MUSHI-INDEXER-429): a
  // large `git rebase --force-push` can deliver dozens of files in one
  // webhook payload, and per-chunk embeddings will eat through the TPM
  // budget. Chunks are hashed first; only new or changed text is embedded,
  // in batches of 96.
  const pendingChunks: IndexChunk[] = [];
  /** Paths with at least one chunk written by this push. */
  const writtenPaths = new Set<string>();
  for (const path of admission.admit) {
    const source = await fetchFileContents(token, owner, repo, path, ref);
    if (!source) continue;
    pendingChunks.push(...(await chunksForFile(path, source)));
  }

  const storedChunks = await loadStoredChunks(db, projectId, [...new Set(pendingChunks.map((p) => p.path))]);
  const pushPlan = planChunkWrites(pendingChunks, storedChunks);
  const pushRefresh = await refreshChunks(db, projectId, pushPlan.refresh);
  upsertFailures += pushRefresh.failed;
  inserted += pushRefresh.refreshed;
  for (const p of pushRefresh.paths) writtenPaths.add(p);

  const pushBatchSize = envInt('MUSHI_REPO_INDEX_BATCH_SIZE', 96, { min: 1, max: 2048 });
  for (let i = 0; i < pushPlan.embed.length; i += pushBatchSize) {
    const batch = pushPlan.embed.slice(i, i + pushBatchSize);
    let embeddings: number[][];
    try {
      embeddings = await createEmbeddingBatch(
        batch.map((b) => b.text),
        { projectId, functionName: 'webhooks-github-indexer' },
      );
    } catch (err) {
      // Push embeddings are best-effort — log and move on. The next push
      // event for the same path will re-attempt indexing.
      embedFailures += batch.length;
      log.warn('push: batch embed failed (non-fatal)', {
        projectId,
        repoFullName,
        batchSize: batch.length,
        firstPath: batch[0]?.path,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    for (let j = 0; j < batch.length; j++) {
      const c = batch[j];
      // upsert_codebase_chunks targets uq_codebase_chunks
      // (project_id, file_path, symbol_name) NULLS NOT DISTINCT. Its own
      // statement_timeout is 30s; the authenticator role's is 8s.
      const { error } = await upsertCodebaseChunks(db, [{
        ...chunkRow(projectId, c),
        embedding: embeddings[j],
        embedding_model: 'text-embedding-3-small',
      }]);
      if (error) {
        upsertFailures++;
        // An outage is a warn (the next push re-indexes the path); a coded
        // failure, 57014 included, stays an error (Sentry 7772326346).
        logDbFailure(log, 'chunk upsert failed', error, {
          projectId,
          path: c.path,
          symbolName: c.symbolName,
          error: dbDiagnosticMessage(error.message),
        });
        continue;
      }
      inserted++;
      writtenPaths.add(c.path);
      languageCounts[c.chunk.language] = (languageCounts[c.chunk.language] ?? 0) + 1;
    }
  }

  log.info('indexed push', {
    projectId,
    repoFullName,
    ref,
    branch: branchDecision.branch,
    unchanged: pushPlan.unchanged,
    inserted,
    tombstoned,
    upsertFailures,
    tombstoneFailures,
    embedFailures,
  });

  // Keep this repo's indexed HEAD in sync for last-push diff impact, analyze
  // jobs and the radar. The column did not exist until 20261002140100 and the
  // write was never checked; a failure is now logged as an error.
  // Coverage follows the push (the console and doctor would otherwise show
  // the last sweep's numbers until the next one). It does not move
  // index_swept_at; see pushCoverageUpdate.
  let newlyIndexed = 0;
  for (const p of writtenPaths) if (!indexedAmong.has(p)) newlyIndexed++;
  const coverageUpdate = pushCoverageUpdate({
    prev: {
      indexed: row.index_files_indexed,
      eligible: row.index_files_eligible,
      truncated: row.index_tree_truncated,
      state: row.index_coverage_state,
    },
    cap,
    addedToRepo: eligibleChanged.filter((p) => newToRepo.has(p) && !indexedAmong.has(p)).length,
    removedFromRepo: eligibleRemoved.length,
    newlyIndexed,
    unindexed,
  });
  const { error: headErr } = await db
    .from('project_repos')
    .update({
      commit_sha: ref,
      indexed_branch: branchDecision.branch,
      updated_at: new Date().toISOString(),
      ...(coverageUpdate ?? {}),
    })
    .eq('id', row.id);
  if (headErr) log.error('push: project_repos head update failed', { projectId, error: headErr.message });
  // A clean push clears an earlier failed forward's error ("push indexing …"),
  // so the console and doctor stop showing a push failure this one resolved.
  const cleared = await clearResolvedPushIndexError(db, row.id, { upsertFailures, tombstoneFailures, embedFailures });
  if (cleared.error) log.error('push: clearing the resolved push error failed', { projectId, error: cleared.error });

  try {
    const { invalidateCodebaseUnderstandCaches } = await import('../_shared/codebase-impact-resolve.ts')
    await invalidateCodebaseUnderstandCaches(db, projectId)
    const changedPaths = admission.admit
    if (changedPaths.length > 0) {
      const { enqueueCodebaseAnalyzeJob } = await import('../_shared/codebase-analyze-runner.ts')
      const { jobId } = await enqueueCodebaseAnalyzeJob(db, {
        projectId,
        trigger: 'webhook_push',
        changedPaths,
      })
      const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
      if (supabaseUrl && serviceKey) {
        // Kept alive past the webhook's response; a refused kick is logged and
        // the pg_cron drain (every 10 minutes) runs the job instead.
        runInBackground(
          fetch(`${supabaseUrl}/functions/v1/codebase-analyze-worker`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${serviceKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ jobId }),
          }).then(async (res) => {
            if (!res.ok) log.warn('analyze worker refused the kick', { jobId, status: res.status })
            await res.body?.cancel()
          }),
          'codebase-analyze-kick',
        )
      }
    }
  } catch (err) {
    log.warn('post-index analyze enqueue failed (non-fatal)', {
      err: err instanceof Error ? err.message : String(err),
    })
  }

  // If every attempted write failed, fail loudly so the webhook is retried —
  // a silent 200 here is what masked the original onConflict mismatch.
  const attempted = inserted + upsertFailures;
  if (attempted > 0 && inserted === 0) {
    return {
      status: 500,
      body: {
        ok: false,
        error: { code: 'ALL_UPSERTS_FAILED', message: 'Every chunk upsert failed; check logs.' },
        projectId,
        attempted,
      },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      projectId,
      inserted,
      tombstoned,
      upsertFailures,
      tombstoneFailures,
      embedFailures,
      overCap: admission.overCap.length,
      languages: languageCounts,
    },
  };
}

/**
 * Which of `paths` the index holds (live rows). Throws on a read error: the
 * push's ceiling check and coverage update cannot run on a guess.
 */
async function loadIndexedAmong(
  db: ReturnType<typeof getDb>,
  projectId: string,
  paths: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  const unique = [...new Set(paths)];
  for (let i = 0; i < unique.length; i += 100) {
    const { data, error } = await db
      .from('project_codebase_files')
      .select('file_path')
      .eq('project_id', projectId)
      .is('tombstoned_at', null)
      .in('file_path', unique.slice(i, i + 100));
    if (error) throw new Error(`indexed-path lookup failed: ${error.message}`);
    for (const r of data ?? []) out.add(r.file_path as string);
  }
  return out;
}

/**
 * Internal `mode: 'push'` (gap 16b): the api's `/v1/webhooks/github` route
 * verified a push against a PAT-connected project's own webhook secret and
 * forwards it here. See _shared/indexer-internal.ts.
 */
function handleInternalPush(req: Request, body: InternalIndexerBody): Promise<Response> {
  const db = getDb();
  return handleInternalPushRequest<PushPayload>(req, body, {
    db,
    requireAuth: requireServiceRoleAuth,
    resolveToken: (projectId) => resolveProjectGithubToken(db, projectId),
    indexPush: ({ row, token, owner, repo, payload, deliveryId }) =>
      indexPushForProject(db, { row, token, owner, repo, payload, deliveryId }),
  });
}

/** A pull_request delivery Mushi check acts on (ADR 0116), or null: opened, new commits, reopened, ready for review. */
function mushiCheckEvent(payload: {
  action?: string;
  installation?: { id?: number };
  repository?: { full_name?: string };
  pull_request?: {
    number?: number; draft?: boolean; title?: string; user?: { login?: string };
    head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null }; base?: { ref?: string; repo?: { full_name?: string } };
  };
}): PrEvent | null {
  if (!['opened', 'synchronize', 'reopened', 'ready_for_review'].includes(payload.action ?? '')) return null;
  const pr = payload.pull_request;
  const installationId = payload.installation?.id;
  if (!pr || typeof installationId !== 'number' || !payload.repository?.full_name || typeof pr.number !== 'number' || !pr.head?.sha) return null;
  return {
    installationId,
    repo: payload.repository.full_name,
    prNumber: pr.number,
    headSha: pr.head.sha,
    headRef: pr.head.ref ?? null,
    baseRef: pr.base?.ref ?? null,
    title: pr.title ?? null,
    author: pr.user?.login ?? null,
    draft: pr.draft === true,
    // A fork's head (or one whose repo was deleted) is untrusted code: its screens are not captured (ADR 0116).
    fromFork: (pr.head.repo?.full_name ?? '').toLowerCase() !== (pr.base?.repo?.full_name ?? payload.repository.full_name).toLowerCase(),
  };
}

app.post('/webhooks-github-indexer', limitBody('github'), async (c) => {
  const raw = await c.req.text();

  // Internal modes (sweep from cron / "Index now", push from the api):
  // service-role bearer, no GitHub signature, so they bypass the
  // audit/rate-limit/replay middleware below. Only a body that is not an
  // internal request falls through; a handler error comes back as a 500.
  const internal = await dispatchInternalIndexerRequest(
    raw,
    {
      sweep: (body) =>
        handleSweep(c.req.raw, {
          project_id: typeof body.project_id === 'string' ? body.project_id : undefined,
          frame_paths: body.frame_paths,
        }),
      push: (body) => handleInternalPush(c.req.raw, body),
    },
    log,
  );
  if (internal) return internal;

  // Genuine inbound GitHub webhook delivery from here on — apply the same
  // audit-log + per-IP rate-limit + 24h replay-cache posture as the other
  // GitHub webhook route (api/routes/public.ts `/v1/webhooks/github`).
  const t0 = Date.now();
  const { audit, checkReplay, hasAcceptedDuplicate, checkRateLimit } = createWebhookMiddleware('github');
  const auditDeliveryId = c.req.header('X-GitHub-Delivery') ?? null;
  const sourceIp = clientIpOf((n) => c.req.header(n));

  const auditRow = await audit(c as never, raw, auditDeliveryId);
  try {
    checkRateLimit(sourceIp);
    await checkReplay(auditRow.id, auditDeliveryId);
    // The signature covers the body, not the delivery id. (Index: migration 20261224010000.)
    if (await hasAcceptedDuplicate(auditRow.id, { bodyHash: auditRow.bodyHash })) throw new ReplayAttackError('Body already processed');
  } catch (err) {
    if (err instanceof RateLimitError) {
      await auditRow.resolve('rejected_rate_limit', 429, Date.now() - t0, err.message);
      return c.json({ ok: false, error: err.message }, 429);
    }
    if (err instanceof ReplayAttackError) {
      await auditRow.resolve('rejected_replay', 200, Date.now() - t0, err.message);
      return c.json({ ok: true, action: 'duplicate' });
    }
    await auditRow.resolve('error', 500, Date.now() - t0, 'Could not check for a repeated delivery');
    throw err;
  }

  if (!(await verifySignature(c.req.raw, raw))) {
    await auditRow.resolve('rejected_signature', 401, Date.now() - t0, 'Invalid signature');
    return c.json({ error: 'invalid signature' }, 401);
  }
  const event = c.req.header('X-GitHub-Event') ?? 'unknown';
  const deliveryId = auditDeliveryId ?? crypto.randomUUID();
  // Release 8: one line per verified delivery (event, action, delivery id; no payload), so which
  // events GitHub sends is answered from function_logs, msg "github delivery".
  log.info('github delivery', deliveryLogFields(event, auditDeliveryId, raw));

  // Seen only when it was handled: a 5xx answer (or a throw) is an error row, so
  // the delivery can be sent again. What each event did is tracked in
  // `fix_events` and `project_repos.last_index_error`.
  try {
    const res = await handleVerifiedDelivery(raw, event, deliveryId, (id) => auditRow.setProject(id));
    await auditRow.resolve(res.status < 500 ? 'accepted' : 'error', res.status, Date.now() - t0);
    return res;
  } catch (err) {
    await auditRow.resolve('error', 500, Date.now() - t0, err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300));
    throw err;
  }
});

/** The work of one signed GitHub App delivery. A 5xx answer or a throw means it was not handled. */
async function handleVerifiedDelivery(
  raw: string,
  event: string,
  deliveryId: string,
  setProject: (projectId: string) => Promise<void>,
): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  // pull_request.*: covers opened / reopened / converted_to_draft /
  // ready_for_review / closed. Each updates `fix_attempts.pr_state`, emits a
  // `pr_state_changed` fix_event, and for merged PRs records the
  // `fixes_succeeded` usage_event via `handleFixPrMerged`.
  if (event === 'pull_request') {
    const prPayload = JSON.parse(raw) as {
      action?: string;
      pull_request?: {
        merged?: boolean;
        html_url?: string;
        number?: number;
        draft?: boolean;
        state?: string;
        head?: { ref?: string; sha?: string };
      };
      repository?: { full_name?: string };
    };
    const supportedActions = new Set([
      'opened',
      'reopened',
      'ready_for_review',
      'converted_to_draft',
      'closed',
      // A batch PR's body can gain its report lines after it opened.
      'edited',
      // New commits: re-queue the agent PR review of a reviewed fix (ADR 0030).
      'synchronize',
    ]);
    if (!supportedActions.has(prPayload.action ?? '')) {
      return json({ ok: true, ignored: `pull_request.${prPayload.action ?? 'unknown'}` }, 202);
    }
    // ADR 0116: "Mushi check" on EVERY pull request of a connected repo (fixes, releases, people's PRs).
    // It runs after the answer and never changes the fix bookkeeping below.
    const prEvent = mushiCheckEvent(JSON.parse(raw));
    if (prEvent) {
      runInBackground(
        startPrCheck(getDb() as never, { gh: liveGithub(), detailsUrl: liveDetailsUrl, now: new Date() }, prEvent).then(() => undefined),
        'mushi-check',
      );
    }
    return await handlePullRequestState(prPayload, deliveryId);
  }

  // Review attention on fix PRs (ADR 0124): delivered once the App subscribes to these events.
  if (event === 'pull_request_review' || event === 'pull_request_review_comment') {
    return await handleReviewAttention(event, JSON.parse(raw));
  }

  // check_run.*: emits ci_started / ci_resolved fix_events and keeps the
  // fix_attempts.check_run_* columns fresh for the legacy synth path.
  if (event === 'check_run') {
    const crPayload = JSON.parse(raw) as {
      action?: string;
      check_run?: {
        id?: number;
        name?: string;
        status?: string;
        conclusion?: string | null;
        completed_at?: string | null;
        started_at?: string | null;
        html_url?: string | null;
        head_sha?: string | null;
        pull_requests?: Array<{ head?: { ref?: string } }>;
      };
      repository?: { full_name?: string };
      installation?: { id?: number };
    };
    // GitHub's "Re-run" on Mushi's own check: check that head again (ADR 0116).
    const rerun = crPayload as { action?: string; check_run?: { name?: string; external_id?: string | null; app?: { slug?: string } } };
    if (rerun.action === 'rerequested' && rerun.check_run?.name === PR_CHECK_NAME && /^[0-9a-f-]{36}$/.test(rerun.check_run.external_id ?? '')) {
      runInBackground(
        recheckPrCheck(getDb() as never, { gh: liveGithub(), detailsUrl: liveDetailsUrl, now: new Date() }, rerun.check_run.external_id!).then(() => undefined),
        'mushi-check-rerun',
      );
      return json({ ok: true, rerun: 'mushi-check' }, 202);
    }
    return await handleCheckRun(crPayload, deliveryId);
  }

  // workflow_job.*: job timing and runner for the CI view (Plan 022).
  if (event === 'workflow_job') {
    return await handleWorkflowJob(
      JSON.parse(raw) as { action?: string; workflow_job?: GhJob; repository?: { full_name?: string }; installation?: { id?: number } },
    );
  }

  // release.published / deployment_status success (production): the host
  // shipped. Projects that opted in to auto-release get a release drafted
  // and published, which tells reporters their fix is live. The work runs
  // after the 202 (waitUntil); runAutoRelease re-checks the opt-in.
  if (event === 'release' || event === 'deployment_status') {
    // The Ops hub (docs/execplans/ops-hub-slack.md §4): a production deploy, or a failed one, becomes
    // a releases / alerts event for teams whose Slack bot is on. Runs after the answer; never throws.
    // The release post carries the commit subject (tsumagoi has no release post of its own).
    if (event === 'deployment_status') runInBackground(routeGithubDeployOps(getDb() as never, JSON.parse(raw), { commitSubject: githubCommitSubject }), 'ops-deploy');
    const routed = await routeGithubShipEvent(getDb(), event, JSON.parse(raw) as GithubShipPayload);
    if (routed.projectIds[0]) await setProject(routed.projectIds[0]);
    return json(routed.body, routed.status);
  }

  if (event !== 'push' && event !== 'installation_repositories') {
    return json({ ok: true, ignored: event }, 202);
  }

  const payload = JSON.parse(raw) as PushPayload;

  const installationId = payload.installation?.id;
  const owner = payload.repository?.owner?.login;
  const repo = payload.repository?.name;
  const ref = payload.after;
  if (!installationId || !owner || !repo || !ref) {
    return json({ error: 'missing webhook fields' }, 400);
  }

  const db = getDb();
  const repoFullName = `${owner}/${repo}`;
  // Route to the project that bound this repository to this installation.
  // The old lookup matched project_integrations.config.repo, which any tenant
  // could set to someone else's "owner/repo" and receive its indexed source.
  const { data: projectRow, error: projectErr } = await db
    .from('project_repos')
    .select(INTERNAL_PUSH_REPO_COLUMNS)
    .eq('repo_url', `https://github.com/${repoFullName}`)
    .eq('github_app_installation_id', installationId)
    .eq('indexing_enabled', true)
    .limit(1)
    .maybeSingle();
  if (projectErr) {
    const transient = logDbFailure(log, 'push: project_repos lookup failed', projectErr, {
      repoFullName,
      error: projectErr.message,
    });
    return json({ ok: false, error: { code: 'DB_ERROR', message: projectErr.message } }, transient ? 503 : 500);
  }
  const project = projectRow as InternalPushRepoRow | null;

  if (!project?.project_id) {
    return json({ ok: true, ignored: 'no_project_for_repo', repoFullName }, 202);
  }

  const projectId = project.project_id;
  // Lets the radar count accepted deliveries per project (webhook_never_delivered).
  await setProject(projectId);
  const token = await mintInstallationToken(installationId);
  const pushed = await indexPushForProject(db, {
    row: project,
    token,
    owner,
    repo,
    payload,
    deliveryId,
  });
  return json(pushed.body, pushed.status);
}

Deno.serve(answerAfterBody((req) => app.fetch(req)));
