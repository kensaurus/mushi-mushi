/**
 * FILE: packages/server/supabase/functions/_shared/github-blobs.ts
 * PURPOSE: Read many files of a repo in one GitHub request.
 *
 * The contents API answers one file per call: 300 files cost 300 of the 5,000
 * calls an hour that fixes and checks share. One GraphQL query brings 50 blobs
 * for one point. Whatever the query cannot give (binary or cut text, a refused
 * query) is read file by file, as before.
 *
 * Pure: `fetch` is injected and there are no Deno globals.
 */
import type { FetchLike } from './github-branch.ts'
import { MAX_INDEXED_FILE_BYTES } from './index-coverage.ts'

/** A file as the tree lists it. `sha` is its blob id; null when a cut tree does not list the file. */
export interface TreeFile {
  path: string
  sha: string | null
  size?: number
}

export type BlobRead = { path: string; sha: string | null } & (
  | { text: string }
  /** Gone, empty or over the size limit: it can never be indexed. */
  | { skip: 'unstorable' }
  /** Transient; a later run reads it again. */
  | { skip: 'error'; detail: string }
)

/** Reads stop when GitHub has fewer calls left this hour: fixes and checks use the same allowance. */
export const GITHUB_CALLS_KEPT = 2_000
const BLOBS_PER_QUERY = 50
const BYTES_PER_QUERY = 1_000_000
const TIMEOUT_MS = 30_000

function init(token: string, accept: string): RequestInit {
  return {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'mushi-mushi/1.0',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }
}

/**
 * Percent-encode each path segment on its own: `encodeURIComponent` on the
 * whole path would turn every `/` into `%2F` and answer 404 for each file in
 * a folder.
 */
export function encodeRepoPath(path: string): string {
  return path.split('/').filter((s) => s.length > 0).map(encodeURIComponent).join('/')
}

function remainingOf(res: Response): number | null {
  const v = res.headers.get('x-ratelimit-remaining')
  return v !== null && Number.isFinite(Number(v)) ? Number(v) : null
}

function lower(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.min(a, b)
}

/**
 * Calls left this hour, the lower of GitHub's two allowances (single reads and
 * queries). Asking is free. Null when GitHub does not say.
 */
export async function githubCallsLeft(token: string, fetchImpl: FetchLike = fetch): Promise<number | null> {
  try {
    const res = await fetchImpl('https://api.github.com/rate_limit', init(token, 'application/vnd.github+json'))
    if (!res.ok) return null
    const body = (await res.json()) as { resources?: Record<string, { remaining?: unknown }> }
    const left = (k: string) => {
      const n = body.resources?.[k]?.remaining
      return typeof n === 'number' ? n : null
    }
    return lower(left('core'), left('graphql'))
  } catch {
    return null
  }
}

/** One file's text at `ref`, through the contents API. */
export async function readRepoFile(
  opts: { token: string; owner: string; repo: string; ref: string; fetchImpl?: FetchLike },
  file: TreeFile,
): Promise<{ read: BlobRead; remaining: number | null }> {
  const { path, sha } = file
  let res: Response
  try {
    res = await (opts.fetchImpl ?? fetch)(
      `https://api.github.com/repos/${opts.owner}/${opts.repo}/contents/${encodeRepoPath(path)}?ref=${encodeURIComponent(opts.ref)}`,
      init(opts.token, 'application/vnd.github.raw'),
    )
  } catch (err) {
    const detail = `contents fetch failed for ${path}: ${err instanceof Error ? err.message : String(err)}`
    return { read: { path, sha, skip: 'error', detail }, remaining: null }
  }
  const remaining = remainingOf(res)
  // A 404 too: the tree lists the file, so it means that the token lost access,
  // not that the file is gone. Only a complete tree says that.
  if (!res.ok) {
    await res.body?.cancel()
    return { read: { path, sha, skip: 'error', detail: `contents fetch ${res.status} for ${path}` }, remaining }
  }
  return { read: withText(path, sha, await res.text()), remaining }
}

function withText(path: string, sha: string | null, raw: string): BlobRead {
  // `Response.text()` drops a byte order mark, a query's JSON keeps it: the same file must hash the same.
  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
  if (text.length === 0 || text.length > MAX_INDEXED_FILE_BYTES) return { path, sha, skip: 'unstorable' }
  return { path, sha, text }
}

/** Files one query may carry: at most 50, and about 1 MB of text. */
export function blobGroups(files: readonly TreeFile[], maxBytes = BYTES_PER_QUERY): TreeFile[][] {
  const out: TreeFile[][] = []
  let group: TreeFile[] = []
  let bytes = 0
  for (const f of files) {
    const size = f.size ?? 20_000
    if (group.length > 0 && (group.length >= BLOBS_PER_QUERY || bytes + size > maxBytes)) {
      out.push(group)
      group = []
      bytes = 0
    }
    group.push(f)
    bytes += size
  }
  if (group.length > 0) out.push(group)
  return out
}

interface QueryBlob { oid?: string; isBinary?: boolean | null; isTruncated?: boolean; text?: string | null }

/**
 * Read one group of files at the commit `ref`, in the order given. A file is
 * asked for by its blob id, so the text is exactly the tree's version; a file
 * without one is asked for by path, and its blob id comes back with the text.
 */
export async function readRepoFiles(
  opts: { token: string; owner: string; repo: string; ref: string; fetchImpl?: FetchLike },
  files: readonly TreeFile[],
): Promise<{ reads: BlobRead[]; remaining: number | null }> {
  if (files.length === 0) return { reads: [], remaining: null }
  const fetchImpl = opts.fetchImpl ?? fetch
  let blobs: Record<string, QueryBlob | null> | null = null
  let remaining: number | null = null
  try {
    const fields = files.map((f, i) =>
      `f${i}: object(${f.sha ? `oid: ${JSON.stringify(f.sha)}` : `expression: ${JSON.stringify(`${opts.ref}:${f.path}`)}`}) ` +
      '{ ... on Blob { oid isBinary isTruncated text } }')
    const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields.join(' ')} } }`
    const res = await fetchImpl('https://api.github.com/graphql', {
      ...init(opts.token, 'application/vnd.github+json'),
      method: 'POST',
      body: JSON.stringify({ query, variables: { owner: opts.owner, name: opts.repo } }),
    })
    remaining = remainingOf(res)
    if (res.ok) {
      const body = (await res.json()) as { data?: { repository?: Record<string, QueryBlob | null> | null } }
      blobs = body.data?.repository ?? null
    } else {
      await res.body?.cancel()
    }
  } catch {
    blobs = null // Read one by one below.
  }

  const reads: BlobRead[] = []
  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    const b = blobs?.[`f${i}`]
    if (b && typeof b.text === 'string' && !b.isTruncated && !b.isBinary) {
      reads.push(withText(f.path, f.sha ?? b.oid ?? null, b.text))
      continue
    }
    const one = await readRepoFile(opts, f)
    remaining = lower(remaining, one.remaining)
    reads.push(one.read)
  }
  return { reads, remaining }
}
