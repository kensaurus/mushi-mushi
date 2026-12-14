/**
 * FILE: packages/server/supabase/functions/_shared/github-pr.ts
 * PURPOSE: Generic GitHub branch + commit + draft-PR helpers shared between
 *          `fix-worker` and `sdk-upgrade-worker`.
 *
 * Why not Octokit: Deno edge bundles ship 40 kB of plain code; Octokit weighs
 * ~350 kB transitively and pulls Node polyfills that don't run in the edge
 * runtime. These three REST calls are straightforward to hand-roll.
 */

import { markPullRequestReady } from './github.ts'
import { fetchWithTimeout } from './http.ts'
import { log } from './logger.ts'
import { parseContentsResponse, type BaseFileState } from './fix-file-guard.ts'
import { pickShortFixBranchName, SHORT_FIX_BRANCH_PREFIX, SHORT_FIX_BRANCH_RE, shortFixBranchName } from './fix-pr-reuse.ts'

const ghLog = log.child('github-pr')

// ---------------------------------------------------------------------------
// Low-level fetch helpers
// ---------------------------------------------------------------------------

/**
 * Reliability fix (production-readiness audit): `ghFetch`/`ghFetchOptional`
 * used to be a single `fetch()` with no retry, so the core "open a fix PR"
 * flow (`fix-worker`, `sdk-upgrade-worker`) died on the very first transient
 * GitHub 5xx or secondary-rate-limit 429. Mirrors the exponential-backoff +
 * jitter policy already proven in `_shared/embeddings.ts` (added after a
 * real OpenRouter incident): honour `Retry-After` when GitHub sends it,
 * fall back to exponential + jitter otherwise, and also retry raw network
 * failures (DNS hiccup, connection reset) since those are indistinguishable
 * from a transient outage. 4xx (auth/validation) errors are NOT retried —
 * retrying a bad request just wastes the retry budget on a deterministic
 * failure.
 */
function readEnvNumber(name: string, fallback: number): number {
  const raw = Deno.env.get(name)
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

const GH_MAX_RETRIES = readEnvNumber('MUSHI_GITHUB_MAX_RETRIES', 3)
const GH_BASE_BACKOFF_MS = readEnvNumber('MUSHI_GITHUB_BASE_BACKOFF_MS', 500)

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function computeGhRetryDelay(response: Response | null, attempt: number): number {
  const header = response?.headers.get('retry-after')
  if (header) {
    const asSeconds = Number(header)
    if (Number.isFinite(asSeconds) && asSeconds > 0) {
      return Math.min(asSeconds * 1000, 30_000)
    }
    const asDateMs = Date.parse(header)
    if (Number.isFinite(asDateMs)) {
      return Math.min(Math.max(asDateMs - Date.now(), 0), 30_000)
    }
  }
  const base = GH_BASE_BACKOFF_MS * Math.pow(2, attempt)
  const jitter = base * 0.2 * (Math.random() * 2 - 1)
  return Math.min(Math.max(base + jitter, 150), 30_000)
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status < 600)
}

/**
 * Fetch with bounded exponential-backoff+jitter retry for transient GitHub
 * failures. Returns the raw `Response` — callers decide how to interpret
 * status codes (ghFetch throws on !ok, ghFetchOptional treats 404 as null).
 */
async function fetchGhWithRetry(url: string, init: RequestInit): Promise<Response> {
  let lastNetworkError: unknown = null
  for (let attempt = 0; attempt <= GH_MAX_RETRIES; attempt++) {
    let response: Response
    try {
      response = await fetch(url, init)
    } catch (err) {
      lastNetworkError = err
      if (attempt === GH_MAX_RETRIES) throw err
      const delay = computeGhRetryDelay(null, attempt)
      ghLog.warn('Network error calling GitHub — retrying', {
        url,
        method: init.method ?? 'GET',
        attempt: attempt + 1,
        maxAttempts: GH_MAX_RETRIES + 1,
        delayMs: Math.round(delay),
        err: String(err).slice(0, 200),
      })
      await sleep(delay)
      continue
    }

    if (response.ok || !isRetryableStatus(response.status) || attempt === GH_MAX_RETRIES) {
      return response
    }

    const delay = computeGhRetryDelay(response, attempt)
    ghLog.warn('GitHub API retryable error — backing off', {
      url,
      method: init.method ?? 'GET',
      status: response.status,
      attempt: attempt + 1,
      maxAttempts: GH_MAX_RETRIES + 1,
      delayMs: Math.round(delay),
    })
    await sleep(delay)
  }
  // Unreachable — the loop always returns or throws — but keeps TS happy
  // and gives a sane error if `GH_MAX_RETRIES` is ever set negative.
  throw lastNetworkError ?? new Error(`GitHub fetch failed: ${url}`)
}

export async function ghFetch(url: string, init: RequestInit): Promise<unknown> {
  const res = await fetchGhWithRetry(url, init)
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`GitHub ${init.method ?? 'GET'} ${url} → ${res.status}: ${text.slice(0, 200)}`)
  }
  return res.json()
}

export async function ghFetchOptional(url: string, init: RequestInit): Promise<unknown | null> {
  const res = await fetchGhWithRetry(url, init)
  if (res.status === 404) return null
  if (!res.ok) return null
  try {
    return await res.json()
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// PR creation
// ---------------------------------------------------------------------------

export interface FileChange {
  path: string
  contents: string
  reason: string
}

export interface CreatePrOptions {
  token: string
  owner: string
  repo: string
  defaultBranch: string
  branch: string
  title: string
  body: string
  files: FileChange[]
  labels?: string[]
  /** Report UUID for conventional commit scope (fix(MUSHI-<id>)). */
  reportId?: string
  /** Report category for commit type prefix mapping. */
  category?: string | null
  /** Lines appended to the last commit's message body, e.g. `Fixes WEB-12`
   *  so Sentry's GitHub integration resolves the issue when it lands. */
  commitTrailers?: string[]
  /**
   * Lift the draft gate after opening the PR (default true, which is what
   * sdk-upgrade-worker relies on). fix-worker (ADR 0047), CI cost fixes and
   * recipe PRs pass false so the PR stays a draft and the host's CI does not
   * run until a review or the owner readies it.
   */
  markReady?: boolean
  /**
   * Branch from exactly this commit of `defaultBranch` instead of its current
   * tip. fix-worker patches files it read at this SHA; branching from a newer
   * tip would silently overwrite whatever landed in between.
   */
  baseSha?: string
}

export interface PrResult {
  url: string
  number: number
  branch: string
  commitSha: string
}

type SimpleLogger = {
  info: (msg: string, ctx?: unknown) => void
  warn: (msg: string, ctx?: unknown) => void
}

const noopLog: SimpleLogger = {
  info: () => {},
  warn: () => {},
}

const ghHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'Content-Type': 'application/json',
  'User-Agent': 'mushi-mushi/1.0',
})

/**
 * Resolve the branch a PR should be based on, and its tip SHA.
 *
 * If the stored defaultBranch doesn't exist (stale DB value or repo renamed
 * from 'master' → 'main'), resolve the live default branch from the GitHub
 * API and use that instead. This prevents silent branch-from-wrong-base errors.
 */
export async function resolveBaseBranch(
  token: string,
  owner: string,
  repo: string,
  defaultBranch: string,
  log: SimpleLogger = noopLog,
): Promise<{ branch: string; sha: string }> {
  const baseHeaders = ghHeaders(token)
  try {
    const refRes = await ghFetch(
      `https://api.github.com/repos/${owner}/${repo}/git/refs/heads/${defaultBranch}`,
      { headers: baseHeaders },
    )
    return { branch: defaultBranch, sha: (refRes as { object: { sha: string } }).object.sha }
  } catch {
    log.warn('github-pr: stored defaultBranch not found, resolving from GitHub API', {
      storedBranch: defaultBranch,
    })
    const repoInfo = await ghFetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: baseHeaders,
    })
    const resolvedBase = (repoInfo as { default_branch: string }).default_branch
    const refRes = await ghFetch(
      `https://api.github.com/repos/${owner}/${repo}/git/refs/heads/${resolvedBase}`,
      { headers: baseHeaders },
    )
    log.info('github-pr: resolved live default branch', { resolvedBase })
    return { branch: resolvedBase, sha: (refRes as { object: { sha: string } }).object.sha }
  }
}

/**
 * Read one file's current contents on `ref` so the fix-worker never writes a
 * file it has not seen (see fix-file-guard.ts). Same contents URL form the
 * commit loop below uses. A network failure is `unreadable`, never `absent`.
 */
export async function fetchBaseFileState(
  token: string,
  owner: string,
  repo: string,
  ref: string,
  path: string,
): Promise<BaseFileState> {
  try {
    const res = await fetchGhWithRetry(
      `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(path)}?ref=${encodeURIComponent(ref)}`,
      { headers: ghHeaders(token) },
    )
    const body = await res.json().catch(() => null)
    return parseContentsResponse(res.status, body)
  } catch (err) {
    return { kind: 'unreadable', detail: `GitHub request failed: ${String(err).slice(0, 120)}` }
  }
}

/**
 * Files in the repo whose text contains `literal`, from GitHub code search
 * (`GET /search/code`, default branch only). One attempt with a timeout, no
 * retry: the endpoint is rate limited (about 10 calls a minute) and the fix
 * must not stall on it. Returns null when search is unavailable (no access,
 * rate limited, timeout), so the caller can fall back to the index.
 *
 * Hits are approximate: the search tokenizes punctuation, so the caller
 * checks the literal against the full file text before trusting a hit.
 */
export async function searchRepoCode(
  token: string,
  owner: string,
  repo: string,
  literal: string,
  timeoutMs = 8_000,
): Promise<{ paths: string[]; totalCount: number } | null> {
  const phrase = literal.replace(/["\\]/g, ' ').trim()
  if (!phrase) return { paths: [], totalCount: 0 }
  const q = `"${phrase}" repo:${owner}/${repo}`
  try {
    const res = await fetchWithTimeout(
      `https://api.github.com/search/code?per_page=10&q=${encodeURIComponent(q)}`,
      { headers: ghHeaders(token) },
      timeoutMs,
    )
    if (!res.ok) return null
    const body = (await res.json().catch(() => null)) as {
      total_count?: number
      items?: Array<{ path?: string }>
    } | null
    if (!body) return null
    const paths = (body.items ?? []).map((i) => i.path).filter((p): p is string => typeof p === 'string')
    return { paths, totalCount: typeof body.total_count === 'number' ? body.total_count : paths.length }
  } catch {
    return null
  }
}

/**
 * Create a GitHub branch, commit the given files, open a draft PR, and
 * (unless `markReady: false`) immediately mark it ready-for-review so CI can run.
 *
 * Returns the PR URL, number, branch, and last commit SHA.
 */
export async function createPrFromFiles(
  opts: CreatePrOptions,
  log: SimpleLogger = noopLog,
): Promise<PrResult> {
  const {
    token,
    owner,
    repo,
    defaultBranch,
    branch,
    title,
    body,
    files,
    labels = [],
    reportId,
    category,
    commitTrailers = [],
    markReady = true,
    baseSha: pinnedBaseSha,
  } = opts

  const baseHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'mushi-mushi/1.0',
  }

  // Fetch the SHA of the default branch tip so we can branch from it,
  // unless the caller pinned the commit its file contents were read at.
  const { branch: resolvedBase, sha: baseSha } = pinnedBaseSha
    ? { branch: defaultBranch, sha: pinnedBaseSha }
    : await resolveBaseBranch(token, owner, repo, defaultBranch, log)

  // Create the new branch (idempotent — retry-safe).
  try {
    await ghFetch(`https://api.github.com/repos/${owner}/${repo}/git/refs`, {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!msg.includes('Reference already exists')) throw err
    log.info('github-pr: branch already exists, continuing', { branch })
  }

  // Commit each file sequentially. Sequential is intentional: keeps the
  // git log readable and avoids racing the GitHub rate limit.
  let lastCommitSha = baseSha
  for (const [index, file] of files.entries()) {
    const existing = await ghFetchOptional(
      `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(file.path)}?ref=${encodeURIComponent(branch)}`,
      { headers: baseHeaders },
    )
    const existingSha =
      existing && typeof (existing as Record<string, unknown>).sha === 'string'
        ? (existing as { sha: string }).sha
        : undefined

    const putRes = (await ghFetch(
      `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(file.path)}`,
      {
        method: 'PUT',
        headers: baseHeaders,
        body: JSON.stringify({
          message: formatFixCommitMessage(
            file.reason,
            reportId,
            category,
            index === files.length - 1 ? commitTrailers : [],
          ),
          content: btoa(unescape(encodeURIComponent(file.contents))),
          branch,
          ...(existingSha ? { sha: existingSha } : {}),
        }),
      },
    )) as { commit: { sha: string } }
    lastCommitSha = putRes.commit.sha
  }

  const pr = await openPullRequestForBranch(
    { token, owner, repo, base: resolvedBase, branch, title, body, labels, markReady, headSha: lastCommitSha },
    log,
  )

  return {
    url: pr.url,
    number: pr.number,
    branch,
    commitSha: lastCommitSha,
  }
}

export interface OpenPullRequestOptions {
  token: string
  owner: string
  repo: string
  /** Branch the PR merges into. */
  base: string
  /** Branch that already holds the commits. */
  branch: string
  title: string
  body: string
  labels?: string[]
  markReady?: boolean
  /**
   * Commit the caller just pushed to `branch`. An already-open PR whose head
   * is exactly this commit is reused even when a user token opened it.
   */
  headSha?: string
}

/**
 * After a 422 "A pull request already exists" from POST /pulls, the open PR
 * for `owner:branch` into `base`, or null (rethrow the original error).
 *
 * Provenance, as in {@link findOpenPrByHeadPrefix}: reuse it only when a
 * machine account opened it, or its head is exactly the commit this run just
 * pushed (`headSha`), so the PR carries nothing this run did not write.
 */
async function findReusablePrForBranch(
  err: unknown,
  opts: { token: string; owner: string; repo: string; base: string; branch: string; headSha?: string },
): Promise<{ number: number; html_url: string } | null> {
  const msg = err instanceof Error ? err.message : String(err)
  if (!msg.includes('→ 422') || !msg.includes('already exists')) return null
  const { token, owner, repo, base, branch, headSha } = opts
  const res = await ghFetchOptional(
    `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
    { headers: ghHeaders(token) },
  )
  if (!Array.isArray(res)) return null
  for (const pr of res as Array<{
    number: number
    html_url: string
    head?: { ref?: string; sha?: string }
    base?: { ref?: string }
    user?: { type?: string } | null
  }>) {
    if (pr.head?.ref !== branch || pr.base?.ref !== base) continue
    if (pr.user?.type === 'Bot' || (headSha !== undefined && pr.head?.sha === headSha)) {
      return { number: pr.number, html_url: pr.html_url }
    }
  }
  return null
}

/**
 * Open a draft PR for a branch that already exists, mark it ready (unless
 * `markReady: false`) and add labels. {@link createPrFromFiles} ends with this;
 * the SDK upgrade flow also calls it on its own once the host's lockfile
 * workflow has pushed to the branch.
 */
export async function openPullRequestForBranch(
  opts: OpenPullRequestOptions,
  log: SimpleLogger = noopLog,
): Promise<{ url: string; number: number }> {
  const { token, owner, repo, base, branch, title, body, labels = [], markReady = true, headSha } = opts
  const baseHeaders = ghHeaders(token)

  // Open the draft PR targeting the resolved base (may differ from stored defaultBranch).
  let prRes: { number: number; html_url: string }
  try {
    prRes = (await ghFetch(`https://api.github.com/repos/${owner}/${repo}/pulls`, {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({ title, head: branch, base, draft: true, body }),
    })) as { number: number; html_url: string }
  } catch (err) {
    // A retried run whose PR is already open gets 422 "A pull request already
    // exists". Reuse that PR instead of failing the attempt.
    const existing = await findReusablePrForBranch(err, { token, owner, repo, base, branch, headSha })
    if (!existing) throw err
    log.info('github-pr: PR already open for branch, reusing it', { branch, prNumber: existing.number })
    prRes = existing
  }

  // Lift draft gate so CI runs and the console merge API works.
  if (markReady) {
    const readyResult = await markPullRequestReady(token, { owner, repo }, prRes.number)
    if (!readyResult.ok) {
      log.warn('github-pr: could not mark PR ready for review', {
        prNumber: prRes.number,
        message: readyResult.message,
      })
    } else if (!readyResult.alreadyReady) {
      log.info('github-pr: marked draft PR ready for review', { prNumber: prRes.number })
    }
  }

  // Best-effort labels.
  if (labels.length > 0) {
    await ghFetchOptional(
      `https://api.github.com/repos/${owner}/${repo}/issues/${prRes.number}/labels`,
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ labels }),
      },
    )
  }

  return { url: prRes.html_url, number: prRes.number }
}

/**
 * Create `branch` from `baseSha` holding ONE commit that writes every file,
 * via the Git Data API (tree → commit → ref). Needs only `Contents: write`.
 *
 * One commit means one push, so a host workflow triggered by the push sees
 * every changed file in `HEAD~1..HEAD` (the per-file Contents API loop in
 * {@link commitFilesToBranch} makes one push per file, and a workflow that
 * cancels in-progress runs would only see the last file).
 *
 * Returns the new commit SHA.
 */
export async function createBranchWithSingleCommit(
  opts: {
    token: string
    owner: string
    repo: string
    branch: string
    baseSha: string
    message: string
    files: FileChange[]
  },
): Promise<string> {
  const { token, owner, repo, branch, baseSha, message, files } = opts
  const headers = ghHeaders(token)
  const api = `https://api.github.com/repos/${owner}/${repo}`

  const baseCommit = (await ghFetch(`${api}/git/commits/${baseSha}`, { headers })) as {
    tree: { sha: string }
  }
  const tree = (await ghFetch(`${api}/git/trees`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      base_tree: baseCommit.tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.contents })),
    }),
  })) as { sha: string }
  const commit = (await ghFetch(`${api}/git/commits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ message, tree: tree.sha, parents: [baseSha] }),
  })) as { sha: string }

  try {
    await ghFetch(`${api}/git/refs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!msg.includes('Reference already exists')) throw err
    // A retried run reuses its branch name: move it to the new commit.
    await ghFetch(`${api}/git/refs/heads/${branch}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ sha: commit.sha, force: true }),
    })
  }
  return commit.sha
}

/**
 * Write a fix to `branch` as ONE new commit whose files are `baseSha` plus
 * `files`, without a force push (ADR 0075 §6: a retry reuses its bug's
 * branch and pull request).
 *
 *   - The branch does not exist: it is created at that commit (parent
 *     `baseSha`).
 *   - It exists and `continues`: `baseSha` is the open pull request's head
 *     (readOpenPullHead), so the commit goes on top and keeps everything the
 *     pull request already holds. A branch that moved or went since then is
 *     refused, never overwritten.
 *   - It exists and nothing is open on it (a closed attempt): the commit gets
 *     two parents, the branch's head and `baseSha`, with `baseSha`'s files,
 *     so the new pull request shows exactly this fix. With a pull request
 *     still open on it this is refused: it would put files only that pull
 *     request changed back to the base (MB-007).
 *
 * Returns the new commit SHA. Throws when GitHub refuses (for example the
 * branch moved in between, which is not a fast-forward).
 */
export async function commitFixToBranch(opts: {
  token: string
  owner: string
  repo: string
  branch: string
  baseSha: string
  message: string
  files: FileChange[]
  /** `baseSha` is the head of the open pull request this fix continues. */
  continues?: boolean
}): Promise<{ commitSha: string; created: boolean }> {
  const { token, owner, repo, branch, baseSha, message, files } = opts
  const headers = ghHeaders(token)
  const api = `https://api.github.com/repos/${owner}/${repo}`

  const ref = (await ghFetchOptional(`${api}/git/ref/heads/${branch}`, { headers })) as
    | { object?: { sha?: string } }
    | null
  const head = typeof ref?.object?.sha === 'string' ? ref.object.sha : null
  if (opts.continues && !head) throw new Error(`The pull request's branch ${branch} is gone, or GitHub did not show it. Nothing was pushed.`)
  if (opts.continues && head !== baseSha) {
    throw new Error(`The pull request's branch ${branch} moved while Mushi Mushi was writing this fix. Nothing was pushed; try again to build on the new commits.`)
  }
  if (head && head !== baseSha) {
    const open = (await ghFetch(`${api}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`, { headers })) as Array<{ number?: number }>
    if (open.length > 0) throw new Error(`The branch ${branch} has an open pull request #${open[0]?.number}. Nothing was pushed: starting it again from the base would drop that work.`)
  }

  const baseCommit = (await ghFetch(`${api}/git/commits/${baseSha}`, { headers })) as { tree: { sha: string } }
  const tree = (await ghFetch(`${api}/git/trees`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      base_tree: baseCommit.tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.contents })),
    }),
  })) as { sha: string }
  const parents = head && head !== baseSha ? [head, baseSha] : [baseSha]
  const commit = (await ghFetch(`${api}/git/commits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ message, tree: tree.sha, parents }),
  })) as { sha: string }

  if (!head) {
    await ghFetch(`${api}/git/refs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }),
    })
    return { commitSha: commit.sha, created: true }
  }
  await ghFetch(`${api}/git/refs/heads/${branch}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ sha: commit.sha, force: false }),
  })
  return { commitSha: commit.sha, created: false }
}

/**
 * The commit a retry builds on: the head of the bug's pull request while it
 * is open. Throws when GitHub cannot be read or the head is in a fork, so an
 * unreadable pull request is never taken for a closed one.
 */
export async function readOpenPullHead(
  token: string,
  ref: { owner: string; repo: string },
  number: number,
): Promise<{ open: true; headSha: string; headRef: string } | { open: false }> {
  const pr = (await ghFetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${number}`, { headers: ghHeaders(token) })) as {
    state?: string
    head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null }
  }
  if (pr.state !== 'open') return { open: false }
  if (pr.head?.repo?.full_name?.toLowerCase() !== `${ref.owner}/${ref.repo}`.toLowerCase()) {
    throw new Error(`Pull request #${number} comes from a fork, or its branch is gone, so Mushi Mushi cannot add to it.`)
  }
  if (!pr.head.sha || !pr.head.ref) throw new Error(`GitHub did not return the head of pull request #${number}.`)
  return { open: true, headSha: pr.head.sha, headRef: pr.head.ref }
}

/**
 * A retry's commit is on the branch of a PR Mushi already knows by number:
 * when that PR is still open, `append` is added to its description (the
 * earlier work is still in it) and the labels are added. No `POST /pulls`, so a PR a person's token
 * opened is reused too. `{ open: false }` when GitHub says it is closed (or
 * cannot be read): the caller opens a new PR for the branch instead.
 */
export async function refreshOpenPullRequest(
  token: string,
  ref: { owner: string; repo: string },
  number: number,
  update: { append: string; labels?: string[] },
): Promise<{ open: true; url: string; number: number } | { open: false }> {
  const api = `https://api.github.com/repos/${ref.owner}/${ref.repo}`
  const pr = (await ghFetchOptional(`${api}/pulls/${number}`, { headers: ghHeaders(token) })) as
    | { state?: string; html_url?: string; number?: number; body?: string | null }
    | null
  if (!pr || pr.state !== 'open' || typeof pr.html_url !== 'string') return { open: false }
  await ghFetchOptional(`${api}/pulls/${number}`, {
    method: 'PATCH',
    headers: ghHeaders(token),
    body: JSON.stringify({ body: [pr.body?.trimEnd(), update.append].filter(Boolean).join('\n\n') }),
  })
  if (update.labels && update.labels.length > 0) {
    await ghFetchOptional(`${api}/issues/${number}/labels`, {
      method: 'POST',
      headers: ghHeaders(token),
      body: JSON.stringify({ labels: update.labels }),
    })
  }
  return { open: true, url: pr.html_url, number: pr.number ?? number }
}

/** Comment on a pull request (best effort; true when GitHub took it). */
export async function commentOnPullRequest(
  token: string,
  ref: { owner: string; repo: string },
  number: number,
  body: string,
): Promise<boolean> {
  const res = await ghFetchOptional(`https://api.github.com/repos/${ref.owner}/${ref.repo}/issues/${number}/comments`, {
    method: 'POST',
    headers: ghHeaders(token),
    body: JSON.stringify({ body }),
  })
  return res != null
}

export interface OpenPrRef {
  number: number
  url: string
  headRef: string
}

/**
 * Find the newest OPEN pull request whose head branch starts with `headPrefix`
 * AND was authored by a machine account (GitHub App bot).
 *
 * Used to dedupe machine-generated PRs (e.g. SDK upgrades) so repeat runs reuse
 * the existing PR instead of stacking duplicates. The result is later persisted
 * as the job's `pr_url` and is the target of the console one-click merge-to-main.
 *
 * SECURITY — provenance check (`user.type === 'Bot'`): branch names are not a
 * trust boundary. A repo collaborator could push `mushi/sdk-upgrade-evil` and
 * open a PR with arbitrary changes; without this filter Mushi would adopt that
 * PR as "the SDK upgrade" and an operator's one-click merge would land attacker
 * code on the default branch (confused-deputy). Mushi opens upgrade PRs with the
 * GitHub App installation token, so they are always bot-authored; a
 * human-authored PR on the same branch family is therefore never reused/merged.
 *
 * GitHub returns pulls newest-first by default, so the first match is the most
 * recent open machine PR for that branch family.
 */
export async function findOpenPrByHeadPrefix(
  token: string,
  owner: string,
  repo: string,
  headPrefix: string,
): Promise<OpenPrRef | null> {
  const res = await ghFetchOptional(
    `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&per_page=100&sort=created&direction=desc`,
    { headers: ghHeaders(token) },
  )
  if (!Array.isArray(res)) return null
  for (const pr of res as Array<{
    number: number
    html_url: string
    head?: { ref?: string }
    user?: { type?: string } | null
  }>) {
    const ref = pr.head?.ref ?? ''
    if (!ref.startsWith(headPrefix)) continue
    // Only trust machine-authored PRs (see SECURITY note above).
    if (pr.user?.type !== 'Bot') continue
    return { number: pr.number, url: pr.html_url, headRef: ref }
  }
  return null
}

/**
 * Commit (create-or-update) a set of files onto an EXISTING branch. Mirrors the
 * per-file PUT loop in {@link createPrFromFiles} but skips branch + PR creation —
 * used to refresh an already-open PR's branch in place.
 *
 * Returns the last commit SHA.
 */
export async function commitFilesToBranch(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  files: FileChange[],
  log: SimpleLogger = noopLog,
  reportId?: string,
  category?: string | null,
): Promise<string> {
  const baseHeaders = ghHeaders(token)
  let lastCommitSha = ''
  for (const file of files) {
    const existing = await ghFetchOptional(
      `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(file.path)}?ref=${encodeURIComponent(branch)}`,
      { headers: baseHeaders },
    )
    const existingSha =
      existing && typeof (existing as Record<string, unknown>).sha === 'string'
        ? (existing as { sha: string }).sha
        : undefined

    const putRes = (await ghFetch(
      `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURIComponent(file.path)}`,
      {
        method: 'PUT',
        headers: baseHeaders,
        body: JSON.stringify({
          message: formatFixCommitMessage(file.reason, reportId, category),
          content: btoa(unescape(encodeURIComponent(file.contents))),
          branch,
          ...(existingSha ? { sha: existingSha } : {}),
        }),
      },
    )) as { commit: { sha: string } }
    lastCommitSha = putRes.commit.sha
  }
  log.info('github-pr: refreshed files on existing branch', { branch, files: files.length })
  return lastCommitSha
}

/** Conventional branch prefix regex (GitFlow-style). */
export const FIX_BRANCH_REGEX =
  /^(feature|bugfix|hotfix|refactor|chore|docs|test|ci)\/[a-z0-9][a-z0-9-]*$/

/** Branch names must include the full report id for traceability. */
export const FIX_BRANCH_MUSHI_ID_REGEX =
  /^(feature|bugfix|hotfix|refactor|chore|docs|test|ci)\/MUSHI-[a-f0-9-]+-[a-z0-9][a-z0-9-]*$/

function categoryToBranchPrefix(category?: string | null): string {
  const c = (category ?? 'bug').toLowerCase()
  if (c === 'slow') return 'bugfix'
  if (c === 'visual' || c === 'confusing') return 'bugfix'
  if (c === 'other') return 'chore'
  if (
    c === 'feature' ||
    c === 'bugfix' ||
    c === 'hotfix' ||
    c === 'refactor' ||
    c === 'chore' ||
    c === 'docs' ||
    c === 'test' ||
    c === 'ci'
  ) {
    return c
  }
  return 'bugfix'
}

function slugifyDescription(text: string, maxLen = 40): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, maxLen)
    .replace(/-+$/g, '')
  return slug.length > 0 ? slug : 'fix'
}

/**
 * A fix branch is either the short default, `mushi/fix-<6+ hex of the report
 * id>` (ADR 0075 §6), or the older `<type>/MUSHI-<reportId>-<slug>`, which
 * existing branches and saved templates still use.
 */
function isValidFixBranchName(name: string): boolean {
  return SHORT_FIX_BRANCH_RE.test(name) || FIX_BRANCH_MUSHI_ID_REGEX.test(name)
}

export function validateFixBranchName(name: string): void {
  if (!isValidFixBranchName(name)) {
    throw new Error(
      `Branch name "${name}" does not match required pattern ${SHORT_FIX_BRANCH_RE.source} or ${FIX_BRANCH_MUSHI_ID_REGEX.source}`,
    )
  }
}

/** The short default as a template: `{id6}` is the first 6 hex characters of the report id. */
const SHORT_FIX_BRANCH_TEMPLATE = 'mushi/fix-{id6}'

export function validateFixBranchTemplate(template: string): void {
  // replaceAll: a template may repeat a token (`{shortId}-{shortId}`).
  const sample = template
    .replaceAll('{date}', '2026-06-23')
    .replaceAll('{category}', 'ui-bug')
    .replaceAll('{shortId}', 'abc12345')
    .replaceAll('{id6}', 'abc123')
    .replaceAll('{reportId}', '00000000-0000-4000-8000-000000000001')
  if (!isValidFixBranchName(sample)) {
    throw new Error(
      `fix_branch_template must compile to mushi/fix-{id6} or <type>/MUSHI-<reportId>-<slug>; got sample "${sample}"`,
    )
  }
}

export function formatFixCommitMessage(
  reason: string,
  reportId?: string,
  category?: string | null,
  trailers: readonly string[] = [],
  /** What changed and why (plan Q7): a body paragraph, wrapped at 72. */
  body?: string | null,
): string {
  // Host repos run commitlint (config-conventional): a standard type, a
  // lower-case scope and subject, a header within 100 characters. The branch
  // prefix (`bugfix/`) is not a commit type, so the type is mapped here, and
  // the report id moves to a trailer where its length and case are free.
  const type = conventionalCommitType(category)
  const head = `${type}(mushi): `
  let subject = reason.trim().replace(/\s+/g, ' ').replace(/[.。]+$/, '')
  subject = subject.charAt(0).toLowerCase() + subject.slice(1)
  const room = 72 - head.length
  if (subject.length > room) subject = subject.slice(0, room).replace(/\s+\S*$/, '') || subject.slice(0, room)
  const footer = [...trailers, ...(reportId ? [`Mushi-Report: ${reportId}`] : [])]
  const paragraph = wrapCommitBody(body ?? '')
  return [`${head}${subject}`, paragraph, footer.join('\n')].filter(Boolean).join('\n\n')
}

/** One plain paragraph wrapped at 72, capped at 12 lines; no line looks like a trailer. */
function wrapCommitBody(text: string): string {
  const words = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    if (line && line.length + 1 + w.length > 72) {
      lines.push(line)
      line = ''
    }
    line = line ? `${line} ${w}` : w.slice(0, 72)
  }
  if (line) lines.push(line)
  const kept = lines.slice(0, 12).map((l) => (/^[A-Za-z-]+: /.test(l) ? ` ${l}` : l))
  if (lines.length > 12) kept[11] = `${kept[11]!.slice(0, 70)}…`
  return kept.join('\n')
}

/** The conventional-commit type for a report category (what commitlint accepts). */
export function conventionalCommitType(category?: string | null): string {
  const c = (category ?? 'bug').toLowerCase()
  if (c === 'slow') return 'perf'
  if (c === 'feature') return 'feat'
  if (c === 'docs' || c === 'test' || c === 'ci' || c === 'refactor' || c === 'chore') return c
  if (c === 'other') return 'chore'
  return 'fix'
}

export function formatFixPrTitle(summary: string, reportId: string): string {
  const trimmed = summary.trim().slice(0, 120)
  return `fix(MUSHI-${reportId}): ${trimmed}`
}

/**
 * The branch a fix-worker fix is pushed to.
 *
 * No template (the default): `mushi/fix-<first 6 of the report id>`, longer
 * when `takenByOthers` (branches other reports in the project recorded)
 * already holds it (fix-pr-reuse.ts pickShortFixBranchName). A saved
 * template is kept as the owner wrote it. Tokens: {date}, {category},
 * {shortId} (8 characters), {id6}, {reportId}, {slug}. A template that
 * expands to `mushi/fix-{id6}` gets the same lengthening as the default.
 */
export function generateFixBranchName(
  reportId: string,
  template?: string | null,
  category?: string | null,
  descriptionSlug?: string | null,
  takenByOthers: ReadonlySet<string> = new Set(),
): string {
  const slug = slugifyDescription(descriptionSlug ?? category ?? 'fix')
  const defaultName = pickShortFixBranchName(reportId, takenByOthers)

  const effectiveTemplate = template && template.trim().length > 0 ? template.trim() : null
  if (!effectiveTemplate || effectiveTemplate === SHORT_FIX_BRANCH_TEMPLATE) {
    validateFixBranchName(defaultName)
    return defaultName
  }

  const date = new Date().toISOString().slice(0, 10)
  const categorySlug = slugifyDescription(category ?? 'fix', 20)
  const shortId = reportId.slice(0, 8)
  // replaceAll: a template may repeat a token (`{shortId}-{shortId}`).
  const fromTemplate = effectiveTemplate
    .replaceAll('{date}', date)
    .replaceAll('{category}', categorySlug)
    .replaceAll('{shortId}', shortId)
    .replaceAll('{id6}', shortFixBranchName(reportId).slice(SHORT_FIX_BRANCH_PREFIX.length))
    .replaceAll('{reportId}', reportId)
    .replaceAll('{slug}', slug)

  try {
    validateFixBranchName(fromTemplate)
    return fromTemplate
  } catch (templateErr) {
    // The stored fix_branch_template produced an invalid branch name. Fall back to the safe
    // default so the fix-worker can continue, but surface the bad template so it gets cleaned up.
    console.warn(
      `[fix-worker] fix_branch_template "${effectiveTemplate}" produced invalid branch name` +
        ` "${fromTemplate}" — falling back to default "${defaultName}".` +
        ` Template error: ${(templateErr as Error).message}`,
    )
    validateFixBranchName(defaultName)
    return defaultName
  }
}

export function generateCursorCloudBranchName(reportId: string, category?: string | null): string {
  const prefix = categoryToBranchPrefix(category)
  const name = `${prefix}/MUSHI-${reportId}-cursor-cloud`
  validateFixBranchName(name)
  return name
}
