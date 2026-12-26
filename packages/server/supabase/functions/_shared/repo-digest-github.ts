/** The repo digest's GitHub reads: a ref to its commit SHA, the tree at that SHA, and the picked files' text. */

import { lookupGithubDefaultBranch, type FetchLike } from './github-branch.ts'

const FETCH_CONCURRENCY = 6
const FILE_TIMEOUT_MS = 10_000
const DEFAULT_DEADLINE_MS = 60_000

export interface RepoTreeEntry {
  path: string
  /** Blob size in bytes, from the git tree. */
  size: number
}

/** `null` content = the fetch failed or timed out. */
export type FetchedContent = string | null | { binary: true }

// ── GitHub I/O ───────────────────────────────────────────────────────────────

function ghHeaders(token: string, accept = 'application/vnd.github+json'): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'mushi-mushi/1.0',
  }
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

export class RepoDigestError extends Error {
  constructor(readonly code: 'REF_NOT_FOUND' | 'TREE_FETCH_FAILED' | 'REPO_NOT_ACCESSIBLE', message: string) {
    super(message)
    this.name = 'RepoDigestError'
  }
}

/** Resolve a branch, tag or SHA to a full commit SHA. No ref = the repo's GitHub default branch. */
export async function resolveCommitSha(opts: {
  token: string
  owner: string
  repo: string
  ref?: string | null
  fetchImpl?: FetchLike
}): Promise<{ sha: string; ref: string }> {
  const fetchImpl = opts.fetchImpl ?? fetch
  let ref = opts.ref?.trim() || ''
  if (!ref) {
    const lookup = await lookupGithubDefaultBranch(opts.token, opts.owner, opts.repo, fetchImpl)
    if (!lookup.ok) {
      throw new RepoDigestError(
        'REPO_NOT_ACCESSIBLE',
        `Could not read ${opts.owner}/${opts.repo} on GitHub (status ${lookup.status}). Check the GitHub connection.`,
      )
    }
    ref = lookup.branch
  }
  const res = await fetchImpl(
    `https://api.github.com/repos/${opts.owner}/${opts.repo}/commits/${encodeURIComponent(ref)}`,
    { headers: ghHeaders(opts.token, 'application/vnd.github.sha'), signal: AbortSignal.timeout(8_000) },
  )
  if (!res.ok) throw new RepoDigestError('REF_NOT_FOUND', `GitHub has no commit for '${ref}' (status ${res.status}).`)
  const sha = (await res.text()).trim()
  if (!/^[0-9a-f]{40}$/i.test(sha)) throw new RepoDigestError('REF_NOT_FOUND', `GitHub returned no commit SHA for '${ref}'.`)
  return { sha: sha.toLowerCase(), ref }
}

/** The recursive tree at a commit: blob paths and sizes. */
export async function fetchTreeAtSha(opts: {
  token: string
  owner: string
  repo: string
  sha: string
  fetchImpl?: FetchLike
}): Promise<{ entries: RepoTreeEntry[]; truncated: boolean }> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const res = await fetchImpl(
    `https://api.github.com/repos/${opts.owner}/${opts.repo}/git/trees/${opts.sha}?recursive=1`,
    { headers: ghHeaders(opts.token), signal: AbortSignal.timeout(30_000) },
  )
  if (!res.ok) throw new RepoDigestError('TREE_FETCH_FAILED', `tree fetch ${res.status} at ${opts.sha.slice(0, 7)}`)
  const body = (await res.json()) as { tree?: Array<{ path?: string; type?: string; size?: number }>; truncated?: boolean }
  const entries: RepoTreeEntry[] = []
  for (const t of body.tree ?? []) {
    if (t.type === 'blob' && typeof t.path === 'string') entries.push({ path: t.path, size: typeof t.size === 'number' ? t.size : 0 })
  }
  return { entries, truncated: body.truncated === true }
}

function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000)
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true
  return false
}

/** Fetch the planned files' raw text, a few at a time, inside a wall-clock deadline. */
export async function fetchDigestContents(opts: {
  token: string
  owner: string
  repo: string
  sha: string
  paths: readonly string[]
  fetchImpl?: FetchLike
  deadlineMs?: number
}): Promise<Map<string, FetchedContent>> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const deadline = Date.now() + (opts.deadlineMs ?? DEFAULT_DEADLINE_MS)
  const out = new Map<string, FetchedContent>()
  let next = 0
  const worker = async () => {
    while (next < opts.paths.length) {
      const path = opts.paths[next++]
      if (Date.now() >= deadline) { out.set(path, null); continue }
      try {
        const res = await fetchImpl(
          `https://api.github.com/repos/${opts.owner}/${opts.repo}/contents/${encodePath(path)}?ref=${opts.sha}`,
          { headers: ghHeaders(opts.token, 'application/vnd.github.raw'), signal: AbortSignal.timeout(FILE_TIMEOUT_MS) },
        )
        if (!res.ok) { out.set(path, null); continue }
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (looksBinary(bytes)) { out.set(path, { binary: true }); continue }
        try {
          out.set(path, new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        } catch {
          out.set(path, { binary: true })
        }
      } catch {
        out.set(path, null)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, opts.paths.length) }, worker))
  return out
}
