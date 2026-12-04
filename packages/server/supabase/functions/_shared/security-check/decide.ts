/**
 * FILE: packages/server/supabase/functions/_shared/security-check/decide.ts
 * PURPOSE: A person's choice on one or more security findings, in one step
 *          (ADR 0095): accept as meant to be this way, fix later (until a
 *          date), or reopen. The app's overrides and each finding's report
 *          change in the same request, so a finding is never accepted while
 *          its report stays open, or reopened while it stays accepted.
 *
 * Every finding gets its own result: what was done, or why it was skipped.
 */

import type { getServiceClient } from '../db.ts'
import { parseOverrides, type SecurityOverrides } from './check.ts'
import { latestSecurityRun, laterActive, laterOf, SEC_OPEN_STATUSES } from './read.ts'

type Db = ReturnType<typeof getServiceClient>

export type SecDecision = 'accept' | 'later' | 'reopen'

export interface SecDecideInput {
  action: SecDecision
  reportIds: string[]
  /** Why (accept and later need one). Kept in the audit log and on the report. */
  reason: string | null
  /** For "later": the day it comes back open (YYYY-MM-DD), at most a year ahead. */
  until: string | null
}

export interface SecDecideResult {
  reportId: string
  title: string
  outcome: 'accepted' | 'later' | 'reopened' | 'skipped'
  /** One plain sentence: what happened, or why nothing did. */
  detail: string
}

/** Longest "fix later": a year. Past that it is an acceptance, and should say so. */
export const MAX_LATER_DAYS = 366

interface Row {
  id: string
  summary: string | null
  status: string
  closed_reason: string | null
  environment: Record<string, unknown> | null
  custom_metadata: Record<string, unknown> | null
}

const TARGET_RE = /^(table|view|bucket|site|advisor):.{1,200}$/
const RUNNING = ['fixing', 'in_progress']

function targetOf(r: Row): { key: string; kind: string; name: string; ruleId: string | null; table: string | null } | null {
  const sc = ((r.environment ?? {}) as { securityCheck?: Record<string, unknown> }).securityCheck ?? {}
  const t = sc.target as { kind?: unknown; name?: unknown } | undefined
  if (!t || typeof t.kind !== 'string' || typeof t.name !== 'string') return null
  const key = `${t.kind}:${t.name}`
  if (!TARGET_RE.test(key)) return null
  const facts = (sc.facts && typeof sc.facts === 'object' ? sc.facts : {}) as Record<string, unknown>
  return { key, kind: t.kind, name: t.name, ruleId: typeof sc.ruleId === 'string' ? sc.ruleId : null, table: typeof facts.table === 'string' ? facts.table : null }
}

function scMeta(r: Row): Record<string, unknown> {
  const sc = ((r.custom_metadata ?? {}) as { security_check?: unknown }).security_check
  return sc && typeof sc === 'object' ? { ...(sc as Record<string, unknown>) } : {}
}

function isAccepted(r: Row): boolean {
  return r.status === 'dismissed' && r.closed_reason === 'working_as_intended'
}

/** Why a finding cannot be accepted or put off now, or null when it can. */
function notOpenReason(r: Row): string | null {
  if (RUNNING.includes(r.status)) return 'A fix is running for it. Cancel the fix on Fixes first, or let it finish.'
  if (isAccepted(r)) return 'It is already accepted for this app.'
  if (!(SEC_OPEN_STATUSES as readonly string[]).includes(r.status)) return 'It is not open any more.'
  return null
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
}

/**
 * Apply one decision to the findings named. Overrides are saved first, then
 * each report moves; a report that another change moved in the meantime is
 * reported as skipped, never overwritten.
 */
export async function decideFindings(db: Db, projectId: string, userId: string, input: SecDecideInput, now: Date): Promise<{ results: SecDecideResult[]; settings: Record<string, unknown> | null } | { error: string }> {
  const today = now.toISOString().slice(0, 10)
  if (input.action === 'later') {
    if (!input.until || input.until <= today) return { error: 'Pick a day after today for "fix later".' }
    if (input.until > addDays(today, MAX_LATER_DAYS)) return { error: 'Fix later can be at most a year ahead. Accept it instead if it is meant to stay.' }
  }
  const ids = [...new Set(input.reportIds)]
  const { data: rowsData, error: rowsErr } = await db
    .from('reports')
    .select('id, summary, status, closed_reason, environment, custom_metadata, source')
    .eq('project_id', projectId)
    .eq('source', 'security_check')
    .in('id', ids)
  if (rowsErr) return { error: 'Could not read the findings.' }
  const rows = new Map(((rowsData ?? []) as Row[]).map((r) => [r.id, r]))

  const { data: cur, error: curErr } = await db.from('security_check_settings').select('overrides').eq('project_id', projectId).maybeSingle()
  if (curErr) return { error: 'Could not read the security check settings.' }
  const overrides: SecurityOverrides = parseOverrides((cur as { overrides?: unknown } | null)?.overrides)
  const accepted = [...(overrides.accepted ?? [])]
  let overridesChanged = false
  let runFindings: Array<{ target?: { kind?: string; name?: string }; targets?: string[] }> | null = null

  const results: SecDecideResult[] = []
  const moves: Array<{ row: Row; patch: Record<string, unknown>; outcome: SecDecideResult['outcome']; done: string }> = []
  for (const id of ids) {
    const row = rows.get(id)
    if (!row) {
      results.push({ reportId: id, title: 'Unknown finding', outcome: 'skipped', detail: 'Not a security finding in this app.' })
      continue
    }
    const title = row.summary ?? 'Security finding'
    const skip = (detail: string) => results.push({ reportId: id, title, outcome: 'skipped', detail })
    const sc = scMeta(row)
    const target = targetOf(row)

    if (input.action === 'accept') {
      const why = notOpenReason(row)
      if (why) { skip(why); continue }
      if (!target) { skip('Mushi cannot tell what to accept for this finding. Dismiss it on its report instead.'); continue }
      let only: string[] | undefined
      if (target.kind === 'advisor') {
        // An advisor lint is accepted for the objects it names now; one that shows up later opens it again.
        runFindings ??= (((await latestSecurityRun(db as never, projectId))?.summary as { findings?: typeof runFindings } | null)?.findings ?? [])
        const f = runFindings!.find((x) => x.target?.kind === 'advisor' && x.target.name === target.name)
        if (!f || !Array.isArray(f.targets) || f.targets.length === 0) { skip('The latest scan does not list what this finding names. Scan again, then accept it.'); continue }
        only = f.targets.slice(0, 500)
      }
      const i = accepted.findIndex((a) => a.target === target.key)
      const entry = { target: target.key, reason: input.reason, at: today, ...(only ? { only } : {}) }
      if (i >= 0) accepted[i] = entry
      else accepted.push(entry)
      overridesChanged = true
      delete sc.later
      sc.accepted = { reason: input.reason, at: today, by: userId }
      moves.push({ row, outcome: 'accepted', done: only ? `Accepted for the ${only.length} object${only.length === 1 ? '' : 's'} it names now. Its report is closed as works as intended.` : 'Accepted. Its report is closed as works as intended.', patch: { status: 'dismissed', closed_reason: 'working_as_intended', custom_metadata: { ...(row.custom_metadata ?? {}), security_check: sc } } })
      continue
    }

    if (input.action === 'later') {
      const why = notOpenReason(row)
      if (why) { skip(why); continue }
      sc.later = { until: input.until, reason: input.reason, at: today, by: userId }
      moves.push({ row, outcome: 'later', done: `Set for later. It stays on the page and comes back open on ${input.until}.`, patch: { custom_metadata: { ...(row.custom_metadata ?? {}), security_check: sc } } })
      continue
    }

    // reopen
    if (isAccepted(row)) {
      const keys = new Set([target?.key, target?.ruleId === 'policy_open_write' && target.table ? `table:${target.table}` : null].filter(Boolean) as string[])
      const before = accepted.length
      for (let i = accepted.length - 1; i >= 0; i--) if (keys.has(accepted[i]!.target)) accepted.splice(i, 1)
      if (accepted.length !== before) overridesChanged = true
      delete sc.accepted
      sc.reopened = { at: now.toISOString(), by: userId }
      moves.push({ row, outcome: 'reopened', done: 'Reopened. It counts as open again, and the next scan re-tests it.', patch: { status: 'reopened', closed_reason: null, custom_metadata: { ...(row.custom_metadata ?? {}), security_check: sc } } })
      continue
    }
    if (laterActive(laterOf(row.custom_metadata), now)) {
      delete sc.later
      moves.push({ row, outcome: 'reopened', done: 'Back on the open list now.', patch: { custom_metadata: { ...(row.custom_metadata ?? {}), security_check: sc } } })
      continue
    }
    skip('It is not accepted or set for later, so there is nothing to reopen.')
  }

  let settings: Record<string, unknown> | null = null
  if (overridesChanged) {
    const { data, error } = await db
      .from('security_check_settings')
      .upsert({ project_id: projectId, overrides: { ...overrides, accepted }, updated_at: now.toISOString(), updated_by: userId }, { onConflict: 'project_id' })
      .select('overrides, live_tests, public_key, test_a_email_ref, test_a_password_ref, test_b_email_ref, test_b_password_ref, updated_at')
      .maybeSingle()
    // Nothing moved yet: a failed save changes no report.
    if (error) return { error: 'Could not save the choice, so nothing changed.' }
    settings = (data as Record<string, unknown> | null) ?? null
  }

  for (const m of moves) {
    const { data: moved, error } = await db
      .from('reports')
      .update({ ...m.patch, updated_at: now.toISOString() })
      .eq('id', m.row.id)
      .eq('status', m.row.status)
      .select('id')
    const title = m.row.summary ?? 'Security finding'
    if (error || !moved || (moved as unknown[]).length === 0) {
      results.push({
        reportId: m.row.id,
        title,
        outcome: 'skipped',
        detail: error?.code === '23505'
          ? 'Another open report already tracks it, so this one stays as it is.'
          : m.outcome === 'accepted'
            ? 'Saved as accepted, but its report changed meanwhile. The next scan closes it.'
            : 'Its report changed meanwhile. Reload and try again.',
      })
      continue
    }
    results.push({ reportId: m.row.id, title, outcome: m.outcome, detail: m.done })
  }
  // Keep the order the person picked them in.
  const order = new Map(ids.map((id, i) => [id, i]))
  results.sort((a, b) => (order.get(a.reportId) ?? 0) - (order.get(b.reportId) ?? 0))
  return { results, settings }
}
