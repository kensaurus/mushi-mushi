/**
 * FILE: packages/server/supabase/functions/_shared/shipped-bugs.ts
 * PURPOSE: The bugs whose fix shipped in the last 30 days: how many are live and not confirmed, how many are
 *          confirmed, how many came back. One set of reads and one rule, used by promise health
 *          (promise-health-db.ts, Home's Live and Confirmed) and by `home?view=needs` (the line with the
 *          four steps on every other page, ADR 0176), so the two can never show different numbers.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { confirmedBy } from './assessment.ts'
import { readLookedAgain, type LookedAgain } from './looked-again.ts'
import type { HealthRepairRow, PromiseHealthInputs } from './promise-health.ts'
import { UPKEEP_REPORT_SOURCE } from './upkeep-link.ts'

const DAY_MS = 86_400_000
const REPAIR_DAYS = 30
const ID_CHUNK = 100

/** What says who confirmed a `verified` report (assessment.ts confirmedBy). */
const PROOF_COLUMNS = 'verified_at, resolution_kind:custom_metadata->resolution->>kind, resolution_at:custom_metadata->resolution->>at'
type Proof = Parameters<typeof confirmedBy>[0]

type Shipped = Pick<PromiseHealthInputs, 'repair' | 'repairWindowDays' | 'verifiedAt' | 'quietOnly' | 'lookedAgain' | 'shippedFromCode'>

function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

async function readRepair(db: SupabaseClient, projectId: string, since: string): Promise<{ rows: HealthRepairRow[]; fromCode: { live: HealthRepairRow[]; confirmed: number; quiet: number } } | null> {
  const { data, error } = await db
    .from('report_repair')
    .select('report_id, initiator, path, visibility, repaired_at, shipped_at, live_at, told_fixed_at')
    .eq('project_id', projectId)
    .or(`repaired_at.gte.${since},told_fixed_at.gte.${since}`)
    .limit(5000)
  if (error) return null
  const rows = (data ?? []) as HealthRepairRow[]
  // A finding worked out from code is in no promise's count (ADR 0143): nobody ran into it, so fixing it
  // repairs nobody's experience. The same goes for upkeep. Unreadable: nothing is counted rather than counting it.
  const inferred = new Set<string>()
  const fromCode = new Map<string, string>()
  const quiet = new Set<string>()
  const ids = [...new Set(rows.map((r) => r.report_id).filter((v): v is string => !!v))]
  for (const part of chunk(ids, ID_CHUNK)) {
    const { data: found, error: readError } = await db.from('reports').select(`id, status, known_by, ${PROOF_COLUMNS}`).in('id', part).or(`known_by.eq.inferred,custom_metadata->>source.eq.${UPKEEP_REPORT_SOURCE}`)
    if (readError) return null
    for (const r of (found ?? []) as unknown as Array<{ id: string; status?: string; known_by?: string | null } & Proof>) {
      inferred.add(r.id)
      if (r.known_by === 'inferred' && r.status) fromCode.set(r.id, r.status)
      if (confirmedBy(r) === 'signal') quiet.add(r.id)
    }
  }
  // Their shipped fixes, for Home only: a finding that was reopened or closed otherwise is in neither number.
  const shipped = rows.filter((r) => r.report_id && r.shipped_at && Date.parse(r.shipped_at) >= Date.parse(since) && (r.path === 'agent_fix' || r.path === 'owner_fix'))
  const withStatus = (...of: string[]) => shipped.filter((r) => of.includes(fromCode.get(r.report_id!) ?? ''))
  return {
    rows: rows.filter((r) => !r.report_id || !inferred.has(r.report_id)),
    fromCode: { live: withStatus('fixed', 'resolved'), confirmed: withStatus('verified').length, quiet: withStatus('verified').filter((r) => quiet.has(r.report_id!)).length },
  }
}

/**
 * ADR 0139: the shipped reports a person or a re-check confirmed, by their status now (`verified`; a
 * reopen moves it off). Live 2026-12-16: `reports.verified_at` was never written (the team's and the
 * re-checks' routes set the status only), so a time read counted 0 of 74. Value: verified_at when the
 * reporter's own route wrote it, else ''. `quiet`: confirmed only because the error stayed away.
 */
async function readVerifiedAt(db: SupabaseClient, repair: readonly HealthRepairRow[]): Promise<{ at: Map<string, string>; quiet: Set<string> } | null> {
  const ids = [...new Set(repair.filter((r) => r.report_id && r.shipped_at).map((r) => r.report_id as string))]
  const at = new Map<string, string>()
  const quiet = new Set<string>()
  for (const part of chunk(ids, ID_CHUNK)) {
    const { data, error } = await db.from('reports').select(`id, ${PROOF_COLUMNS}`).in('id', part).eq('status', 'verified')
    if (error) return null
    for (const r of (data ?? []) as unknown as Array<{ id: string } & Proof>) {
      at.set(r.id, r.verified_at ?? '')
      if (confirmedBy(r) === 'signal') quiet.add(r.id)
    }
  }
  return { at, quiet }
}

/** The shipped, live fixes nobody confirmed, and what looked at each again since (looked-again.ts). */
async function readUnconfirmed(db: SupabaseClient, projectId: string, repair: readonly HealthRepairRow[], verified: ReadonlyMap<string, string>): Promise<Map<string, LookedAgain>> {
  const live = new Map<string, string>()
  for (const r of repair) if (r.report_id && r.shipped_at && r.live_at && !verified.has(r.report_id)) live.set(r.report_id, r.live_at)
  return live.size > 0 ? await readLookedAgain(db, projectId, live) : new Map()
}

/** Every read fails on its own: what could not be read is null, and no number is made from a part. */
export async function readShipped(db: SupabaseClient, projectId: string, now: Date): Promise<Shipped> {
  const safe = <T>(p: Promise<T>) => p.catch(() => null)
  const read = await safe(readRepair(db, projectId, new Date(now.getTime() - REPAIR_DAYS * DAY_MS).toISOString()))
  const repair = read?.rows ?? null
  const verified = repair ? await safe(readVerifiedAt(db, repair)) : null
  const verifiedAt = verified?.at ?? null
  const codeLive = read?.fromCode.live ?? []
  // One rule for "came back": a finding from code that was seen again after its fix is not live either.
  // If one of the two reads fails, both are left out: Home then says it could not count, never a part.
  const [again, codeAgain] = await Promise.all([
    repair && verifiedAt ? safe(readUnconfirmed(db, projectId, repair, verifiedAt)) : null,
    safe(readUnconfirmed(db, projectId, codeLive, new Map())),
  ])
  return {
    repair,
    repairWindowDays: REPAIR_DAYS,
    verifiedAt,
    quietOnly: verified?.quiet ?? null,
    lookedAgain: codeAgain ? again : null,
    shippedFromCode: read && codeAgain ? { live: codeLive.filter((r) => codeAgain.get(r.report_id!) !== 'came_back').length, confirmed: read.fromCode.confirmed, quiet: read.fromCode.quiet } : null,
  }
}

export function inWindow(at: string | null, days: number, now: number): boolean {
  if (!at) return false
  const t = Date.parse(at)
  return Number.isFinite(t) && now - t <= days * DAY_MS
}

/**
 * The shipped fixes nobody confirmed (looked-again.ts): the problem `came_back`, something looked and
 * did `not_seen` it, or it had `no_chance` yet (`asked` of those wait for the reporter's answer).
 * Empty when the second look was not read: never a guess at which is which.
 */
function unconfirmedSplit(rows: readonly HealthRepairRow[], again: ReadonlyMap<string, LookedAgain> | null | undefined): Record<string, number> {
  if (!again) return {}
  const count = (seen: LookedAgain | undefined) => rows.filter((r) => again.get(r.report_id!) === seen).length
  return { came_back: count('came_back'), not_seen: count('not_seen'), no_chance: count(undefined), asked: rows.filter((r) => !again.has(r.report_id!) && r.told_fixed_at).length }
}

/** The fixes shipped in the window and where their bugs stand now. Null: it could not be read. */
export function shippedInWindow(input: Shipped, now: number): { shipped: HealthRepairRow[]; confirmed: number; detail: Record<string, number> } | null {
  const { repair, verifiedAt: verified } = input
  if (!repair || !verified) return null
  const shipped = repair.filter((r) => r.report_id && r.shipped_at && (r.path === 'agent_fix' || r.path === 'owner_fix') && inWindow(r.shipped_at, input.repairWindowDays, now))
  // Confirmed now, and not before this fix shipped when the reporter's route wrote the time.
  const confirmed = shipped.filter((r) => {
    const at = verified.get(r.report_id!)
    return at !== undefined && (at === '' || Date.parse(at) >= Date.parse(r.shipped_at!))
  })
  const code = input.shippedFromCode
  return {
    shipped,
    confirmed: confirmed.length,
    detail: {
      confirmed: confirmed.length,
      // Of every confirmed bug, those from code too: confirmed because the error stayed away, not because anybody looked.
      ...(input.quietOnly ? { confirmed_quiet: confirmed.filter((r) => input.quietOnly!.has(r.report_id!)).length + (code?.quiet ?? 0) } : {}),
      shipped: shipped.length,
      ...unconfirmedSplit(shipped.filter((r) => !confirmed.includes(r)), input.lookedAgain),
      ...(code && code.live + code.confirmed > 0 ? { from_code_live: code.live, from_code_confirmed: code.confirmed } : {}),
    },
  }
}
