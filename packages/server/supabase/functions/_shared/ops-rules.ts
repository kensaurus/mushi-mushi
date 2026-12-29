/**
 * FILE: packages/server/supabase/functions/_shared/ops-rules.ts
 * PURPOSE: The pure half of the Ops alert rules (ADR 0120): one incident is
 *          one Slack message, kept current by editing it.
 *
 *   rulesFrom        a workspace's rules from its ops_slack_settings row; a
 *                    row from before 20261205600000 has none (legacy: every
 *                    event posts, as before)
 *   holdFor          whether a new incident waits for the digest (a warning or
 *                    info alert when warnings go to the digest; anything but an
 *                    urgent alert during quiet hours)
 *   opsStatusLine    the incident's state, for the line under its title:
 *                    New / Still open ×N / Flapping ×N / Resolved after …
 *   opsWhyLine       one fixed line per kind: why the reader should care
 *   localParts       hour and day in the workspace's time zone
 *
 * Dependency-free and small: `api` imports it through ops-events.ts and sits
 * near Supabase's deploy size limit.
 */

export interface OpsRules {
  /** False for a settings row from before the rules migration: legacy behaviour. */
  active: boolean
  releaseMode: 'daily' | 'each'
  warnDelivery: 'digest' | 'post'
  digestHour: number
  timezone: string
  quietStartHour: number | null
  quietEndHour: number | null
  escalateAfterMin: number | null
  escalateTo: string | null
  reopenWindowMin: number
}

export const LEGACY_RULES: OpsRules = {
  active: false,
  releaseMode: 'each',
  warnDelivery: 'post',
  digestHour: 9,
  timezone: 'UTC',
  quietStartHour: null,
  quietEndHour: null,
  escalateAfterMin: null,
  escalateTo: null,
  reopenWindowMin: 0,
}

function hour(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23 ? v : null
}

/** The rules of a settings row read with `*`; LEGACY_RULES when the columns are not there yet. */
export function rulesFrom(row: Record<string, unknown> | null | undefined): OpsRules {
  if (!row || !('release_mode' in row)) return LEGACY_RULES
  const tz = typeof row.timezone === 'string' && validTimeZone(row.timezone) ? row.timezone : 'UTC'
  const esc = typeof row.escalate_after_min === 'number' && row.escalate_after_min >= 5 ? row.escalate_after_min : null
  return {
    active: true,
    releaseMode: row.release_mode === 'each' ? 'each' : 'daily',
    warnDelivery: row.warn_delivery === 'post' ? 'post' : 'digest',
    digestHour: hour(row.digest_hour) ?? 9,
    timezone: tz,
    quietStartHour: hour(row.quiet_start_hour),
    quietEndHour: hour(row.quiet_end_hour),
    escalateAfterMin: esc,
    escalateTo: typeof row.escalate_to === 'string' && row.escalate_to ? row.escalate_to : null,
    reopenWindowMin: typeof row.reopen_window_min === 'number' && row.reopen_window_min >= 0 ? row.reopen_window_min : 360,
  }
}

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** The hour (0-23), the calendar day (YYYY-MM-DD) and the weekday (0 = Sunday) of `at` in `tz`. */
export function localParts(at: Date, tz: string): { hour: number; day: string; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(at)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
  return { hour: Number(get('hour')) % 24, day: `${get('year')}-${get('month')}-${get('day')}`, weekday: Math.max(0, WEEKDAYS.indexOf(get('weekday'))) }
}

/** The UTC instant that starts the local day of `at` in `tz` (to the hour; zones with half-hour offsets round down). */
export function startOfLocalDay(at: Date, tz: string): Date {
  const { day } = localParts(at, tz)
  // Walk back from `at` an hour at a time until the local day changes (≤ 24 steps).
  let t = new Date(Math.floor(at.getTime() / 3_600_000) * 3_600_000)
  for (let i = 0; i < 26; i++) {
    const prev = new Date(t.getTime() - 3_600_000)
    if (localParts(prev, tz).day !== day) return t
    t = prev
  }
  return t
}

/** True while `at` is inside the quiet hours (start inclusive, end exclusive; may wrap midnight). */
export function inQuietHours(rules: Pick<OpsRules, 'quietStartHour' | 'quietEndHour' | 'timezone'>, at: Date): boolean {
  const { quietStartHour: s, quietEndHour: e } = rules
  if (s == null || e == null || s === e) return false
  const h = localParts(at, rules.timezone).hour
  return s < e ? h >= s && h < e : h >= s || h < e
}

/**
 * Why a NEW incident (a root) waits instead of posting: 'digest' for a warning
 * or info alert when warnings go to the digest, 'quiet' for a non-urgent alert
 * during quiet hours, else null. Payments and releases always post (their own
 * channels); an urgent alert always posts; a resolve is never held.
 */
export function holdFor(e: { category: string; severity: string }, rules: OpsRules, at: Date): 'digest' | 'quiet' | null {
  if (!rules.active || e.category !== 'alerts') return null
  if (e.severity === 'urgent' || e.severity === 'resolved') return null
  if (rules.warnDelivery === 'digest') return 'digest'
  return inQuietHours(rules, at) ? 'quiet' : null
}

/** Alerts whose fix can wait for the morning: an error that came back, a failed deploy, a payment to correct by hand, a refused report. */
const DAYTIME_KINDS = /^(sentry|deploy|payment|dispute|drift|reports)\./

/**
 * True when an escalation (a ping to a person) waits for the quiet hours to
 * end. The alert itself has already posted. Whatever stops the service for
 * users (a site down, a service stopped, AI calls failing) still pings at
 * night, and so does any kind not listed.
 */
export function escalationWaits(kind: string, rules: Pick<OpsRules, 'quietStartHour' | 'quietEndHour' | 'timezone'>, at: Date): boolean {
  return DAYTIME_KINDS.test(kind) && inQuietHours(rules, at)
}

/** The live state of an incident's root (columns from 20261205600000; absent = 0 / null). */
export interface IncidentState {
  occurred_at: string
  severity: string
  repeat_count?: number | null
  reopen_count?: number | null
  last_seen_at?: string | null
  resolved_at?: string | null
  escalated_at?: string | null
  acked_by?: string | null
  acked_at?: string | null
}

/** "20 min", "3 h 5 min", "2 d 4 h". */
export function humanSpan(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000))
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`
}

/** Slack's local-time token with a UTC fallback. */
function slackWhen(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  return `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} {time}|${new Date(ms).toISOString().slice(11, 16)} UTC>`
}

/** Who acknowledged, as Slack shows them: a mention for `slack:U…`, else "the console". */
export function ackedByLabel(by: string | null | undefined): string {
  const m = /^slack:([UW][A-Z0-9]+)$/.exec(by ?? '')
  return m ? `<@${m[1]}>` : 'someone in Mushi Mushi'
}

/**
 * The status line of an alert incident (mrkdwn, already safe):
 *   🆕 New
 *   🔺 Open, escalated             (nobody picked it up)
 *   👀 Open                        (someone acknowledged it)
 *   ⏳ Still open · seen 5 times · last <time>
 *   🔁 Flapping · failed 124 times since <time> · last <time>
 *   ✅ Resolved after 20 min        (· came back 3 times, when it flapped)
 * plus "· acknowledged by …" and "· escalated" when they apply. An incident is
 * "New" only until someone acknowledges it or it escalates.
 */
export function opsStatusLine(s: IncidentState): string {
  const repeats = Math.max(0, s.repeat_count ?? 0)
  const reopens = Math.max(0, s.reopen_count ?? 0)
  const parts: string[] = []
  if (s.resolved_at) {
    parts.push(`✅ *Resolved* after ${humanSpan(Date.parse(s.resolved_at) - Date.parse(s.occurred_at))}`)
    if (reopens > 0) parts.push(`came back ${reopens} ${reopens === 1 ? 'time' : 'times'}`)
    // G2 (2026-12-06): the open line said "seen 5 times"; resolving dropped the count.
    else if (repeats > 0) parts.push(`seen ${repeats + 1} times`)
  } else if (reopens > 0) {
    parts.push(`🔁 *Flapping* · failed ${reopens + 1} times since ${slackWhen(s.occurred_at)}`)
    if (s.last_seen_at) parts.push(`last ${slackWhen(s.last_seen_at)}`)
  } else if (repeats > 0) {
    parts.push(`⏳ *Still open* · seen ${repeats + 1} times`)
    if (s.last_seen_at) parts.push(`last ${slackWhen(s.last_seen_at)}`)
  } else if (s.acked_at) {
    parts.push('👀 *Open*')
  } else {
    parts.push(s.escalated_at ? '🔺 *Open, escalated*' : '🆕 *New*')
  }
  if (s.acked_at) parts.push(`acknowledged by ${ackedByLabel(s.acked_by)}`)
  if (s.escalated_at && !s.resolved_at && (s.acked_at || repeats > 0 || reopens > 0)) parts.push('escalated')
  return parts.join('  ·  ')
}

/** One fixed line per alert kind: why the reader should care. Null when the kind has none. */
export function opsWhyLine(kind: string): string | null {
  switch (kind) {
    case 'service.down':
      return 'A background service stopped, so the work it does is not happening.'
    case 'uptime.down':
      return 'The site is not answering its users.'
    case 'deploy.failed':
      return 'Users stay on the previous version until a deploy succeeds.'
    case 'sentry.new_issue':
      return 'A new error reached real users.'
    case 'sentry.regression':
      return 'An error that was fixed is back.'
    case 'reports.refused':
      return 'The person who wrote it gets no answer, because nobody here can read it.'
    case 'provider.incident':
      return 'Live AI calls are failing for users.'
    default:
      return null
  }
}
