/**
 * FILE: packages/server/supabase/functions/_shared/pr-check-github.ts
 * PURPOSE: The live GitHub calls of "Mushi check" (ADR 0116): a token scoped
 *          to one repo and the `pr_check` job (contents and pull requests read,
 *          Checks write when the installation grants it), the PR's files, a
 *          screen file at the head, and the check run. pr-check-db.ts takes
 *          this as PrCheckGithub, so its tests need no token.
 */

import { fetchPullRequestFiles, mintInstallationAccess } from './github.ts'
import { githubJobScope } from './github-job-scope.ts'
import { fetchWithTimeout } from './http.ts'
import { consolePageUrl } from './console-page-url.ts'
import type { DetailsUrlFn, PrCheckGithub } from './pr-check-db.ts'

const API = 'https://api.github.com'

function headers(token: string, accept = 'application/vnd.github+json'): Record<string, string> {
  return { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' }
}

function splitRepo(repo: string): { owner: string; repo: string } {
  const [owner, name] = repo.split('/')
  return { owner: owner!, repo: name! }
}

/** GitHub's answer in a few words, for the row's post_error. */
async function why(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { message?: string } | null
  return `HTTP ${res.status}${body?.message ? `: ${body.message.slice(0, 160)}` : ''}`
}

/** GitHub's compare answer lists at most 300 files; at the cap the PR files list (paged) is used. */
const COMPARE_FILE_CAP = 300

/**
 * Pure: the changed files from a GitHub compare (base...head) answer, or null when it cannot stand
 * in for the full list (no files array, or GitHub's 300-file cap reached).
 */
export function filesFromCompare(
  body: unknown,
): { files: Array<{ filename: string; status: string; patch: string | null; previous_filename?: string | null; changes?: number | null }>; complete: boolean; headDate?: string; baseSha?: string } | null {
  const files = (body as { files?: unknown } | null)?.files
  if (!Array.isArray(files) || files.length >= COMPARE_FILE_CAP) return null
  const headDate = headCommitDate(body)
  const baseSha = (body as { base_commit?: { sha?: unknown } }).base_commit?.sha
  return {
    ...(typeof baseSha === 'string' ? { baseSha } : {}),
    ...(headDate ? { headDate } : {}),
    files: files
      .filter((f): f is { filename: string; status?: string; patch?: string; previous_filename?: string; changes?: number } => typeof (f as { filename?: unknown })?.filename === 'string')
      .map((f) => ({ filename: f.filename, status: typeof f.status === 'string' ? f.status : 'modified', patch: typeof f.patch === 'string' ? f.patch : null, ...(typeof f.previous_filename === 'string' ? { previous_filename: f.previous_filename } : {}), ...(typeof f.changes === 'number' ? { changes: f.changes } : {}) })),
    complete: true,
  }
}

/**
 * Pure: the committer date of the PR's last authored commit from a compare answer, only when the
 * answer lists every commit (GitHub lists at most 250, oldest first, so the last one is the head
 * only then). A merge commit (two or more parents) is skipped: a refresh from the base branch
 * authors nothing, and its later date turned a date stamp set with the change into a hold
 * for every app. Undefined when every listed commit is a merge.
 */
export function headCommitDate(body: unknown): string | undefined {
  const b = body as { total_commits?: unknown; commits?: unknown } | null
  if (!Array.isArray(b?.commits) || b.commits.length === 0) return undefined
  if (typeof b.total_commits !== 'number' || b.total_commits !== b.commits.length) return undefined
  type Listed = { parents?: unknown; commit?: { committer?: { date?: unknown } } } | null
  const authored = [...(b.commits as Listed[])].reverse().find((c) => !(Array.isArray(c?.parents) && c.parents.length > 1))
  const date = authored?.commit?.committer?.date
  return typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : undefined
}

export function liveGithub(): PrCheckGithub {
  return {
    async access(installationId, repo) {
      const a = await mintInstallationAccess(installationId, githubJobScope('pr_check', repo))
      return { token: a.token, canPostChecks: a.permissions?.checks === 'write' }
    },
    async listFiles(token, repo, prNumber, range) {
      if (range) {
        const url = `${API}/repos/${repo}/compare/${encodeURIComponent(range.baseRef)}...${encodeURIComponent(range.headSha)}`
        const res = await fetchWithTimeout(url, { headers: headers(token) }).catch(() => null)
        const fromCompare = res?.ok ? filesFromCompare(await res.json().catch(() => null)) : null
        await res?.body?.cancel().catch(() => {})
        if (fromCompare) return fromCompare
      }
      // 30 pages = GitHub's own cap of 3,000 files on this list.
      const r = await fetchPullRequestFiles(token, splitRepo(repo), prNumber, { maxPages: 30 })
      return r ? { files: r.files.map((f) => ({ filename: f.filename, status: f.status, patch: f.patch, ...(f.previousFilename ? { previous_filename: f.previousFilename } : {}), changes: f.additions + f.deletions })), complete: r.complete } : null
    },
    async readFile(token, repo, path, sha) {
      const url = `${API}/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`
      const res = await fetchWithTimeout(url, { headers: headers(token, 'application/vnd.github.raw') })
      if (!res.ok) return null
      return await res.text()
    },
    async readPull(token, repo, prNumber) {
      const res = await fetchWithTimeout(`${API}/repos/${repo}/pulls/${prNumber}`, { headers: headers(token) })
      if (!res.ok) return null
      const p = (await res.json().catch(() => null)) as {
        state?: string; draft?: boolean; title?: string; body?: string | null; user?: { login?: string }
        head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null }; base?: { ref?: string; repo?: { full_name?: string } }
      } | null
      if (!p?.head?.sha) return null
      return {
        open: p.state === 'open',
        draft: p.draft === true,
        headSha: p.head.sha,
        headRef: p.head.ref ?? null,
        baseRef: p.base?.ref ?? null,
        title: p.title ?? null,
        body: typeof p.body === 'string' ? p.body : null,
        author: p.user?.login ?? null,
        fromFork: (p.head.repo?.full_name ?? '').toLowerCase() !== (p.base?.repo?.full_name ?? repo).toLowerCase(),
      }
    },
    async createCheck(token, repo, body) {
      const res = await fetchWithTimeout(`${API}/repos/${repo}/check-runs`, { method: 'POST', headers: { ...headers(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!res.ok) return { error: await why(res) }
      const j = (await res.json().catch(() => null)) as { id?: number } | null
      return typeof j?.id === 'number' ? { id: j.id } : { error: 'GitHub returned no check run id' }
    },
    async writeFixPrBody(installationId, repo, prNumber, edit) {
      const a = await mintInstallationAccess(installationId, githubJobScope('fix_pr_body', repo))
      const res = await fetchWithTimeout(`${API}/repos/${repo}/pulls/${prNumber}`, { headers: headers(a.token) })
      if (!res.ok) return 'refused'
      const p = (await res.json().catch(() => null)) as { state?: string; body?: string | null } | null
      // A closed PR's text is history: never rewrite it.
      if (!p || p.state !== 'open') return 'unchanged'
      const next = edit(typeof p.body === 'string' ? p.body : null)
      if (next === null) return 'unchanged'
      const w = await fetchWithTimeout(`${API}/repos/${repo}/pulls/${prNumber}`, { method: 'PATCH', headers: { ...headers(a.token), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: next }) })
      return w.ok ? 'written' : 'refused'
    },
    async updateCheck(token, repo, id, body) {
      // PATCH never takes head_sha.
      const { head_sha: _sha, ...rest } = body as Record<string, unknown> & { head_sha?: unknown }
      const res = await fetchWithTimeout(`${API}/repos/${repo}/check-runs/${id}`, { method: 'PATCH', headers: { ...headers(token), 'Content-Type': 'application/json' }, body: JSON.stringify(rest) })
      if (!res.ok) return { error: await why(res) }
      return { ok: true }
    },
  }
}

/** GitHub's "Details" link: the app's Pull requests view, opened at this check. */
export const liveDetailsUrl: DetailsUrlFn = (projectId, checkId) =>
  consolePageUrl(`fixes?view=prs&project=${encodeURIComponent(projectId)}#mushi-check-${checkId}`)
