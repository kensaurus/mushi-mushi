/**
 * FILE: packages/server/supabase/functions/_shared/operator-digest.ts
 * PURPOSE: The daily operator digest (Plan 020 §9): one message across every
 *          app in an organization — new reports, open hole-check findings by
 *          severity, releases in flight, and a Mushi AI spend jump. Once a
 *          week (the organization's gtm_weekday) each app also gets a line
 *          with its signups and activations over 7 days, from the team funnel.
 *
 * collectDigest reads; composeDigest is pure; deliverDigest posts to the
 * channels the organization switched on (all off by default). Every line
 * carries the app's name so a shared channel stays readable. A digest with
 * nothing in it is not sent.
 */

import type { getServiceClient } from './db.ts'
import { cleanText } from './clean-text.ts'
import { mapWithConcurrency } from './concurrency.ts'
import { noAnswer } from './no-answer.ts'
import { PagedReadError, readAllPages, type PageCount, type PageResult } from './paged-read.ts'
import { isLibraryUpdate, openBugsAndUpdatesQuery } from './open-bugs.ts'
import { mapBounded } from './portfolio.ts'
import { isAutomatedReportSource } from './report-sources.ts'
import { projectsWithoutEvents } from './count-visits.ts'
import { NO_UPKEEP_REPORTS } from './upkeep-link.ts'

type Db = ReturnType<typeof getServiceClient>

export interface DigestProjectLine {
  projectId: string
  name: string
  newReports24h: number
  /** THE open bugs (open-bugs.ts), the number Home and the Bugs page show. */
  openReports: number
  /** Library updates to make, counted beside them. */
  libraryUpdates?: number
  /**
   * ADR 0063: `openReports` split. From people and production (widget, sdk,
   * api, sentry…) vs Mushi's own checks (code audit, site audit…), so 550
   * code-audit findings never read as 550 bugs people hit. Optional for
   * callers that build a line by hand; missing means all from people.
   */
  openFromPeople?: number
  openAutomated?: number
  /**
   * checked: a latest hole-check run finished without a failed check.
   * failed: a latest run, or a check inside it, failed to run.
   */
  radar: { error: number; warn: number; checked: boolean; failed: boolean }
  draftReleases: number
  publishedReleases24h: number
  /** Mushi's own LLM spend: the last 24 h and the daily average of the 7 days before. */
  spend: { last24hUsd: number; avgPrior7dUsd: number }
  /** The weekly funnel line; null on other days, with no team funnel, or with product events off. */
  gtm?: DigestGtmLine | null
}

/**
 * Signups and activations over the last 7 days: the people who did the team
 * funnel's first step and, of those, the people who reached its last step.
 */
export type DigestGtmLine =
  | { state: 'ok'; firstStep: string; lastStep: string; signups: number; activated: number; pct: number | null }
  | { state: 'error' }

export interface DigestData {
  organizationId: string
  organizationName: string | null
  generatedAt: string
  projects: DigestProjectLine[]
  /** Reads that stopped at their row ceiling: the counts they feed are lower bounds. */
  truncated: string[]
}

export interface ComposedDigest {
  title: string
  /** One line per app that has something to say, worst first. */
  lines: string[]
  /** Plain text: title, lines, and the console link. Safe for Slack mrkdwn, email and push. */
  text: string
  hasContent: boolean
}

/** A spend jump worth a line: over $1 in the last day and more than twice the prior daily average. */
export function spendJumped(s: DigestProjectLine['spend']): boolean {
  return s.last24hUsd >= 1 && s.last24hUsd > 2 * s.avgPrior7dUsd
}

function lineFor(p: DigestProjectLine): { text: string; weight: number } | null {
  const parts: string[] = []
  let weight = 0
  if (p.radar.failed) {
    parts.push('hole checks failed to run')
    weight += 50
  }
  if (p.radar.error > 0) {
    parts.push(`${p.radar.error} serious hole${p.radar.error === 1 ? '' : 's'}`)
    weight += 100 * p.radar.error
  }
  if (p.newReports24h > 0) {
    parts.push(`${p.newReports24h} new report${p.newReports24h === 1 ? '' : 's'} (${openText(p)})`)
    weight += 10 * p.newReports24h
  }
  if (p.radar.warn > 0) {
    parts.push(`${p.radar.warn} thing${p.radar.warn === 1 ? '' : 's'} to look at`)
    weight += p.radar.warn
  }
  if (p.publishedReleases24h > 0) parts.push(`${p.publishedReleases24h} release${p.publishedReleases24h === 1 ? '' : 's'} shipped`)
  if (p.draftReleases > 0) parts.push(`${p.draftReleases} release${p.draftReleases === 1 ? '' : 's'} in draft`)
  if (spendJumped(p.spend)) {
    parts.push(`Mushi Mushi AI spend $${p.spend.last24hUsd.toFixed(2)} today vs about $${p.spend.avgPrior7dUsd.toFixed(2)} a day before`)
    weight += 5
  }
  if (parts.length === 0) return null
  return { text: `${p.name}: ${parts.join(' · ')}`, weight }
}

/** "12 open" when every open bug is from people; otherwise "3 open from people, 40 automated". Library updates are named after them. */
export function openText(p: Pick<DigestProjectLine, 'openReports' | 'openFromPeople' | 'openAutomated' | 'libraryUpdates'>): string {
  const automated = p.openAutomated ?? 0
  const updates = p.libraryUpdates ? `, ${p.libraryUpdates} library update${p.libraryUpdates === 1 ? '' : 's'}` : ''
  if (automated === 0) return `${p.openReports} open${updates}`
  return `${p.openFromPeople ?? p.openReports - automated} open from people, ${automated} automated${updates}`
}

/** The weekly funnel line for one app, or null when it has none. */
export function gtmLine(p: Pick<DigestProjectLine, 'name' | 'gtm'>): string | null {
  const g = p.gtm
  if (!g) return null
  if (g.state === 'error') return `This week, ${p.name}: the funnel could not be read.`
  if (g.signups === 0) return `This week, ${p.name}: nobody did ${g.firstStep}.`
  return `This week, ${p.name}: ${g.signups} did ${g.firstStep}, ${g.activated} reached ${g.lastStep}${g.pct === null ? '' : ` (${g.pct}%)`}.`
}

export function composeDigest(data: DigestData, consoleUrl: string): ComposedDigest {
  const scored = data.projects
    .map((p) => ({ p, l: lineFor(p) }))
    .filter((x): x is { p: DigestProjectLine; l: { text: string; weight: number } } => x.l !== null)
    .sort((a, b) => b.l.weight - a.l.weight || a.p.name.localeCompare(b.p.name))
  // Never checked is said out loud, even when nothing else happened: silence would read as "all fine".
  const unchecked = data.projects.filter((p) => !p.radar.checked && !p.radar.failed).length
  const lines = scored.map((x) => x.l.text)
  if (unchecked > 0) lines.push(`${unchecked} app${unchecked === 1 ? ' has' : 's have'} not had hole checks yet.`)
  for (const p of [...data.projects].sort((a, b) => a.name.localeCompare(b.name))) {
    const g = gtmLine(p)
    if (g) lines.push(g)
  }
  // A read cut short is said out loud: its counts are at least what is shown, never exact.
  if (data.truncated.length > 0) lines.push(`Some numbers are lower bounds: there were more ${data.truncated.join(', ')} than the digest reads.`)
  const org = data.organizationName ?? 'your apps'
  const title = `Mushi Mushi daily digest for ${org}`
  const body = lines.length ? lines.map((l) => `• ${l}`).join('\n') : 'Nothing new across your apps today.'
  return {
    title,
    lines,
    text: `${title}\n${body}\nOpen the portfolio: ${consoleUrl}`,
    hasContent: lines.length > 0,
  }
}

function failOnReadError(what: string, res: { error?: { message?: string } | null }): void {
  if (res.error) throw new Error(`digest: could not read ${what}: ${res.error.message ?? 'unknown error'}`)
}

/** Row ceiling per digest read; past it the read is named in `DigestData.truncated`. */
const MAX_DIGEST_ROWS = 50_000
/** Newest-run reads in flight at once: one per app and hole-check gate. */
const RUN_READ_CONCURRENCY = 10

/**
 * Every row of one digest read, paged past the server's row cap. A failed
 * read throws (the callers send nothing); a read cut short at its ceiling is
 * named in `truncated`, so its counts are shown as lower bounds.
 */
async function readAllOrThrow<T>(
  what: string,
  truncated: string[],
  fetchPage: (from: number, to: number, count: PageCount) => PromiseLike<PageResult<T>>,
): Promise<T[]> {
  try {
    const read = await readAllPages<T>(fetchPage, { what, maxRows: MAX_DIGEST_ROWS })
    if (read.truncated) truncated.push(what)
    return read.rows
  } catch (err) {
    const detail = err instanceof PagedReadError ? err.message.slice(what.length + 2) : err instanceof Error ? err.message : String(err)
    throw new Error(`digest: could not read ${what}: ${detail}`)
  }
}

type RunRow = { id: string; project_id: string; gate: string; status: string; summary: { errored?: number } | null }
const DIGEST_RADAR_GATES = ['portfolio_radar', 'portfolio_radar_ci', 'portfolio_radar_vulns']

/** product_funnel conversion windows for the team funnel definition (same values as api events-admin FUNNEL_WINDOWS). */
const GTM_WINDOWS: Record<string, string> = { '1h': '1 hour', '1d': '1 day', '7d': '7 days', '30d': '30 days' }
const GTM_CONCURRENCY = 4

/** True on the organization's weekly-line weekday (UTC). Null means never. */
export function isGtmDay(weekday: number | null | undefined, now: Date): boolean {
  return typeof weekday === 'number' && weekday === now.getUTCDay()
}

/**
 * Each app's signups and activations over the 7 days before `now`, run over
 * the team funnel (org_funnel_definitions) with the product_funnel RPC.
 * No funnel: an empty map (no weekly lines). An app with product events off
 * gets no line. A failed RPC is an `error` line, never zeros.
 */
export async function collectGtmLines(db: Db, organizationId: string, projectIds: readonly string[], now: Date): Promise<Map<string, DigestGtmLine>> {
  const out = new Map<string, DigestGtmLine>()
  if (projectIds.length === 0) return out
  const defRes = await db.from('org_funnel_definitions').select('steps, conversion_window').eq('organization_id', organizationId).maybeSingle()
  failOnReadError('the team funnel', defRes)
  const def = defRes.data as { steps?: string[]; conversion_window?: string } | null
  const steps = def?.steps ?? []
  if (steps.length < 2) return out
  const settings = await projectsWithoutEvents(db, projectIds)
  failOnReadError('product event settings', settings)
  const { off } = settings
  const from = new Date(now.getTime() - 7 * 86400_000).toISOString()
  await mapBounded(projectIds.filter((id) => !off.has(id)), GTM_CONCURRENCY, async (projectId) => {
    const { data, error } = await db.rpc('product_funnel', {
      p_project_id: projectId,
      p_steps: steps,
      p_from: from,
      p_to: now.toISOString(),
      p_window: GTM_WINDOWS[def?.conversion_window ?? '7d'] ?? '7 days',
      p_breakdown: null,
    })
    if (error) {
      out.set(projectId, { state: 'error' })
      return
    }
    const s = ((data as { steps?: Array<{ converted?: number | string }> } | null)?.steps) ?? []
    const signups = Number(s[0]?.converted ?? 0) || 0
    const activated = Number(s[s.length - 1]?.converted ?? 0) || 0
    out.set(projectId, {
      state: 'ok',
      firstStep: steps[0],
      lastStep: steps[steps.length - 1],
      signups,
      activated,
      pct: signups > 0 ? Math.round((1000 * activated) / signups) / 10 : null,
    })
  })
  return out
}

/**
 * Read what the digest needs for every project of the organization. Throws when a read fails.
 * `gtm` adds the weekly funnel line per app.
 */
export async function collectDigest(db: Db, organizationId: string, now: Date, opts: { gtm?: boolean } = {}): Promise<DigestData> {
  const truncated: string[] = []
  const orgRes = await db.from('organizations').select('name').eq('id', organizationId).maybeSingle()
  failOnReadError('organization', orgRes)
  const rows = await readAllOrThrow<{ id: string; name: string | null; slug: string | null }>('projects', truncated, (from, to, count) =>
    db.from('projects').select('id, name, slug', { count }).eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to))
  const ids = rows.map((p) => p.id)
  const day = new Date(now.getTime() - 86400_000).toISOString()
  const week = new Date(now.getTime() - 8 * 86400_000).toISOString()

  type ProjectRef = { project_id: string; source?: string | null }
  type SpendRow = { project_id: string; cost_usd: number | string | null; created_at: string }
  // The newest run of each hole-check gate, one row per app and gate. A window
  // read over every app's runs could be cut short at its row ceiling and drop
  // an app's newest run; a fallback over older runs then read a stale one.
  const runKeys = ids.flatMap((projectId) => DIGEST_RADAR_GATES.map((gate) => ({ projectId, gate })))
  const newestRuns = (): Promise<RunRow[]> => mapWithConcurrency(runKeys, RUN_READ_CONCURRENCY, async ({ projectId, gate }) => {
    const res = await db.from('gate_runs').select('id, project_id, gate, status, summary, started_at').eq('project_id', projectId).eq('gate', gate)
      .order('started_at', { ascending: false }).order('id', { ascending: true }).limit(1).maybeSingle()
    failOnReadError('hole-check runs', res)
    return (res.data as RunRow | null) ?? null
  }).then((rows) => rows.filter((r): r is RunRow => r !== null))
  const [reports, openReports, latestRuns, drafts, published, spend] = ids.length
    ? await Promise.all([
      readAllOrThrow<ProjectRef>('reports', truncated, (from, to, count) =>
        db.from('reports').select('id, project_id', { count }).in('project_id', ids).or(NO_UPKEEP_REPORTS).gte('created_at', day).order('id', { ascending: true }).range(from, to)),
      readAllOrThrow<ProjectRef>('open reports', truncated, (from, to, count) =>
        openBugsAndUpdatesQuery<{ order: (c: string, o: { ascending: boolean }) => { range: (f: number, t: number) => PromiseLike<PageResult<ProjectRef>> } }>(
          db as never, ids, { columns: 'id, project_id, source', rowCount: count },
        ).order('id', { ascending: true }).range(from, to)),
      newestRuns(),
      readAllOrThrow<ProjectRef>('draft releases', truncated, (from, to, count) =>
        db.from('releases').select('id, project_id', { count }).in('project_id', ids).eq('status', 'draft').order('id', { ascending: true }).range(from, to)),
      readAllOrThrow<ProjectRef>('releases', truncated, (from, to, count) =>
        db.from('releases').select('id, project_id', { count }).in('project_id', ids).eq('status', 'published').gte('published_at', day).order('id', { ascending: true }).range(from, to)),
      readAllOrThrow<SpendRow>('AI calls', truncated, (from, to, count) =>
        db.from('llm_invocations').select('id, project_id, cost_usd, created_at', { count }).in('project_id', ids).gte('created_at', week).order('id', { ascending: true }).range(from, to)),
    ])
    : [[], [], [], [], [], []] as [ProjectRef[], ProjectRef[], RunRow[], ProjectRef[], ProjectRef[], SpendRow[]]

  // However old, an app's newest run counts: never "not checked yet" while it has one.
  const latestRun = new Map<string, { id: string; project_id: string; failed: boolean; skipped: boolean }>()
  for (const r of latestRuns) {
    latestRun.set(`${r.project_id}:${r.gate}`, { id: r.id, project_id: r.project_id, failed: r.status === 'error' || Number(r.summary?.errored ?? 0) > 0, skipped: r.status === 'skipped' })
  }
  const runIds = [...latestRun.values()].map((r) => r.id)
  const findings = runIds.length
    ? await readAllOrThrow<{ project_id: string; severity: string }>('hole-check findings', truncated, (from, to, count) =>
      db.from('gate_findings').select('id, project_id, severity', { count }).in('gate_run_id', runIds).eq('allowlisted', false).order('id', { ascending: true }).range(from, to))
    : []

  const countFor = (list: readonly ProjectRef[], id: string) => list.filter((r) => r.project_id === id).length
  const gtm = opts.gtm ? await collectGtmLines(db, organizationId, ids, now) : new Map<string, DigestGtmLine>()
  return {
    organizationId,
    organizationName: (orgRes.data as { name?: string | null } | null)?.name ?? null,
    generatedAt: now.toISOString(),
    truncated,
    projects: rows.map((p) => {
      const f = findings.filter((x) => x.project_id === p.id)
      const mine = openReports.filter((r) => r.project_id === p.id && !isLibraryUpdate(r.source))
      const calls = spend.filter((c) => c.project_id === p.id)
      const last24 = calls.filter((c) => c.created_at >= day).reduce((n, c) => n + (Number(c.cost_usd) || 0), 0)
      const prior = calls.filter((c) => c.created_at < day).reduce((n, c) => n + (Number(c.cost_usd) || 0), 0)
      return {
        projectId: p.id,
        name: p.name ?? p.slug ?? p.id.slice(0, 8),
        newReports24h: countFor(reports, p.id),
        openReports: mine.length,
        libraryUpdates: countFor(openReports, p.id) - mine.length,
        openAutomated: mine.filter((r) => isAutomatedReportSource(r.source)).length,
        openFromPeople: mine.filter((r) => !isAutomatedReportSource(r.source)).length,
        radar: {
          error: f.filter((x) => x.severity === 'error').length,
          warn: f.filter((x) => x.severity === 'warn').length,
          // A skipped run (every check undecided) did not check anything.
          checked: [...latestRun.values()].some((r) => r.project_id === p.id && !r.failed && !r.skipped),
          failed: [...latestRun.values()].some((r) => r.project_id === p.id && r.failed),
        },
        draftReleases: countFor(drafts, p.id),
        publishedReleases24h: countFor(published, p.id),
        spend: { last24hUsd: Math.round(last24 * 100) / 100, avgPrior7dUsd: Math.round((prior / 7) * 100) / 100 },
        gtm: gtm.get(p.id) ?? null,
      }
    }),
  }
}

export interface DigestSettings {
  organization_id: string
  enabled: boolean
  slack_project_id: string | null
  /** Each names a project whose configured Discord / Teams webhook or bound Telegram chats get the digest. */
  discord_project_id?: string | null
  teams_project_id?: string | null
  telegram_project_id?: string | null
  email: boolean
  web_push: boolean
}

export type DigestChannel = 'slack' | 'discord' | 'teams' | 'telegram' | 'email' | 'web_push'

export interface DeliveryDeps {
  sendSlack: (db: Db, projectId: string, text: string) => Promise<{ ok: boolean; error?: string }>
  /** Through the project's existing Discord / Teams webhook. */
  sendDiscord: (db: Db, projectId: string, title: string, body: string) => Promise<{ ok: boolean; error?: string }>
  sendTeams: (db: Db, projectId: string, title: string, body: string) => Promise<{ ok: boolean; error?: string }>
  /** Through the project's Telegram bot, to every chat bound to the project. */
  sendTelegram: (db: Db, projectId: string, text: string) => Promise<{ sent: number; error?: string }>
  sendEmail: (to: string, subject: string, text: string) => Promise<{ ok: boolean; error?: string }>
  sendPush: (db: Db, userId: string, title: string, body: string) => Promise<{ sent: number; error?: string }>
  /**
   * Owner and admin emails of the organization (never logged). Throws when the
   * members cannot be read; a person whose email lookup failed has `emailError`.
   */
  adminRecipients: (db: Db, organizationId: string) => Promise<Array<{ userId: string; email: string | null; emailError?: string }>>
}

export interface DeliveryResult {
  status: 'sent' | 'partial' | 'failed' | 'nothing_to_send'
  channels: Array<{ channel: DigestChannel; ok: boolean; detail: string }>
}

/** Post to every switched-on channel. One channel failing never stops the others. */
export async function deliverDigest(db: Db, settings: DigestSettings, digest: ComposedDigest, deps: DeliveryDeps): Promise<DeliveryResult> {
  if (!digest.hasContent) return { status: 'nothing_to_send', channels: [] }
  const channels: DeliveryResult['channels'] = []
  if (settings.slack_project_id) {
    const r = await deps.sendSlack(db, settings.slack_project_id, digest.text).catch((e) => ({ ok: false, error: noAnswer('Slack', e, { address: false }) }))
    channels.push({ channel: 'slack', ok: r.ok, detail: r.ok ? 'posted' : (r.error ?? 'failed').slice(0, 200) })
  }
  // Discord and Teams get the title separately; the body is the rest of the text.
  const body = digest.text.split('\n').slice(1).join('\n')
  if (settings.discord_project_id) {
    const r = await deps.sendDiscord(db, settings.discord_project_id, digest.title, body).catch((e) => ({ ok: false, error: noAnswer('Discord', e, { address: false }) }))
    channels.push({ channel: 'discord', ok: r.ok, detail: r.ok ? 'posted' : (r.error ?? 'failed').slice(0, 200) })
  }
  if (settings.teams_project_id) {
    const r = await deps.sendTeams(db, settings.teams_project_id, digest.title, body).catch((e) => ({ ok: false, error: noAnswer('Microsoft Teams', e, { address: false }) }))
    channels.push({ channel: 'teams', ok: r.ok, detail: r.ok ? 'posted' : (r.error ?? 'failed').slice(0, 200) })
  }
  if (settings.telegram_project_id) {
    const r = await deps.sendTelegram(db, settings.telegram_project_id, digest.text).catch((e) => ({ sent: 0, error: noAnswer('Telegram', e, { address: false }) }))
    channels.push({ channel: 'telegram', ok: r.sent > 0, detail: r.sent > 0 ? `${r.sent} chat${r.sent === 1 ? '' : 's'}` : (r.error ?? 'no chat is bound to that project').slice(0, 200) })
  }
  if (settings.email || settings.web_push) {
    let people: Awaited<ReturnType<DeliveryDeps['adminRecipients']>> = []
    let peopleError: string | null = null
    try {
      people = await deps.adminRecipients(db, settings.organization_id)
    } catch (e) {
      peopleError = `the owners and admins could not be read: ${cleanText((e as Error)?.message ?? e).slice(0, 120)}`
    }
    if (peopleError) {
      if (settings.email) channels.push({ channel: 'email', ok: false, detail: peopleError })
      if (settings.web_push) channels.push({ channel: 'web_push', ok: false, detail: peopleError })
    }
    if (settings.email && !peopleError) {
      const withEmail = people.filter((p) => p.email)
      const lookupFailed = people.filter((p) => !p.email && p.emailError).length
      let ok = 0
      let lastErr = ''
      for (const p of withEmail) {
        const r = await deps.sendEmail(p.email!, digest.title, digest.text).catch((e) => ({ ok: false, error: noAnswer('The mail service', e, { address: false }) }))
        if (r.ok) ok++
        else lastErr = r.error ?? 'failed'
      }
      const wanted = withEmail.length + lookupFailed
      const lookupNote = lookupFailed > 0 ? `; ${lookupFailed} email${lookupFailed === 1 ? '' : 's'} could not be read` : ''
      channels.push({
        channel: 'email',
        ok: wanted > 0 && ok === wanted,
        detail: wanted === 0 ? 'no owner or admin email' : `${ok}/${wanted} sent${lookupNote}${lastErr ? `; ${lastErr.slice(0, 120)}` : ''}`,
      })
    }
    if (settings.web_push && !peopleError) {
      let sent = 0
      let lastErr = ''
      for (const p of people) {
        const r = await deps.sendPush(db, p.userId, digest.title, digest.lines.slice(0, 3).join('\n') || 'Open the portfolio for today\'s summary.').catch((e) => ({ sent: 0, error: noAnswer('The push service', e, { address: false }) }))
        sent += r.sent
        if (r.error) lastErr = r.error
      }
      channels.push({ channel: 'web_push', ok: sent > 0, detail: sent > 0 ? `${sent} device${sent === 1 ? '' : 's'}` : (lastErr || 'no subscribed devices') })
    }
  }
  if (channels.length === 0) return { status: 'failed', channels: [{ channel: 'slack', ok: false, detail: 'no channel is switched on' }] }
  const okCount = channels.filter((c) => c.ok).length
  return { status: okCount === channels.length ? 'sent' : okCount > 0 ? 'partial' : 'failed', channels }
}

/** Due when enabled, in its hour, and not yet sent today (UTC). `force` skips the hour and day checks. */
export function isDigestDue(row: { enabled: boolean; send_hour_utc: number; last_sent_at: string | null }, now: Date, force = false): boolean {
  if (!row.enabled) return false
  if (force) return true
  if (row.send_hour_utc !== now.getUTCHours()) return false
  if (!row.last_sent_at) return true
  const startOfDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return Date.parse(row.last_sent_at) < startOfDay
}
