/**
 * FILE: packages/server/supabase/functions/webhooks-github-indexer/repo-identity.ts
 * PURPOSE: Which repository a signed delivery is about, by GitHub's number of
 *          it and not by its name (ADR 0165). Runs once per delivery, before
 *          any handler looks up an app by name:
 *
 *          1. fills project_repos.github_repo_id where it is empty and both
 *             the name and the installation match;
 *          2. moves a renamed repository (move_renamed_repository), told by a
 *             `repository.renamed` delivery or by any delivery whose number is
 *             known under another name. A delivery can arrive late, so the name
 *             is always asked from GitHub, with the row's own installation;
 *          3. names the apps that bound this NAME to another repository, now or
 *             before a rename (`foreign`): somebody else took the old name, or it
 *             was deleted and made again. No handler may touch them. The former
 *             names count because merged pull requests keep their old address.
 *
 *          Only the GitHub App's route calls this. The route for repository
 *          webhooks (/v1/webhooks/github) is signed with a secret the app's own
 *          people know, so a number in it proves nothing.
 */

import { TWO_MORE_TRIES_MS, retryTransientRead } from '../_shared/error-codes.ts'
import { RepoLookupError, isRepoUrl, likeLiteral } from './repo-projects.ts'

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any }

interface BoundRow {
  id: string
  project_id: string
  repo_url: string
  github_repo_id: number | null
  github_app_installation_id: number | null
  reconnect_needed_at: string | null
}

type BoundRead = { data?: BoundRow[] | null; error: { message: string; code?: string | null } | null; status?: number }
const readBound = (run: () => PromiseLike<BoundRead>) => retryTransientRead(run, TWO_MORE_TRIES_MS)

export interface RepoDelivery {
  action?: string
  repository?: { id?: unknown; full_name?: unknown }
  installation?: { id?: unknown } | null
  changes?: { repository?: { name?: { from?: unknown } } }
}

export interface RepoScope {
  /** Apps that bound this name to another repository. */
  foreign: ReadonlySet<string>
  /** Apps whose repository moved to its new name just now. */
  moved: string[]
  /** A rename was seen and could not be taken over; the next delivery tries again. */
  failed: boolean
}

export interface RepoIdentityDeps {
  mintToken: (installationId: number) => Promise<string>
  fetchImpl?: typeof fetch
  log: { info(msg: string, ctx?: Record<string, unknown>): void; warn(msg: string, ctx?: Record<string, unknown>): void }
}

const COLUMNS = 'id, project_id, repo_url, github_repo_id, github_app_installation_id, reconnect_needed_at'
const NAME_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/
const NOTHING: RepoScope = { foreign: new Set(), moved: [], failed: false }

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)

/** The columns are not there yet: the functions were deployed before their migration. */
const columnsMissing = (err: { code?: string | null } | null) => err?.code === '42703' || err?.code === 'PGRST204'

/** The name of repository `id` as GitHub says it now; null when `name` does not lead to it. */
async function nameNow(deps: RepoIdentityDeps, installationId: number, name: string, id: number): Promise<string | null> {
  const token = await deps.mintToken(installationId)
  // GitHub forwards a former name to the repository, until somebody else takes it: the number decides.
  const res = await (deps.fetchImpl ?? fetch)(`https://api.github.com/repos/${name}`, {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'mushi-mushi' },
    signal: AbortSignal.timeout(4_000),
  })
  if (!res.ok) return null
  const body = (await res.json()) as { id?: unknown; full_name?: unknown }
  return body.id === id && typeof body.full_name === 'string' && NAME_RE.test(body.full_name) ? body.full_name : null
}

/** See the file header. Throws RepoLookupError when the bindings cannot be read: then nobody knows whose delivery it is. */
export async function settleRepository(db: Db, event: string, payload: RepoDelivery, deps: RepoIdentityDeps): Promise<RepoScope> {
  const name = typeof payload.repository?.full_name === 'string' ? payload.repository.full_name : ''
  if (!NAME_RE.test(name)) return NOTHING
  const id = positive(payload.repository?.id)
  const installationId = positive(payload.installation?.id)
  const from = event === 'repository' && payload.action === 'renamed' ? payload.changes?.repository?.name?.from : null
  const oldName = typeof from === 'string' && NAME_RE.test(`${name.split('/')[0]}/${from}`) ? `${name.split('/')[0]}/${from}` : null

  const named = (repo: string) => readBound(() => db.from('project_repos').select(COLUMNS).ilike('repo_url', `%github.com/${likeLiteral(repo)}%`))
  const reads = await Promise.all([
    named(name),
    id ? readBound(() => db.from('project_repos').select(COLUMNS).eq('github_repo_id', id)) : null,
    oldName ? named(oldName) : null,
    readBound(() => db.from('project_repos').select(COLUMNS).contains('former_names', [name.toLowerCase()])),
  ])
  for (const read of reads) {
    if (!read?.error) continue
    if (columnsMissing(read.error)) return NOTHING
    throw new RepoLookupError('repository number lookup failed', read.error)
  }
  const rowsOf = (i: number) => reads[i]?.data ?? []
  const byName = rowsOf(0).filter((r) => isRepoUrl(r.repo_url, name))
  const byId = rowsOf(1)

  const own = new Set(byId.map((r) => r.project_id))
  for (const r of byName) if (r.github_repo_id == null) own.add(r.project_id)
  const foreign = new Set([...byName, ...rowsOf(3)].filter((r) => r.github_repo_id != null && r.github_repo_id !== id && !own.has(r.project_id)).map((r) => r.project_id))
  if (!id || !installationId) return { foreign, moved: [], failed: false }

  const mine = (r: BoundRow) => r.github_app_installation_id === installationId
  const patch = async (rows: BoundRow[], values: Record<string, unknown>, column: 'github_repo_id' | null) => {
    if (rows.length === 0) return
    let q = db.from('project_repos').update(values).in('id', rows.map((r) => r.id))
    // Only into an empty field, and only while the row still belongs to this installation.
    if (column) q = q.is(column, null).eq('github_app_installation_id', installationId)
    const { error } = await q
    if (error) deps.log.warn('repository number: a row was not updated', { repo: name, error: error.message })
  }
  await patch(byName.filter((r) => r.github_repo_id == null && mine(r)), { github_repo_id: id }, 'github_repo_id')
  await patch(byId.filter((r) => mine(r) && r.reconnect_needed_at), { reconnect_needed_at: null }, null)
  // The repository now delivers under another installation (another account, or the App was installed again), or
  // this installation delivers another repository under the name. A person connects it again: taking the new
  // installation from a delivery would hand this app a key to somebody else's account.
  await patch(
    [
      ...byId.filter((r) => r.github_app_installation_id != null && !mine(r)),
      ...byName.filter((r) => r.github_repo_id != null && r.github_repo_id !== id && mine(r)),
    ].filter((r) => !r.reconnect_needed_at),
    { reconnect_needed_at: new Date().toISOString() },
    null,
  )

  const url = `https://github.com/${name}`
  // The app already has the new name in another row: the move is done, or a person added it by hand.
  const under = (r: BoundRow) => [...byId, ...byName].some((o) => o.id !== r.id && o.project_id === r.project_id && o.github_repo_id === id && isRepoUrl(o.repo_url, name))
  const stale = [
    ...byId.filter((r) => mine(r) && r.repo_url !== url && !under(r)),
    ...(oldName ? rowsOf(2).filter((r) => mine(r) && r.github_repo_id == null && isRepoUrl(r.repo_url, oldName)) : []),
  ]
  if (stale.length === 0) return { foreign, moved: [], failed: false }
  try {
    const now = await nameNow(deps, installationId, name, id)
    if (!now) {
      deps.log.warn('repository rename not confirmed by GitHub', { repo: name })
      return { foreign, moved: [], failed: true }
    }
    // A delivery from before the rename: the rows already have the name GitHub gives.
    if (stale.every((r) => r.repo_url === `https://github.com/${now}`)) return { foreign, moved: [], failed: false }
    const { data, error } = await db.rpc('move_renamed_repository', {
      p_github_repo_id: id,
      p_installation_id: installationId,
      p_old: oldName,
      p_new: now,
    })
    if (error) throw new Error(error.message)
    const moved = ((data ?? []) as Array<{ moved_project_id: string }>).map((r) => r.moved_project_id)
    if (moved.length > 0) deps.log.info('repository renamed', { repo: now, apps: moved.length })
    return { foreign, moved, failed: false }
  } catch (err) {
    deps.log.warn('repository rename not taken over', { repo: name, error: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200) })
    return { foreign, moved: [], failed: true }
  }
}
