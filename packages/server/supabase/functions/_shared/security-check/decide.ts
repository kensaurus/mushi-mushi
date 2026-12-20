/**
 * FILE: packages/server/supabase/functions/_shared/security-check/decide.ts
 * PURPOSE: A person's choice on one or more security findings, in one step
 *          (ADR 0095): accept as meant to be this way, fix later (until a
 *          date), reopen, or (on a "made outside your migrations" finding)
 *          which live-only objects to remove rather than write down. The app's overrides and each finding's report
 *          change in the same request, so a finding is never accepted while
 *          its report stays open, or reopened while it stays accepted.
 *
 * Every finding gets its own result: what was done, or why it was skipped.
 */

import type { getServiceClient } from '../db.ts'
import { compactDriftDraft, parseOverrides, type SecurityOverrides } from './check.ts'
import { laterActive, laterOf, SEC_OPEN_STATUSES } from './read.ts'
import { driftChoices, setDriftChoices, withDraft } from './drift.ts'

type Db = ReturnType<typeof getServiceClient>

export type SecDecision = 'accept' | 'later' | 'reopen' | 'remove'

export interface SecDecideInput {
  action: SecDecision
  reportIds: string[]
  /** Why (accept and later need one). Kept in the audit log and on the report. */
  reason: string | null
  /** For "later": the day it comes back open (YYYY-MM-DD), at most a year ahead. */
  until: string | null
  /** For "remove": the live-only objects to drop; every other one in the draft is kept. Empty keeps all. */
  objects?: string[] | null
  /**
   * Set when other apps use this app's Supabase project (the line the page shows). Then only the
   * objects the latest scan found to be this app's own (facts.owned, drift-owner.ts) can be removed.
   */
  sharedLine?: string | null
}

export interface SecDecideResult {
  reportId: string
  title: string
  outcome: 'accepted' | 'later' | 'reopened' | 'chosen' | 'skipped'
  /** One plain sentence: what happened, or why nothing did. */
  detail: string
}

/** What a saved keep/remove choice did to one live-only object, for one audit row each. */
export interface SecObjectChoice {
  reportId: string
  object: string
  choice: 'keep' | 'remove'
}

/** Longest "fix later": a year. Past that it is an acceptance, and should say so. */
export const MAX_LATER_DAYS = 366

/** Accepted targets an app keeps (parseOverrides keeps 200; the settings route refuses more). */
export const MAX_ACCEPTED = 200

/** A report whose status changed, for the shared status side effects (plugin event, Sentry links). */
export interface SecTransition {
  reportId: string
  from: string
  to: string
  reporterTokenHash: string | null
  closedReason: string | null
}

interface Row {
  id: string
  summary: string | null
  description?: string | null
  status: string
  closed_reason: string | null
  environment: Record<string, unknown> | null
  custom_metadata: Record<string, unknown> | null
  updated_at: string | null
  reporter_token_hash: string | null
}

const TARGET_RE = /^(table|view|bucket|site|advisor|drift):.{1,200}$/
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
/** True for a real calendar day written YYYY-MM-DD. */
function isDay(d: string): boolean {
  const t = Date.parse(`${d}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d
}

export async function decideFindings(db: Db, projectId: string, userId: string, input: SecDecideInput, now: Date): Promise<{ results: SecDecideResult[]; settings: Record<string, unknown> | null; transitions: SecTransition[]; objectChoices: SecObjectChoice[] } | { error: string; conflict?: boolean }> {
  const today = now.toISOString().slice(0, 10)
  if (input.action === 'later') {
    if (!input.until || !isDay(input.until)) return { error: 'Pick a real day for "fix later".' }
    if (input.until <= today) return { error: 'Pick a day after today for "fix later".' }
    if (input.until > addDays(today, MAX_LATER_DAYS)) return { error: 'Fix later can be at most a year ahead. Accept it instead if it is meant to stay.' }
  }
  const ids = [...new Set(input.reportIds)]
  if (input.action === 'remove') {
    if (ids.length !== 1) return { error: 'Choose what to remove on one finding at a time.' }
    if (!Array.isArray(input.objects)) return { error: 'Name the objects to remove (none keeps them all).' }
  }
  const { data: rowsData, error: rowsErr } = await db
    .from('reports')
    .select('id, summary, description, status, closed_reason, environment, custom_metadata, source, updated_at, reporter_token_hash')
    .eq('project_id', projectId)
    .eq('source', 'security_check')
    .in('id', ids)
  if (rowsErr) return { error: 'Could not read the findings.' }
  // Copies: the versions read here are what each write is guarded on.
  const rows = new Map(((rowsData ?? []) as Row[]).map((r) => [r.id, { ...r }]))

  const { data: cur, error: curErr } = await db.from('security_check_settings').select('overrides, updated_at').eq('project_id', projectId).maybeSingle()
  if (curErr) return { error: 'Could not read the security check settings.' }
  const curRow = cur ? { ...(cur as { overrides?: unknown; updated_at?: string | null }) } : null
  const overrides: SecurityOverrides = parseOverrides(curRow?.overrides)
  const accepted = [...(overrides.accepted ?? [])]
  let overridesChanged = false
  let runFindings: Array<{ target?: { kind?: string; name?: string }; targets?: string[] }> | null = null

  const results: SecDecideResult[] = []
  const moves: Array<{ row: Row; patch: Record<string, unknown>; outcome: SecDecideResult['outcome']; done: string; choices?: SecObjectChoice[] }> = []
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
      if (!target) { skip('Mushi Mushi cannot tell what to accept for this finding. Dismiss it on its report instead.'); continue }
      let only: string[] | undefined
      if (target.kind === 'advisor' || target.kind === 'drift' || target.kind === 'tenancy') {
        // An advisor lint (or a list of live-only objects, or a tenancy rule's tables) is accepted for the objects it names now;
        // one that shows up later opens it again.
        // The latest run that finished: a running or failed run has no full list.
        runFindings ??= await latestFinishedFindings(db, projectId)
        const f = runFindings!.find((x) => x.target?.kind === target.kind && x.target.name === target.name)
        if (!f || !Array.isArray(f.targets) || f.targets.length === 0) { skip('The latest scan does not list what this finding names. Scan again, then accept it.'); continue }
        only = f.targets.slice(0, 500)
      }
      const i = accepted.findIndex((a) => a.target === target.key)
      if (i < 0 && accepted.length >= MAX_ACCEPTED) { skip(`This app already has ${MAX_ACCEPTED} accepted targets, the most it keeps. Reopen some under Closed first.`); continue }
      const entry = { target: target.key, reason: input.reason, at: today, ...(only ? { only } : {}) }
      if (i >= 0) accepted[i] = entry
      else accepted.push(entry)
      overridesChanged = true
      delete sc.later
      sc.accepted = { reason: input.reason, at: today, by: userId }
      moves.push({ row, outcome: 'accepted', done: only ? `Accepted for the ${only.length} object${only.length === 1 ? '' : 's'} it names now. Its report is closed as works as intended.` : 'Accepted. Its report is closed as works as intended.', patch: { status: 'dismissed', closed_reason: 'working_as_intended', closed_via: 'person', custom_metadata: { ...(row.custom_metadata ?? {}), security_check: sc } } })
      continue
    }

    if (input.action === 'later') {
      const why = notOpenReason(row)
      if (why) { skip(why); continue }
      sc.later = { until: input.until, reason: input.reason, at: today, by: userId }
      moves.push({ row, outcome: 'later', done: `Set for later. It stays on the page and comes back open on ${input.until}.`, patch: { custom_metadata: { ...(row.custom_metadata ?? {}), security_check: sc } } })
      continue
    }

    if (input.action === 'remove') {
      const why = notOpenReason(row)
      if (why) { skip(why); continue }
      if (!target || target.kind !== 'drift') { skip('Only a "made outside your migrations" finding has objects to remove.'); continue }
      const env = (row.environment ?? {}) as { securityCheck?: Record<string, unknown> }
      const migration = env.securityCheck?.migration
      if (typeof migration !== 'string') { skip('This finding has no draft to change. Scan again, then choose.'); continue }
      // Only objects the latest finished scan names, and that are in this finding's draft.
      runFindings ??= await latestFinishedFindings(db, projectId)
      const f = runFindings!.find((x) => x.target?.kind === 'drift' && x.target.name === target.name)
      const named = new Set(Array.isArray(f?.targets) ? f!.targets! : [])
      const inDraft = new Set(driftChoices(migration).map((c) => c.target))
      const objects = [...new Set(input.objects ?? [])]
      const outside = objects.filter((o) => !named.has(o) || !inDraft.has(o))
      if (outside.length) { skip(`Not on this finding's draft in the latest scan: ${outside.slice(0, 3).join(', ')}${outside.length > 3 ? ` and ${outside.length - 3} more` : ''}. Scan again, then choose.`); continue }
      if (input.sharedLine && objects.length) {
        // A draft from before attribution has no owned list: nothing on it can be removed.
        const facts = (env.securityCheck?.facts ?? {}) as { owned?: unknown }
        const owned = new Set(Array.isArray(facts.owned) ? (facts.owned as unknown[]).filter((t): t is string => typeof t === 'string') : [])
        const notOwn = objects.filter((o) => !owned.has(o))
        if (notOwn.length) { skip(`${input.sharedLine} Not this app's own: ${notOwn.slice(0, 3).join(', ')}${notOwn.length > 3 ? ` and ${notOwn.length - 3} more` : ''}.`); continue }
      }
      const next = setDriftChoices(migration, new Set(objects))
      // Chosen on the Security page (decide is console-only): confirmed, so a fix may drop them (drift-confirm.ts).
      if (objects.length) sc.remove = { objects, reason: input.reason, at: today, by: userId, confirmed: true }
      else delete sc.remove
      const kept = inDraft.size - objects.length
      moves.push({
        row,
        outcome: 'chosen',
        choices: [...inDraft].map((object) => ({ reportId: row.id, object, choice: objects.includes(object) ? 'remove' as const : 'keep' as const })),
        done: objects.length
          ? `Set to remove ${objects.length} (${objects.slice(0, 3).join(', ')}${objects.length > 3 ? ', ...' : ''}); ${kept} kept. Its draft now drops ${objects.length === 1 ? 'it' : 'them'}. Nothing changes live until you merge the fix and apply it.`
          : `All ${kept} kept: its draft writes each one down as it is live.`,
        patch: {
          description: withDraft(row.description ?? '', compactDriftDraft(next)),
          environment: { ...(row.environment ?? {}), securityCheck: { ...(env.securityCheck ?? {}), migration: next } },
          custom_metadata: { ...(row.custom_metadata ?? {}), security_check: sc },
        },
      })
      continue
    }

    // reopen
    if (isAccepted(row)) {
      // A write policy is accepted through its table: reopening it reopens that table's acceptance,
      // so the other findings on that table come back on the next scan too. Say so.
      const tableKey = target?.ruleId === 'policy_open_write' && target.table ? `table:${target.table}` : null
      const keys = new Set([target?.key, tableKey].filter(Boolean) as string[])
      const before = accepted.length
      for (let i = accepted.length - 1; i >= 0; i--) if (keys.has(accepted[i]!.target)) accepted.splice(i, 1)
      const tableToo = Boolean(tableKey && (overrides.accepted ?? []).some((a) => a.target === tableKey))
      if (accepted.length !== before) overridesChanged = true
      delete sc.accepted
      sc.reopened = { at: now.toISOString(), by: userId }
      moves.push({ row, outcome: 'reopened', done: tableToo ? `Reopened, with its table ${target!.table}: the next scan re-tests every finding on that table.` : 'Reopened. It counts as open again, and the next scan re-tests it.', patch: { status: 'reopened', closed_reason: null, reopened_at: now.toISOString(), custom_metadata: { ...(row.custom_metadata ?? {}), security_check: sc } } })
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
    const cols = 'overrides, live_tests, public_key, test_a_email_ref, test_a_password_ref, test_b_email_ref, test_b_password_ref, updated_at'
    const row = { overrides: { ...overrides, accepted }, updated_at: now.toISOString(), updated_by: userId }
    // Written only if nobody saved in between (another tab, the settings form): never drop their choice.
    let q
    if (!curRow) q = db.from('security_check_settings').insert({ project_id: projectId, ...row }).select(cols)
    else {
      q = db.from('security_check_settings').update(row).eq('project_id', projectId)
      q = curRow.updated_at ? q.eq('updated_at', curRow.updated_at) : q.is('updated_at', null)
      q = q.select(cols)
    }
    const { data, error } = await q
    const saved = Array.isArray(data) ? data[0] : data
    // Nothing moved yet: a failed save changes no report.
    if (error?.code === '23505' || (!error && !saved)) return { error: 'Someone changed these settings a moment ago. Reload, then try again.', conflict: true }
    if (error) return { error: 'Could not save the choice, so nothing changed.' }
    settings = (saved as Record<string, unknown> | null) ?? null
  }
  const transitions: SecTransition[] = []
  const objectChoices: SecObjectChoice[] = []

  for (const m of moves) {
    const from = m.row.status
    const reporterTokenHash = m.row.reporter_token_hash
    // Moved only if the report is as it was read: a fix that started, a scan, or another tab wins.
    let q = db
      .from('reports')
      .update({ ...m.patch, updated_at: now.toISOString() })
      .eq('id', m.row.id)
      .eq('project_id', projectId)
      .eq('status', m.row.status)
    q = m.row.updated_at ? q.eq('updated_at', m.row.updated_at) : q.is('updated_at', null)
    const { data: moved, error } = await q.select('id')
    const title = m.row.summary ?? 'Security finding'
    if (error || !moved || (moved as unknown[]).length === 0) {
      results.push({
        reportId: m.row.id,
        title,
        outcome: 'skipped',
        detail: error?.code === '23505'
          ? 'Another open report already tracks it, so this one stays as it is.'
          : m.outcome === 'accepted'
            ? 'Saved as accepted, but its report changed meanwhile (a fix may have started). A scan closes it once no fix is running.'
            : 'Its report changed meanwhile. Reload and try again.',
      })
      continue
    }
    results.push({ reportId: m.row.id, title, outcome: m.outcome, detail: m.done })
    if (m.choices) objectChoices.push(...m.choices)
    const to = typeof m.patch.status === 'string' ? m.patch.status : from
    if (to !== from) transitions.push({ reportId: m.row.id, from, to, reporterTokenHash, closedReason: (m.patch.closed_reason as string | null | undefined) ?? null })
  }
  // Keep the order the person picked them in.
  const order = new Map(ids.map((id, i) => [id, i]))
  results.sort((a, b) => (order.get(a.reportId) ?? 0) - (order.get(b.reportId) ?? 0))
  return { results, settings, transitions, objectChoices }
}

async function latestFinishedFindings(db: Db, projectId: string): Promise<Array<{ target?: { kind?: string; name?: string }; targets?: string[] }>> {
  const { data } = await db
    .from('security_check_runs')
    .select('summary, status, finished_at')
    .eq('project_id', projectId)
    .eq('status', 'done')
    // A fix_live re-test lists one finding only.
    .neq('trigger', 'fix_live')
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return ((data as { summary?: { findings?: Array<{ target?: { kind?: string; name?: string }; targets?: string[] }> } } | null)?.summary?.findings ?? [])
}
