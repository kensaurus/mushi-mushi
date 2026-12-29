/**
 * FILE: packages/server/supabase/functions/_shared/modernizer-known.ts
 * PURPOSE: What library-modernizer does with an upgrade it has seen before.
 *
 * REGRESSION (2026-12-29): findings were unique per exact version, so @sentry/react 11.27, 11.28 and
 * 11.29 became three reports, and Capacitor 9 came back with every patch release although it was
 * closed with "Not now: to be looked at again on 2027-03-31".
 *
 *   - an open report about the package: its versions move, no second report;
 *   - the same target (major, or 0.x minor) closed without a fix: a no. It is asked again only on
 *     the date the closing note names, or for the next target;
 *   - a finding that never had a report: its versions move.
 *
 * Pure apart from `readKnownUpgrades`, which takes its database.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { FIXED_REPORT_STATUSES, upgradeWord } from './modernization-dispatch.ts'
import { parseSemver, type UpgradeCandidate } from './modernizer-versions.ts'
import { OPEN_REPORT_STATUSES } from './open-bugs.ts'
import { CLOSED_NOTE_PREFIX } from './report-close-reasons.ts'

export interface KnownUpgrade {
  id: string
  dep_name: string
  suggested_version: string | null
  status: string
  severity: string | null
  report: { id: string; status: string; description: string | null; ownText: boolean } | null
  /** The latest "not now" date (YYYY-MM-DD) in the report's closing notes. */
  notBefore: string | null
}

export type UpgradeStep =
  | { do: 'propose' }
  | { do: 'nothing' }
  | { do: 'move'; finding: KnownUpgrade }

/** The release line an upgrade goes to: the major, or 0.minor before 1.0, where a minor breaks. */
export function upgradeLine(version: string | null): string | null {
  const v = parseSemver(version ?? '')
  return v ? (v.major > 0 ? String(v.major) : `0.${v.minor}`) : null
}

/** The date of a closing note such as "Not now: to be looked at again on 2027-03-31."; null when it names none. */
export function notBeforeDate(note: string): string | null {
  if (!note.startsWith(CLOSED_NOTE_PREFIX)) return null
  const date = /\bnot now\b[^\n]*?\b(\d{4}-\d{2}-\d{2})\b/i.exec(note)?.[1] ?? null
  return date && Number.isFinite(Date.parse(date)) ? date : null
}

/** What to do with one candidate, given every finding Mushi Mushi holds for that package in that repo. */
export function upgradeStep(candidate: UpgradeCandidate, known: readonly KnownUpgrade[], today: string): UpgradeStep {
  const mine = known.filter((k) => k.dep_name === candidate.name)
  const moveTo = (k: KnownUpgrade): UpgradeStep => (k.suggested_version === candidate.latest ? { do: 'nothing' } : { do: 'move', finding: k })

  const open = mine.filter((k) => k.report && (OPEN_REPORT_STATUSES as readonly string[]).includes(k.report.status))
  if (open.length > 0) return open.some((k) => k.suggested_version === candidate.latest) ? { do: 'nothing' } : moveTo(open[0])

  const line = upgradeLine(candidate.latest)
  const same = mine.filter((k) => upgradeLine(k.suggested_version) === line)
  // Somebody is working on it: leave it alone.
  if (same.some((k) => k.report && !['dismissed', ...FIXED_REPORT_STATUSES].includes(k.report.status))) return { do: 'nothing' }
  if (same.some((k) => k.report?.status === 'dismissed' || k.status === 'dismissed')) {
    const until = same.map((k) => k.notBefore).filter((d): d is string => d !== null).sort().pop()
    return until !== undefined && until <= today ? { do: 'propose' } : { do: 'nothing' }
  }
  const quiet = same.find((k) => !k.report && k.status === 'pending' && k.severity === 'minor')
  return quiet ? moveTo(quiet) : { do: 'propose' }
}

/** The report's own text with the new versions in its first line; the rest stays as it was written. */
export function movedDescription(description: string, name: string, installed: string, latest: string): string {
  const rest = description.includes('\n') ? description.slice(description.indexOf('\n')) : ''
  return `[Library Modernization] ${name} ${installed} \u2192 ${latest}${rest}`
}

/** Every finding of these packages in this repo with its report and closing notes. Throws when a read fails: a guess would file twice. */
export async function readKnownUpgrades(db: SupabaseClient, projectId: string, repoId: string, names: readonly string[]): Promise<KnownUpgrade[]> {
  if (names.length === 0) return []
  const { data: findings, error } = await db
    .from('modernization_findings')
    .select('id, dep_name, suggested_version, status, severity, related_report_id')
    .eq('project_id', projectId)
    .eq('repo_id', repoId)
    .in('dep_name', [...names])
    .order('detected_at', { ascending: false })
    .limit(1000)
  if (error) throw new Error(`modernization_findings read failed: ${error.message}`)
  const rows = (findings ?? []) as Array<{ id: string; dep_name: string; suggested_version: string | null; status: string; severity: string | null; related_report_id: string | null }>
  const ids = [...new Set(rows.map((r) => r.related_report_id).filter((id): id is string => id !== null))]
  const reports = new Map<string, NonNullable<KnownUpgrade['report']>>()
  const notBefore = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100)
    const [found, notes] = await Promise.all([
      db.from('reports').select('id, status, description, reporter_token_hash').eq('project_id', projectId).in('id', part),
      db.from('report_comments').select('report_id, body').eq('project_id', projectId).in('report_id', part).eq('author_kind', 'admin').like('body', `${CLOSED_NOTE_PREFIX}%`),
    ])
    if (found.error) throw new Error(`reports read failed: ${found.error.message}`)
    if (notes.error) throw new Error(`report_comments read failed: ${notes.error.message}`)
    for (const r of (found.data ?? []) as Array<{ id: string; status: string; description: string | null; reporter_token_hash: string | null }>) {
      reports.set(r.id, { id: r.id, status: r.status, description: r.description, ownText: r.reporter_token_hash === 'cron:library-modernizer' })
    }
    for (const n of (notes.data ?? []) as Array<{ report_id: string; body: string }>) {
      const date = notBeforeDate(n.body)
      if (date && date > (notBefore.get(n.report_id) ?? '')) notBefore.set(n.report_id, date)
    }
  }
  return rows.map((r) => ({
    id: r.id,
    dep_name: r.dep_name,
    suggested_version: r.suggested_version,
    status: r.status,
    severity: r.severity,
    report: r.related_report_id ? reports.get(r.related_report_id) ?? null : null,
    notBefore: r.related_report_id ? notBefore.get(r.related_report_id) ?? null : null,
  }))
}

/** Give a known finding, and the report it wrote, the newest version. Returns the first error, or null. */
export async function moveUpgrade(db: SupabaseClient, finding: KnownUpgrade, to: UpgradeCandidate): Promise<string | null> {
  const { error } = await db.from('modernization_findings').update({ current_version: to.installed, suggested_version: to.latest }).eq('id', finding.id)
  if (error) return error.message
  if (!finding.report?.ownText || !finding.report.description) return null
  const { error: reportErr } = await db
    .from('reports')
    .update({
      description: movedDescription(finding.report.description, to.name, to.installed, to.latest),
      // From 0.29 to 1.0 "may need changes" is no longer the right word.
      ...(finding.severity ? { summary: `Update ${to.name} (${upgradeWord(finding.severity, to.installed, to.latest)})` } : {}),
    })
    .eq('id', finding.report.id)
    .eq('status', finding.report.status)
  return reportErr?.message ?? null
}
