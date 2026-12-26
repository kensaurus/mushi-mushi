/**
 * FILE: apps/admin/src/lib/bugGroups.ts
 * PURPOSE: The groups on Similar bugs: read from GET /v1/admin/groups, named, and put in words.
 *          Every number comes from the reports in the group (server _shared/report-group-view.ts).
 *          A group is made by likeness of text or by a person, never by a checked cause, so no
 *          sentence here claims one.
 */

import { CONFIRMED_WORD, LIVE_WORD } from './doneWords'
import { pluralizeWithCount, reportHeadline } from './format'
import { plainTitle } from './plainTitle'

export type GroupReportState = 'open' | 'fixing' | 'fixed' | 'dismissed' | 'guess'

export interface GroupReport {
  id: string
  title?: string | null
  summary: string | null
  severity: string | null
  status: string
  created_at: string
  closed_reason?: string | null
  state: GroupReportState
  /** Opened again after it was closed. */
  came_back: boolean
  /** The part of the app it names. */
  part: string | null
  /** The page of the app it names; never a tracker's address. */
  page: string | null
}

export interface BugGroup {
  id: string
  project_id: string
  title: string | null
  canonical_report_id: string | null
  members: number
  open: number
  fixing: number
  fixed: number
  dismissed: number
  guess: number
  /** How many were opened again after they were closed, whatever they are now. */
  came_back: number
  newest_at: string
  can_merge: boolean
  reports: GroupReport[]
}

export interface GroupsAnswer {
  groups?: Array<Partial<Omit<BugGroup, 'reports'>> & { id: string; project_id: string; reports?: Array<Partial<GroupReport> & { id: string; status: string }> }>
  truncated?: boolean
}

const FIXED = new Set(['fixed', 'resolved', 'verified', 'completed'])

function stateOf(status: string): GroupReportState {
  if (FIXED.has(status)) return 'fixed'
  if (status === 'dismissed') return 'dismissed'
  return status === 'fixing' || status === 'in_progress' ? 'fixing' : 'open'
}

/** The answer as groups of two or more. A server one release behind sends no counts: they are made here. */
export function readGroups(answer: GroupsAnswer | null | undefined): BugGroup[] {
  return (answer?.groups ?? []).flatMap((g) => {
    const reports: GroupReport[] = (g.reports ?? []).map((r) => ({
      id: r.id, title: r.title ?? null, summary: r.summary ?? null, severity: r.severity ?? null, status: r.status,
      created_at: r.created_at ?? '', closed_reason: r.closed_reason ?? null, state: r.state ?? stateOf(r.status), came_back: r.came_back ?? false, part: r.part ?? null, page: r.page ?? null,
    }))
    const count = (s: GroupReportState) => g[s] ?? reports.filter((r) => r.state === s).length
    const members = g.members ?? reports.length
    if (members < 2) return []
    return [{
      id: g.id, project_id: g.project_id, title: g.title ?? null, canonical_report_id: g.canonical_report_id ?? null, members,
      open: count('open'), fixing: count('fixing'), fixed: count('fixed'), dismissed: count('dismissed'), guess: count('guess'),
      came_back: g.came_back ?? reports.filter((r) => r.came_back).length,
      newest_at: g.newest_at ?? reports.reduce((max, r) => (r.created_at > max ? r.created_at : max), ''),
      can_merge: g.can_merge ?? false, reports,
    }]
  }).sort((a, b) => Number(isStillOpen(b)) - Number(isStillOpen(a)) || b.members - a.members || b.newest_at.localeCompare(a.newest_at))
}

export const isStillOpen = (g: Pick<BugGroup, 'open' | 'fixing'>) => g.open + g.fixing > 0

/** An error's own text, not a sentence a person would say. */
const RAW = /^(?:unhandled\s+)?\w*(?:error|exception)\b(?::| in \w+\()|<!doctype|<html|\/var\/|\{\s*"|\bat \w+ \(|^[A-Z]\w+Error\b/i

/** One line for a report: what the Bugs page calls it, or the plain half of "error text — what it means". */
export function reportName(r: Pick<GroupReport, 'title' | 'summary'>): { name: string; raw: string | null } {
  const text = (r.title?.trim() || r.summary?.trim() || '').replace(/\s+/g, ' ').replace(/^\/\S*: (?=\S)/, '')
  const head = reportHeadline(text)
  if (!RAW.test(head)) return { name: plainTitle(head, 120), raw: null }
  const from = r.summary ?? text
  const at = from.indexOf(' — ')
  const tail = at < 0 ? '' : plainTitle(from.slice(at + 3), 120)
  // A summary is cut at a length, so its plain half can be a stump ("The function threw a…").
  const stump = tail.endsWith('…') && tail.length < 60
  return tail && !stump && !RAW.test(tail) ? { name: tail, raw: head } : { name: head, raw: null }
}

/** What a group is called: its main report's name, else the first of its reports that has a plain one. */
export function groupName(g: Pick<BugGroup, 'title' | 'canonical_report_id' | 'reports'>): { name: string; raw: string | null } {
  const main = g.reports.find((r) => r.id === g.canonical_report_id)
  const named = (main ? [main, ...g.reports] : g.reports).map(reportName).filter((n) => n.name)
  const plain = named.find((n) => !RAW.test(n.name))
  if (plain) return plain
  const stored = g.title?.replace(/^Group:\s*/i, '').replace(/\s+/g, ' ').trim()
  return named[0] ?? { name: stored || 'Reports without a name', raw: null }
}

const SEVERITIES = ['critical', 'high', 'medium', 'low']

/** The worst severity: of the open reports while some are open, else of all. */
export function groupSeverity(g: BugGroup): string | null {
  const open = g.reports.filter((r) => r.state === 'open' || r.state === 'fixing')
  const seen = new Set((open.length > 0 ? open : g.reports).map((r) => r.severity))
  return SEVERITIES.find((s) => seen.has(s)) ?? null
}

/** The bar's parts and the words beside it, in the order a person needs them. */
export function groupStates(g: BugGroup): Array<{ state: GroupReportState; count: number; words: string }> {
  const confirmed = g.reports.filter((r) => r.status === 'verified').length
  const live = confirmed === g.fixed ? CONFIRMED_WORD : LIVE_WORD
  const all: Array<[GroupReportState, number, string]> = [
    ['open', g.open, 'open'],
    ['fixing', g.fixing, 'being fixed'],
    ['fixed', g.fixed, live.toLowerCase()],
    ['dismissed', g.dismissed, 'dismissed'],
    ['guess', g.guess, g.guess === 1 ? 'signal' : 'signals'],
  ]
  return all.filter(([, n]) => n > 0).map(([state, count, word]) => ({ state, count, words: `${count} ${word}` }))
}

export interface GroupPlace {
  kind: 'part' | 'page'
  name: string
  reports: number
}

/** Where the bug shows, from the group's own reports: the parts and the pages they name, most named first. */
export function groupPlaces(reports: readonly GroupReport[]): GroupPlace[] {
  const seen = new Map<string, GroupPlace>()
  for (const r of reports) {
    for (const [kind, name] of [['part', r.part], ['page', r.page]] as const) {
      if (!name) continue
      const at = seen.get(`${kind}:${name}`)
      if (at) at.reports += 1
      else seen.set(`${kind}:${name}`, { kind, name, reports: 1 })
    }
  }
  return [...seen.values()].sort((a, b) => b.reports - a.reports || a.name.localeCompare(b.name))
}

/** Why the reports are together, as far as anything knows it. */
export function whyTogether(g: BugGroup): string {
  const same = g.reports.filter((r) => r.closed_reason === 'duplicate').length
  const parts = new Set(g.reports.map((r) => r.part))
  const pages = new Set(g.reports.flatMap((r) => (r.page ? [r.page] : [])))
  const onePart = parts.size === 1 && !parts.has(null) ? [...parts][0] : null
  const out = [`These ${g.members} reports read alike.`]
  if (same > 0) out.push(`${same} ${same === 1 ? 'was' : 'were'} closed as the same bug.`)
  if (onePart) out.push(`All of them name ${onePart}.`)
  else if (same === 0 && Math.max(parts.size, pages.size) >= 3) out.push(`They name ${Math.max(parts.size - (parts.has(null) ? 1 : 0), pages.size)} different places, so they may be separate bugs.`)
  if (same === 0) out.push('Nothing has checked that they have one cause.')
  return out.join(' ')
}

/** The report to open first: the main one while it is open, else the newest open one. */
export function mainOpenReport(g: BugGroup): GroupReport | null {
  const open = g.reports.filter((r) => r.state === 'open' || r.state === 'fixing')
  return open.find((r) => r.id === g.canonical_report_id) ?? [...open].sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null
}

/** Said where the server read only a part of the reports or groups, so no number here looks complete. */
export const ONLY_A_PART = 'Only a part is shown: there are more reports than this page reads. The counts can be too low.'

/** One line over the list: whether anything is left to do. */
export function groupsHeadline(groups: readonly BugGroup[], onlyAPart = false): string {
  const open = groups.filter(isStillOpen).length
  if (open === 0 && onlyAPart) return 'Nothing open in the part that was read.'
  if (open > 0) return `${open} of ${pluralizeWithCount(groups.length, 'group')} ${open === 1 ? 'has' : 'have'} something open.`
  return groups.length === 1 ? 'Nothing open. The one group is closed.' : `Nothing open. All ${groups.length} groups are closed.`
}
