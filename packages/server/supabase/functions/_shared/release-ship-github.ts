/**
 * FILE: packages/server/supabase/functions/_shared/release-ship-github.ts
 * PURPOSE: The GitHub reads behind release-train detection (release-ship.ts),
 *          with an injectable fetch, a per-run cache and a call budget, so one
 *          sweep never spends more than its share of the token's hourly quota.
 *
 * Reads, each memoized per run:
 *   - the repo's default branch;
 *   - PRs merged into it since a date (closed PRs, newest update first, ≤ 3 pages);
 *   - one PR (head commit, opened-at, title, body);
 *   - a PR's commits (≤ 3 pages of 100; GitHub lists at most 250);
 *   - a PR's added lines per file (≤ 3 pages of files);
 *   - what one commit, or a PR as a whole, changed (added and removed lines).
 * A read past the budget or under the quota floor answers null (unknown),
 * never "no match".
 */

import { addedLinesByFile, changedLinesByFile, type AddedLines, type ChangedLines, type MergedPrFacts } from './release-ship.ts'

const API = 'https://api.github.com'
const TIMEOUT_MS = 15_000
/** The media type that answers a file as its own text, not as base64 in JSON. */
const RAW = 'application/vnd.github.raw'
/** A larger file is not read (GitHub's JSON answer stops at the same size). */
const FILE_MAX_BYTES = 1_048_576
/** Stop reading when GitHub says fewer calls than this are left this hour. */
export const SHIP_GITHUB_FLOOR = 300

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface PullFacts {
  number: number
  state: 'open' | 'closed'
  merged: boolean
  headSha: string | null
  createdAt: string | null
  closedAt: string | null
  mergedAt: string | null
  title: string
  body: string | null
  url: string
  baseRef: string
  headRef: string | null
  /** The merge commit on the base branch, once merged. */
  mergeSha?: string | null
  /** Its head is another repo (a fork), or a fork that was deleted. Undefined when GitHub sent no repo facts. */
  fromFork?: boolean
}

interface PullCommit {
  sha: string
  message: string
  merge: boolean
}

export class ShipGithub {
  /** GitHub calls made so far this run. */
  calls = 0
  /** Lowest x-ratelimit-remaining seen. */
  remaining = Number.POSITIVE_INFINITY
  /** A read was not made because the budget was spent: what was looked for may still be there. */
  starved = false
  private memo = new Map<string, Promise<unknown>>()
  private refused = new Set<string>()

  constructor(private fetchImpl: FetchLike, private token: string, readonly budget = 60) {}

  /** The token's quota is low: a fresh budget would not help. */
  get low(): boolean {
    return this.remaining < SHIP_GITHUB_FLOOR
  }

  /** No more reads this run: the budget is spent or the quota is low. */
  get exhausted(): boolean {
    return this.calls >= this.budget || this.low
  }

  /** `text` = the body as it came, only for a file read raw (a folder is answered as JSON). */
  private async call(path: string, accept = 'application/vnd.github+json'): Promise<{ status: number; body: any; text?: string; refused?: boolean }> {
    if (this.exhausted) {
      this.starved = true
      return { status: 0, body: null }
    }
    this.calls++
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    try {
      const res = await this.fetchImpl(`${API}${path}`, {
        signal: ctrl.signal,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: accept,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'mushi-mushi-release-ship',
        },
      })
      const left = Number(res.headers.get('x-ratelimit-remaining'))
      if (res.headers.has('x-ratelimit-remaining') && Number.isFinite(left)) this.remaining = Math.min(this.remaining, left)
      const text = await res.text()
      if (res.status === 200 && (res.headers.get('content-type') ?? '').startsWith(RAW)) return { status: 200, body: null, text }
      let body: any = null
      try {
        body = text ? JSON.parse(text) : null
      } catch {
        body = null
      }
      // A used-up quota is a 403 too, and passes by itself.
      const limited = left === 0 && res.headers.has('x-ratelimit-remaining') || res.headers.has('retry-after') || /rate limit/i.test(String(body?.message ?? ''))
      return { status: res.status, body, refused: !limited && [401, 403, 404].includes(res.status) }
    } catch {
      return { status: 0, body: null }
    } finally {
      clearTimeout(timer)
    }
  }

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.memo.get(key)
    if (hit) return hit as Promise<T>
    const p = load()
    this.memo.set(key, p)
    return p
  }

  defaultBranch(repo: string): Promise<string | null> {
    return this.once(`repo:${repo}`, async () => {
      const r = await this.call(`/repos/${repo}`)
      return r.status === 200 && typeof r.body?.default_branch === 'string' ? r.body.default_branch : null
    })
  }

  pull(repo: string, n: number): Promise<PullFacts | null> {
    return this.once(`pull:${repo}#${n}`, async () => {
      const r = await this.call(`/repos/${repo}/pulls/${n}`)
      if (r.refused) this.refused.add(`${repo}#${n}`)
      return r.status === 200 ? toPullFacts(r.body) : null
    })
  }

  /** GitHub refused `pull()` for good: the repo moved, or this token may no longer read it. */
  pullRefused(repo: string, n: number): boolean {
    return this.refused.has(`${repo}#${n}`)
  }

  /** PRs merged into `base` since `sinceIso`, newest update first; null when GitHub could not be read. */
  mergedInto(repo: string, base: string, sinceIso: string, maxPages = 3): Promise<MergedPrFacts[] | null> {
    return this.once(`merged:${repo}:${base}:${sinceIso.slice(0, 13)}`, async () => {
      const since = Date.parse(sinceIso)
      const out: MergedPrFacts[] = []
      for (let page = 1; page <= maxPages; page++) {
        const r = await this.call(`/repos/${repo}/pulls?state=closed&base=${encodeURIComponent(base)}&sort=updated&direction=desc&per_page=100&page=${page}`)
        if (r.status !== 200 || !Array.isArray(r.body)) return page === 1 ? null : out
        for (const raw of r.body) {
          const p = toPullFacts(raw)
          if (p && p.mergedAt && Date.parse(p.mergedAt) >= since) out.push(toMerged(p))
        }
        const last = r.body[r.body.length - 1]
        if (r.body.length < 100 || (typeof last?.updated_at === 'string' && Date.parse(last.updated_at) < since)) break
      }
      return out
    })
  }

  /** Open PRs, most recently updated first (one page of 100); null when GitHub could not be read. */
  openPulls(repo: string): Promise<PullFacts[] | null> {
    return this.once(`open:${repo}`, async () => {
      const r = await this.call(`/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=100`)
      if (r.status !== 200 || !Array.isArray(r.body)) return null
      return r.body.map(toPullFacts).filter((p: PullFacts | null): p is PullFacts => !!p)
    })
  }

  /**
   * The commit SHAs read of a PR; null when none was. The list may be cut short: release detection
   * (fix-release-ship.ts) looks for one SHA in it, so a missing page only means "not found yet".
   */
  async commitShas(repo: string, n: number, maxPages = 3): Promise<string[] | null> {
    return (await this.commitList(repo, n, maxPages))?.commits.map((c) => c.sha) ?? null
  }

  /** A PR's commits, oldest first, with their messages; `merge` = it joins two branches. Null when any page was not read. */
  async commits(repo: string, n: number, maxPages = 3): Promise<PullCommit[] | null> {
    const list = await this.commitList(repo, n, maxPages)
    return list?.whole ? list.commits : null
  }

  private commitList(repo: string, n: number, maxPages: number): Promise<{ commits: PullCommit[]; whole: boolean } | null> {
    return this.once(`commits:${repo}#${n}`, async () => {
      const out: PullCommit[] = []
      for (let page = 1; page <= maxPages; page++) {
        const r = await this.call(`/repos/${repo}/pulls/${n}/commits?per_page=100&page=${page}`)
        if (r.status !== 200 || !Array.isArray(r.body)) return page === 1 ? null : { commits: out, whole: false }
        for (const c of r.body) if (typeof c?.sha === 'string') out.push({ sha: c.sha, message: typeof c.commit?.message === 'string' ? c.commit.message : '', merge: Array.isArray(c.parents) && c.parents.length > 1 })
        if (r.body.length < 100) break
      }
      return { commits: out, whole: true }
    })
  }

  /** A file's text at a commit (up to 1 MB); null when it is gone, too big or not read. */
  fileAt(repo: string, path: string, ref: string): Promise<string | null> {
    return this.once(`file:${repo}@${ref}:${path}`, async () => {
      const r = await this.call(`/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`, RAW)
      if (r.text === undefined || r.text.length > FILE_MAX_BYTES) return null
      // A character is at most 3 bytes, so only a text near the limit is measured.
      return r.text.length * 3 > FILE_MAX_BYTES && new TextEncoder().encode(r.text).length > FILE_MAX_BYTES ? null : r.text
    })
  }

  /** A PR's conversation comments with their author's role (one page of 100, newest last); null when not read. */
  comments(repo: string, n: number): Promise<Array<{ body: string; author_association: string }> | null> {
    return this.once(`comments:${repo}#${n}`, async () => {
      const r = await this.call(`/repos/${repo}/issues/${n}/comments?per_page=100`)
      if (r.status !== 200 || !Array.isArray(r.body)) return null
      return (r.body as Array<{ body?: unknown; author_association?: unknown } | null>).map((c) => ({
        body: typeof c?.body === 'string' ? c.body : '',
        author_association: typeof c?.author_association === 'string' ? c.author_association : '',
      }))
    })
  }

  /** What one commit changed; null when not read. */
  commitChanges(repo: string, sha: string): Promise<ChangedLines | null> {
    return this.once(`commit:${repo}@${sha}`, async () => {
      const r = await this.call(`/repos/${repo}/commits/${sha}`)
      return r.status === 200 && Array.isArray(r.body?.files) ? changedLinesByFile(r.body.files) : null
    })
  }

  /** What a PR changes as a whole (its final diff); null when any page was not read. */
  pullChanges(repo: string, n: number, maxPages = 30): Promise<ChangedLines | null> {
    return this.once(`changes:${repo}#${n}`, async () => {
      const files: Array<{ filename: string; patch?: string | null; changes?: number }> = []
      for (let page = 1; page <= maxPages; page++) {
        const r = await this.call(`/repos/${repo}/pulls/${n}/files?per_page=100&page=${page}`)
        if (r.status !== 200 || !Array.isArray(r.body)) return null
        files.push(...r.body)
        if (r.body.length < 100) break
      }
      return changedLinesByFile(files)
    })
  }

  /** A PR's added lines per file; null when not read. */
  addedLines(repo: string, n: number, maxPages = 3): Promise<AddedLines | null> {
    return this.once(`files:${repo}#${n}`, async () => {
      const files: Array<{ filename: string; patch: string | null }> = []
      for (let page = 1; page <= maxPages; page++) {
        const r = await this.call(`/repos/${repo}/pulls/${n}/files?per_page=100&page=${page}`)
        if (r.status !== 200 || !Array.isArray(r.body)) return page === 1 ? null : addedLinesByFile(files)
        for (const f of r.body) if (typeof f?.filename === 'string') files.push({ filename: f.filename, patch: typeof f.patch === 'string' ? f.patch : null })
        if (r.body.length < 100) break
      }
      return addedLinesByFile(files)
    })
  }
}

/** One GitHub pull request payload (REST or webhook) as PullFacts; null when it is not one. */
export function toPullFacts(p: any): PullFacts | null {
  if (!p || typeof p.number !== 'number') return null
  return {
    number: p.number,
    state: p.state === 'open' ? 'open' : 'closed',
    merged: !!p.merged_at || p.merged === true,
    headSha: typeof p.head?.sha === 'string' ? p.head.sha : null,
    createdAt: typeof p.created_at === 'string' ? p.created_at : null,
    closedAt: typeof p.closed_at === 'string' ? p.closed_at : null,
    mergedAt: typeof p.merged_at === 'string' ? p.merged_at : null,
    title: typeof p.title === 'string' ? p.title : '',
    body: typeof p.body === 'string' ? p.body : null,
    url: typeof p.html_url === 'string' ? p.html_url : '',
    baseRef: typeof p.base?.ref === 'string' ? p.base.ref : '',
    headRef: typeof p.head?.ref === 'string' ? p.head.ref : null,
    mergeSha: typeof p.merge_commit_sha === 'string' ? p.merge_commit_sha : null,
    ...forkOf(p),
  }
}

/** GitHub sends head.repo (null once a fork is deleted) and base.repo on every pull; fixtures may send neither. */
function forkOf(p: any): { fromFork?: boolean } {
  if (!p.head || !('repo' in p.head)) return {}
  if (!p.head.repo) return { fromFork: true }
  const head = typeof p.head.repo.full_name === 'string' ? p.head.repo.full_name.toLowerCase() : null
  const base = typeof p.base?.repo?.full_name === 'string' ? p.base.repo.full_name.toLowerCase() : null
  // A head repo we cannot compare is not proof of the same repo.
  return { fromFork: !head || !base || head !== base }
}

export function toMerged(p: PullFacts): MergedPrFacts {
  return { number: p.number, title: p.title, body: p.body, url: p.url, mergedAt: p.mergedAt, baseRef: p.baseRef, headRef: p.headRef, mergeSha: p.mergeSha ?? null, ...(p.fromFork === undefined ? {} : { fromFork: p.fromFork }) }
}
