/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-link-db.ts
 * PURPOSE: "Is this upkeep?" (ADR 0161), asked of the database.
 *
 * The answer comes from the run itself, never from a branch name, a label or a text on GitHub, which anybody with
 * access to the repository can write: the fix of an upkeep run, and its report, have the id of the run
 * (upkeep-end.ts).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { UPKEEP_AGENT, UPKEEP_MOVED_ON, UPKEEP_NAME_COMMIT, UPKEEP_REPORT_SOURCE, UPKEEP_UNREAD_NOW } from './upkeep-link.ts'

/** A database from before the upkeep tables: it holds no upkeep run. */
const NOT_THERE = new Set(['42703', '42P01', 'PGRST204', 'PGRST205'])

type Answer = { error: { code?: string; message: string } | null }

/** Asks once more before a read counts as failed, and then says so in the log. */
export async function askTwice<R extends Answer>(what: string, read: () => PromiseLike<R>): Promise<R> {
  const first = await read()
  if (!first.error || NOT_THERE.has(first.error.code ?? '')) return first
  const second = await read()
  if (second.error) log.warn('read failed twice', { what, err: errorForLog(second.error) })
  return second
}

/**
 * The upkeep among fixes whose agent is known. It asks only about the ones that call themselves upkeep, so an app
 * without upkeep costs no read here and never waits for one. What cannot be read counts as upkeep and is in `unread`.
 */
export async function upkeepAmongFixes(db: Pick<SupabaseClient, 'from'>, fixes: ReadonlyArray<{ id: string; agent?: string | null }>): Promise<{ upkeep: Set<string>; unread: Set<string> }> {
  const named = fixes.filter((f) => f.agent === UPKEEP_AGENT).map((f) => f.id)
  const known = named.length ? await upkeepAmong(db, named) : new Set<string>()
  return known ? { upkeep: known, unread: new Set() } : { upkeep: new Set(named), unread: new Set(named) }
}

/** The ones among these fixes (or reports) that belong to an upkeep run. Null: it could not be read. */
export async function upkeepAmong(db: Pick<SupabaseClient, 'from'>, ids: readonly string[]): Promise<Set<string> | null> {
  const all = [...new Set(ids)]
  const out = new Set<string>()
  for (let i = 0; i < all.length; i += 100) {
    const { data, error } = await askTwice('upkeep runs', () => db.from('skill_runs').select('id').eq('kind', 'upkeep').in('id', all.slice(i, i + 100)))
    if (error) return NOT_THERE.has(error.code) ? out : null
    for (const r of (data ?? []) as Array<{ id: string }>) out.add(r.id)
  }
  return out
}

/** The commit each of these runs proved and opened its pull request with. Null: it could not be read for all of them. */
export async function provenCommits(db: Pick<SupabaseClient, 'from'>, runIds: readonly string[]): Promise<Map<string, string> | null> {
  if (!runIds.length) return new Map()
  const { data, error } = await askTwice('proven commits of upkeep', () => db.from('skill_runs').select('id, head_sha').eq('kind', 'upkeep').in('id', [...runIds]))
  const out = new Map(((data ?? []) as Array<{ id: string; head_sha: string | null }>).flatMap((r) => (r.head_sha ? [[r.id, r.head_sha] as const] : [])))
  return error || runIds.some((id) => !out.has(id)) ? null : out
}

/**
 * For each upkeep fix, why a person cannot send it on with the commit their page showed; the ones that are fine are
 * left out. The commit is the one on the fix's row in the queue, before the first look the one the run proved.
 */
export async function wrongUpkeepCommits(db: Pick<SupabaseClient, 'from'>, fixIds: readonly string[], shown: Readonly<Record<string, unknown>>): Promise<Map<string, string>> {
  if (!fixIds.length) return new Map()
  const { data, error } = await askTwice('commits of upkeep in the queue', () => db.from('fix_merge_queue').select('fix_attempt_id, head_sha').in('fix_attempt_id', [...fixIds]))
  const now = new Map(((data ?? []) as Array<{ fix_attempt_id: string; head_sha: string | null }>).flatMap((r) => (r.head_sha ? [[r.fix_attempt_id, r.head_sha] as const] : [])))
  const why = async (id: string): Promise<string | null> => {
    if (typeof shown[id] !== 'string') return UPKEEP_NAME_COMMIT
    const commit = error ? undefined : (now.get(id) ?? (await provenCommits(db, [id]))?.get(id))
    return !commit ? UPKEEP_UNREAD_NOW : commit === shown[id] ? null : UPKEEP_MOVED_ON
  }
  const out = new Map<string, string>()
  for (const id of fixIds) {
    const no = await why(id)
    if (no) out.set(id, no)
  }
  return out
}

/**
 * The reports among these that belong to an upkeep run: no fix starts on them, whoever asks and in whatever way
 * (UPKEEP_NO_CHANGES). The run says it. Only while the runs cannot be read does the report itself say it, so that a
 * fix of a bug never waits for them.
 */
export async function upkeepReports(db: Pick<SupabaseClient, 'from'>, reportIds: readonly string[]): Promise<Set<string>> {
  if (!reportIds.length) return new Set()
  const known = await upkeepAmong(db, reportIds)
  if (known) return known
  const { data } = await askTwice('reports that say upkeep', () => db.from('reports').select('id, custom_metadata').in('id', [...reportIds]))
  return new Set(((data ?? []) as Array<{ id: string; custom_metadata: { source?: unknown } | null }>).filter((r) => r.custom_metadata?.source === UPKEEP_REPORT_SOURCE).map((r) => r.id))
}

/** Whether an agent may not work on this fix: it is upkeep, or it is another fix on the report of an upkeep run. */
export async function noAgentForUpkeep(db: SupabaseClient, fix: { id: string; agent: string | null }, reportIds: readonly string[]): Promise<boolean> {
  return (await isUpkeepFix(db, fix)) || (await upkeepReports(db, reportIds)).size > 0
}

/**
 * For the bookkeeping after a merge or a close, when nothing is decided any more. Every other fix costs no read here;
 * a link that could not be read counts as upkeep.
 */
export async function isUpkeepFix(db: SupabaseClient, fix: { id: string; agent: string | null }): Promise<boolean> {
  return fix.agent === UPKEEP_AGENT && (await upkeepAmong(db, [fix.id]))?.size !== 0
}

/** The same for a fix known by its id alone: one read more. */
export async function isUpkeepFixId(db: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await askTwice('agent of a fix', () => db.from('fix_attempts').select('agent').eq('id', id).maybeSingle())
  return error ? true : isUpkeepFix(db, { id, agent: (data as { agent: string | null } | null)?.agent ?? null })
}

/**
 * Open fixes without the upkeep among them, for the limits that hold new fixes back: upkeep never takes a fix's
 * place. No read unless one of them says it is upkeep; what cannot be confirmed stays in and counts.
 */
export async function withoutUpkeep<T extends { id?: string | null; agent?: string | null }>(db: Pick<SupabaseClient, 'from'>, fixes: readonly T[]): Promise<T[]> {
  const named = fixes.filter((f) => f.agent === UPKEEP_AGENT && f.id).map((f) => f.id as string)
  const upkeep = named.length ? await upkeepAmong(db, named) : null
  return fixes.filter((f) => !f.id || !upkeep?.has(f.id))
}
