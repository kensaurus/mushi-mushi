/**
 * FILE: apps/admin/src/lib/auditView.ts
 * PURPOSE: Pure view logic for the audit log (round-2 review 2026-11-18):
 *          consecutive identical rows collapse into one ("settings.updated ×4"),
 *          the Overview shows only the newest few groups, the pager hides when
 *          there is one page, and a zero count is drawn neutral, not red.
 *          Event codes and resource ids are shown as plain-English labels
 *          (a fix names its pull request or report) so the log is readable.
 */

import { bugTitle } from './plainTitle'

export interface AuditRowLike {
  id: string
  action: string
  resource_type: string
  resource_id: string | null
  actor_id: string | null
  actor_email: string | null
  actor_name?: string | null
  actor_display_email?: string | null
  created_at: string
}

/** A name or email, never a raw id ("Unnamed actor" when only an id exists). */
export function auditActorLabel(e: AuditRowLike): string {
  return e.actor_name ?? e.actor_display_email ?? e.actor_email ?? (e.actor_id ? 'Unnamed actor' : 'system')
}

export interface AuditGroup<T extends AuditRowLike> {
  /** The newest entry's id: stable while the group's head row stays the same. */
  id: string
  /** The newest entry; its action, actor and resource stand for the group. */
  first: T
  /** Newest first, as the server sent them. */
  entries: T[]
}

function sameRun(a: AuditRowLike, b: AuditRowLike): boolean {
  return (
    a.action === b.action &&
    a.resource_type === b.resource_type &&
    (a.resource_id ?? '') === (b.resource_id ?? '') &&
    auditActorLabel(a) === auditActorLabel(b)
  )
}

/**
 * Collapse runs of consecutive rows with the same action, resource and actor.
 * Only neighbours merge: the same change made again after something else
 * happened stays a separate row, so the order of events is never rewritten.
 */
export function groupAuditRuns<T extends AuditRowLike>(logs: readonly T[]): AuditGroup<T>[] {
  const groups: AuditGroup<T>[] = []
  for (const entry of logs) {
    const last = groups[groups.length - 1]
    if (last && sameRun(last.first, entry)) last.entries.push(entry)
    else groups.push({ id: entry.id, first: entry, entries: [entry] })
  }
  return groups
}

/** How many groups the Overview tab shows before "Open the full log". */
export const AUDIT_OVERVIEW_ROWS = 5

/** The pager only earns its place when there is more than one page. */
export function auditPagerVisible(totalPages: number): boolean {
  return totalPages > 1
}

/** Failure / warning counts: coloured only when there is something to see. */
export function auditCountTone(kind: 'failure' | 'warning', count: number): 'danger' | 'warn' | 'neutral' {
  if (count <= 0) return 'neutral'
  return kind === 'failure' ? 'danger' : 'warn'
}

const ACRONYMS = new Set(['ai', 'api', 'byok', 'ci', 'dsar', 'id', 'ip', 'mcp', 'pr', 'rls', 'sdk', 'soc2', 'sql', 'sso', 'url', 'ux'])

/** "api_key.created" → "API key created". An empty code stays empty. */
function humanizeAuditCode(code: string): string {
  const words = code
    .split(/[._\-\s]+/)
    .filter(Boolean)
    .map((word) => (ACRONYMS.has(word.toLowerCase()) ? word.toUpperCase() : word.toLowerCase()))
  if (words.length === 0) return code
  const [first, ...rest] = words
  const head = ACRONYMS.has(first.toLowerCase()) ? first.toUpperCase() : first.charAt(0).toUpperCase() + first.slice(1)
  return [head, ...rest].join(' ')
}

/** Events whose dotted code does not read as a sentence on its own. */
const ACTION_PHRASES: Record<string, string> = {
  'fix.reviewed': 'Reviewed a fix',
  'fix.attempted': 'Started a fix',
  'fix.merge': 'Merged a fix',
  'fix.dispatched': 'Sent a fix',
  'fix.applied': 'Applied a fix',
  'fix.failed': 'A fix failed',
  'fix_dispatch.cancelled': 'Cancelled a queued fix',
}

/** `fix.reviewed` is logged for two different requests; the metadata says which. */
const FIX_REVIEW_KIND: Record<string, string> = {
  verification_rerun: 'Re-checked a fix',
  agent_pr_review_rerun: 'Re-ran the review of a fix',
}

/** A stored code is data: `constructor` must not read a function off the table's prototype. */
function own(table: Record<string, string>, code: string): string | undefined {
  return Object.hasOwn(table, code) ? table[code] : undefined
}

/**
 * What the row's action means. The stored code stays the filter and the
 * tooltip; the label is what a person reads.
 */
export function auditActionLabel(action: string, metadata?: Record<string, unknown> | null): string {
  if (action === 'fix.reviewed') {
    const requested = metadata?.requested
    const kind = typeof requested === 'string' ? own(FIX_REVIEW_KIND, requested) : undefined
    if (kind) return kind
  }
  return own(ACTION_PHRASES, action) ?? humanizeAuditCode(action)
}

const RESOURCE_NOUNS: Record<string, string> = {
  fix_attempt: 'Fix',
  fix_dispatch_job: 'Queued fix',
  project_api_key: 'API key',
  api_key: 'API key',
  github_repo: 'Repository',
  project_repo: 'Repository',
  project_settings: 'Settings',
  pull_request: 'Pull request',
  work_host: 'Worker',
  work_lane: 'Worker lane',
  work_queue: 'Worker queue',
  work_claim: 'Worker run',
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The short id: the first 8 hex characters, the same cut the API uses. */
function reportShortId(id: string): string {
  return id.replace(/-/g, '').slice(0, 8)
}

function pullNumber(metadata: Record<string, unknown> | null | undefined): string | null {
  const value = metadata?.pr_number
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value.trim())) return value.trim()
  return null
}

function reportIdOf(metadata: Record<string, unknown> | null | undefined): string | null {
  const value = metadata?.report_id
  return typeof value === 'string' && UUID_RE.test(value.trim()) ? value.trim() : null
}

/** The name the change itself recorded: a persona, a key's label, a worker lane, an invited address. */
function recordedName(metadata: Record<string, unknown> | null | undefined): string | null {
  for (const field of ['name', 'label', 'lane', 'email']) {
    const value = metadata?.[field]
    if (typeof value === 'string' && value.trim() && !UUID_RE.test(value.trim())) {
      const name = value.trim()
      return name.length > 64 ? `${name.slice(0, 61)}…` : name
    }
  }
  return null
}

export interface AuditResourceView {
  /** Noun, plus the pull request, and the report's title (or its short id when there is none to show). */
  label: string
  /** Full title when there is one, then the stored type and ids, for the hover text. */
  title: string
  /** The report this row is about, when the id is one. */
  href: string | null
}

/**
 * The resource column. The report's title says what the row is about (report
 * 0dd17364); the server sends it only for a report the reader may open. Without
 * one, the pull-request number or the report's short id says which fix, and the
 * link opens that report. With neither, the name the change recorded, else only
 * the kind: a cut-off uuid told nobody anything (2026-12-24). The full ids are
 * in the hover text and in the opened row.
 * A readable id (a repository, a provider slug) is kept as written.
 */
export function auditResourceView(entry: {
  resource_type: string
  resource_id: string | null
  metadata?: Record<string, unknown> | null
  report_id?: string | null
  report_title?: string | null
}): AuditResourceView {
  const noun = own(RESOURCE_NOUNS, entry.resource_type) ?? humanizeAuditCode(entry.resource_type)
  const ownId = entry.resource_id?.trim() || null
  const reportId = reportIdOf(entry.metadata) ?? (entry.resource_type === 'report' && ownId && UUID_RE.test(ownId) ? ownId : null) ?? (entry.report_id || null)
  const fullTitle = (reportId && entry.report_title?.trim()) || null
  const pr = pullNumber(entry.metadata)
  let detail: string | null = null
  if (fullTitle) detail = pr ? `PR #${pr} · ${bugTitle(fullTitle)}` : bugTitle(fullTitle)
  else if (pr) detail = `PR #${pr}`
  else if (reportId) detail = entry.resource_type === 'report' ? reportShortId(reportId) : `report ${reportShortId(reportId)}`
  else if (ownId && !UUID_RE.test(ownId)) detail = ownId.length > 64 ? `${ownId.slice(0, 61)}…` : ownId
  else detail = recordedName(entry.metadata)
  const stored = ownId ? `${entry.resource_type} ${ownId}` : entry.resource_type
  const reportLine = fullTitle && reportId !== ownId ? `report ${reportId}` : null
  return {
    label: detail ? `${noun} · ${detail}` : noun,
    title: [fullTitle, stored, reportLine].filter(Boolean).join('\n'),
    href: reportId ? `/reports/${reportId}` : null,
  }
}
