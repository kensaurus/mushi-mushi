/**
 * FILE: packages/server/supabase/functions/_shared/safety-sweep.ts
 * PURPOSE: The hourly side of automatic safety stops (ADR 0092), run from
 *          `usage-alerts`:
 *            1. evaluate every app with recent automatic work, so a stop opens
 *               even when nothing tries to start work for a while;
 *            2. send the owner (alert email or owner), the app's Slack channel
 *               and the operator one message per stop that was not sent yet;
 *            3. once a day per app, alert on a sustained drift in agent
 *               behaviour (agent_behaviour_drift: acceptance down, holds up,
 *               reverts up, cost per fix up, a long failure streak).
 *
 *          Every channel is injected; this file reads and writes the database
 *          only. Notification claims the stop (notified_at) before sending, so
 *          two runs never send twice; if every channel fails the claim is
 *          released and the next run retries.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { escapeMrkdwn } from './chat-text.ts'
import type { TrippedStop } from './safety-stops.ts'
import { readRows } from './paged-read.ts'

export interface SafetyNotifyDeps {
  email: (to: string, subject: string, text: string) => Promise<void>
  slack: (projectId: string, channel: string, text: string) => Promise<void>
  operator: (title: string, text: string, projectName: string, url: string) => Promise<void>
  ownerEmail: (projectId: string) => Promise<string | null>
  consoleUrl: string
}

export function safetyStopsUrl(consoleUrl: string, projectId: string): string {
  return `${consoleUrl}/health?view=safety&project=${encodeURIComponent(projectId)}`
}

/** Subject and body for one stop: what happened, what is paused, what to do. */
export function safetyStopText(projectName: string, stop: Pick<TrippedStop, 'message' | 'scope'>): { subject: string; text: string } {
  const what = stop.scope === 'project' ? 'automatic work' : stop.scope === 'cloud' ? 'cloud fixes' : 'a local lane'
  return {
    subject: `Safety stop: Mushi Mushi paused ${what} for ${projectName}`,
    text: `${projectName}: ${stop.message} Nothing new starts until an owner or admin checks it and resets the stop with a reason.`,
  }
}

const DRIFT_WORDS: Record<string, (s: { now?: number; before?: number; threshold?: number }) => string> = {
  acceptance_drop: (s) => `The AI reviewer approved ${pct(s.now)} of fixes this week, down from ${pct(s.before)}.`,
  hold_rise: (s) => `The AI reviewer held ${pct(s.now)} of fixes this week, up from ${pct(s.before)}.`,
  revert_rise: (s) => `${pct(s.now)} of merged fixes broke something this week, up from ${pct(s.before)}.`,
  cost_per_fix_rise: (s) => `Each merged fix cost $${(s.now ?? 0).toFixed(2)} in AI this week, up from $${(s.before ?? 0).toFixed(2)}.`,
  failure_streak: (s) => `A lane or cloud fixes failed ${s.now} times in a row this week.`,
}

function pct(n: number | undefined): string {
  return `${Math.round((n ?? 0) * 100)}%`
}

/** One plain sentence per drift signal; unknown ids are left out. */
export function driftSentences(signals: ReadonlyArray<{ id: string; now?: number; before?: number; threshold?: number }>): string[] {
  return signals.flatMap((s) => (DRIFT_WORDS[s.id] ? [DRIFT_WORDS[s.id](s)] : []))
}

async function projectName(db: SupabaseClient, projectId: string): Promise<string> {
  const { data } = await db.from('projects').select('name').eq('id', projectId).maybeSingle()
  return (data as { name?: string } | null)?.name ?? 'Your app'
}

async function channels(db: SupabaseClient, projectId: string, deps: SafetyNotifyDeps): Promise<{ to: string | null; slack: string | null }> {
  const { data } = await db.from('project_settings').select('alert_email, slack_channel_id').eq('project_id', projectId).maybeSingle()
  const row = (data ?? {}) as { alert_email?: string | null; slack_channel_id?: string | null }
  return { to: row.alert_email ?? (await deps.ownerEmail(projectId)), slack: row.slack_channel_id ?? null }
}

/** Send each stop once. Returns how many were sent. */
export async function notifySafetyStopsWith(
  db: SupabaseClient,
  projectId: string,
  stops: ReadonlyArray<Pick<TrippedStop, 'id' | 'message' | 'scope'>>,
  deps: SafetyNotifyDeps,
): Promise<number> {
  let sent = 0
  for (const stop of stops) {
    const { data: claimed } = await db
      .from('safety_stops')
      .update({ notified_at: new Date().toISOString() })
      .eq('id', stop.id)
      .is('notified_at', null)
      .select('id')
    if (!((claimed ?? []) as unknown[]).length) continue
    const name = await projectName(db, projectId)
    const { subject, text } = safetyStopText(name, stop)
    const url = safetyStopsUrl(deps.consoleUrl, projectId)
    const { to, slack } = await channels(db, projectId, deps)
    const results = await Promise.allSettled([
      to ? deps.email(to, subject, `${text}\n\n${url}`) : Promise.reject(new Error('no email')),
      slack ? deps.slack(projectId, slack, `${escapeMrkdwn(text)} <${url}|Open safety stops>`) : Promise.reject(new Error('no slack')),
      deps.operator(subject, text, name, url),
    ])
    if (results.every((r) => r.status === 'rejected')) {
      await db.from('safety_stops').update({ notified_at: null }).eq('id', stop.id)
      continue
    }
    sent++
  }
  return sent
}

export interface SweepResult {
  evaluated: number
  tripped: number
  notified: number
  driftAlerts: number
  errors: number
}

/** Apps with automatic work in the last 7 days: the ones a stop can matter to. */
async function activeProjectIds(db: SupabaseClient, now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString()
  const ids = new Set<string>()
  const reads = await Promise.all([
    readRows('fix_dispatch_jobs', (count) => db.from('fix_dispatch_jobs').select('project_id', { count }).gte('created_at', since)),
    readRows('work_claims', (count) => db.from('work_claims').select('project_id', { count }).gte('claimed_at', since)),
    readRows('fix_regressions', (count) => db.from('fix_regressions').select('project_id', { count }).gte('created_at', since)),
    readRows('llm_invocations', (count) => db.from('llm_invocations').select('project_id', { count }).gte('created_at', new Date(now.getTime() - 86_400_000).toISOString())),
  ])
  for (const r of reads) {
    if (r.error) throw new Error(`active apps read failed: ${r.error.message}`)
    for (const row of (r.data ?? []) as Array<{ project_id: string | null }>) if (row.project_id) ids.add(row.project_id)
  }
  return [...ids]
}

export async function runSafetySweep(db: SupabaseClient, deps: SafetyNotifyDeps, opts: { now?: Date } = {}): Promise<SweepResult> {
  const now = opts.now ?? new Date()
  const out: SweepResult = { evaluated: 0, tripped: 0, notified: 0, driftAlerts: 0, errors: 0 }

  // 1. Evaluate.
  for (const projectId of await activeProjectIds(db, now)) {
    const { data, error } = await db.rpc('safety_evaluate', { p_project: projectId })
    out.evaluated++
    if (error) {
      out.errors++
      continue
    }
    out.tripped += ((data ?? []) as unknown[]).length
  }

  // 2. Notify every open stop not sent yet (this run's and any a caller missed).
  const { data: pending, error: pendingErr } = await db
    .from('safety_stops')
    .select('id, project_id, scope, message')
    .is('notified_at', null)
    .is('reset_at', null)
    .limit(200)
  if (pendingErr) out.errors++
  const byProject = new Map<string, Array<{ id: string; scope: string; message: string }>>()
  for (const s of (pending ?? []) as Array<{ id: string; project_id: string; scope: string; message: string }>) {
    byProject.set(s.project_id, [...(byProject.get(s.project_id) ?? []), s])
  }
  for (const [projectId, stops] of byProject) {
    try {
      out.notified += await notifySafetyStopsWith(db, projectId, stops, deps)
    } catch {
      out.errors++
    }
  }

  // 3. Drift: once a day per app, after the daily rollup (00:35 UTC).
  const yesterday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)).toISOString().slice(0, 10)
  const { data: rolled, error: rolledErr } = await readRows('agent_behaviour_daily', (count) => db.from('agent_behaviour_daily').select('project_id', { count }).eq('day', yesterday), { by: 'project_id' })
  if (rolledErr) {
    out.errors++
    return out
  }
  for (const { project_id: projectId } of (rolled ?? []) as Array<{ project_id: string }>) {
    try {
      const { data: settings } = await db.from('project_settings').select('behaviour_drift_alert_state').eq('project_id', projectId).maybeSingle()
      const state = ((settings as { behaviour_drift_alert_state?: unknown } | null)?.behaviour_drift_alert_state ?? {}) as Record<string, unknown>
      if (state.checked_day === yesterday) continue
      const { data: drift, error } = await db.rpc('agent_behaviour_drift', { p_project: projectId, p_day: yesterday })
      if (error) throw new Error(error.message)
      const signals = ((drift as { signals?: unknown } | null)?.signals ?? []) as Array<{ id: string; now?: number; before?: number; threshold?: number }>
      // A signal is sent again only after 7 days, so a slow week is one alert, not seven.
      const last = (state.sent ?? {}) as Record<string, string>
      const due = signals.filter((s) => !last[s.id] || Date.parse(yesterday) - Date.parse(last[s.id]) >= 7 * 86_400_000)
      const nextSent = { ...last }
      if (due.length) {
        const name = await projectName(db, projectId)
        const lines = driftSentences(due)
        const subject = `Mushi Mushi's agents are doing worse on ${name}`
        const text = `${name}: ${lines.join(' ')} Nothing was paused. Look at Mushi Mushi health > Safety stops to see the trend.`
        const url = safetyStopsUrl(deps.consoleUrl, projectId)
        const { to, slack } = await channels(db, projectId, deps)
        const results = await Promise.allSettled([
          to ? deps.email(to, subject, `${text}\n\n${url}`) : Promise.reject(new Error('no email')),
          slack ? deps.slack(projectId, slack, `${escapeMrkdwn(text)} <${url}|Open>`) : Promise.reject(new Error('no slack')),
          deps.operator(subject, text, name, url),
        ])
        if (results.some((r) => r.status === 'fulfilled')) {
          for (const s of due) nextSent[s.id] = yesterday
          out.driftAlerts++
        }
      }
      await db.from('project_settings').update({ behaviour_drift_alert_state: { checked_day: yesterday, sent: nextSent } }).eq('project_id', projectId)
    } catch {
      out.errors++
    }
  }
  return out
}
