/**
 * FILE: apps/admin/src/lib/signalHistory.ts
 * PURPOSE: What the Signals tab collects, and which guesses keep coming back
 *          (review r7 S3, 2026-12-10; lead, on the owner's delegation).
 *
 * The tab said "No signals." without saying whether anything was collected:
 * in the last 7 days 7 of mushi-mushi's 929 sessions counted rage clicks, and
 * no other app's sessions counted them. Three states, never merged (empty is
 * not an error): not collected (and what it needs), collecting and none
 * found, and could not be read.
 *
 * A guess leaves the tab 14 days after it arrived (ADR 0075 §7, kept); its
 * row stays. Rows of one cause are added up over 30 days, the ones that left
 * included, so a weak guess that keeps coming back rises to the top. Counts
 * and plain words only: no probability until one is calibrated (ADR 0133).
 *
 * North Star spec (2026-12-14, §3.5, G5): each source is a status card,
 * Collecting or Not run yet (or Could not read), never Failed: nothing stores a
 * failed run for these sources. "N of M sessions seen" comes only from the web
 * SDK, the one source that knows which sessions it watched.
 *
 * Server: GET /v1/admin/bug-trail/signals (`collection`, `persistence`),
 * _shared/signal-history.ts and migration 20261216201000.
 */

import type { EmptyKind } from '../components/signal/EmptyWay'

type CollectionState = 'not_collected' | 'collecting' | 'found' | 'unknown' | 'error'

export interface CollectionSource {
  id: 'sdk_rage' | 'sentry_behaviour' | 'sentry_kinds' | 'code_audit'
  state: CollectionState
  reason?: 'needs_sdk' | 'needs_sentry' | 'sentry_not_importing' | 'not_run' | 'visits_off'
  windowDays: number
  found?: number
  sessions?: number
  counted?: number
  /** Apps in view whose "Count visits" is off; their sessions are not in the counts. */
  appsOff?: number
  byKind?: Record<string, number>
  lastAt?: string | null
}

/** One cause's guesses over the window. @internal Exported for tests. */
export interface PersistenceGroup {
  projectId: string
  projectName: string | null
  kind: string
  leadId: string
  headline: string
  /** The hours (ISO, UTC) a guess of this group arrived in. */
  hours: string[]
  arrivals: number
  onList: number
  expired: number
  dismissed: number
  cleared: number
  promoted: number
  firstAt: string
  lastAt: string
}

export interface SignalPersistence {
  windowDays: number
  groups: PersistenceGroup[]
  truncated: boolean
}

const DAY_MS = 86_400_000

/** The first web SDK that counts rage clicks per session (_shared/signal-history.ts RAGE_COUNT_SDK_VERSION). */
const RAGE_SDK = '1.47'

const SOURCE_LABEL: Readonly<Record<CollectionSource['id'], string>> = {
  sdk_rage: 'Rage clicks (web SDK)',
  sentry_behaviour: 'Rage and dead clicks (Sentry)',
  sentry_kinds: 'Slow pages, noise titles, issues under your minimum (Sentry)',
  code_audit: 'Code audit',
}

/** An app that keeps session tracking off in its own code: Mushi Mushi cannot see that, so it says how to tell it. */
export const OFF_ON_PURPOSE_HOW = 'If this app does not track visits on purpose, switch Count visits off and Mushi Mushi stops asking.'

/** Words for each Sentry signal kind, as SignalsList names them. */
const SENTRY_KIND_WORD: Readonly<Record<string, [string, string]>> = {
  web_vital: ['slow page', 'slow pages'],
  title_pattern: ['noise title', 'noise titles'],
  below_threshold: ['issue under your minimum', 'issues under your minimum'],
}

/** The origin of a group, in the Signals tab's words. @internal Exported for tests. */
export function kindLabel(kind: string): string {
  if (kind === 'code_audit') return 'Code audit'
  if (kind === 'behaviour') return 'Rage or dead clicks (Sentry)'
  if (kind === 'web_vital') return 'Slow page (Sentry)'
  if (kind === 'title_pattern') return 'A title you called noise (Sentry)'
  if (kind === 'below_threshold') return 'Under your event or user minimum (Sentry)'
  return 'Guess'
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
}

/** "today", "yesterday", "9 days ago". @internal Exported for tests. */
export function daysAgo(iso: string, now: number): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'at an unknown time'
  const days = Math.floor((now - t) / DAY_MS)
  if (days <= 0) return 'today'
  return days === 1 ? 'yesterday' : `${days} days ago`
}

export type SourceTone = 'off' | 'on' | 'found' | 'unknown' | 'error'

/**
 * A source card's outcome (owner's North Star UI spec, 2026-12-14, §3.5, G5), in the check-outcome
 * vocabulary (lib/checkOutcome.ts): collecting, or did not run (not run yet, or Mushi Mushi could
 * not read it), never "failed": nothing stores a failed run for these sources, and an empty or
 * unread source is not a broken one. The code audit's "cannot tell whether it ran" stays its own.
 */
type SourceOutcome = 'collecting' | 'did_not_run' | 'unknown'

interface SourceCard {
  id: CollectionSource['id']
  label: string
  tone: SourceTone
  /** A shape, so the state never rests on colour: ○ not collected, ◐ collecting and none found, ● found, ◌ cannot tell, ! could not read. */
  glyph: string
  outcome: SourceOutcome
  /** "Collecting", "Not run yet", "Could not read", "Cannot tell if it ran". */
  state: string
  /** What the source saw, from real counts only: "136 of 216 sessions seen this week, none found". */
  note: string
  /** "Count visits" is off for every app in view. */
  visitsOff: boolean
  /** The card links to the Count visits switch. */
  visitsLink: boolean
  /** Where a person starts this source, when that is a page here. */
  link?: { to: string; label: string }
}

const GLYPH: Readonly<Record<SourceTone, string>> = { off: '○', on: '◐', found: '●', unknown: '◌', error: '!' }

const CARD_STATE: Readonly<Record<SourceTone, { outcome: SourceOutcome; state: string }>> = {
  off: { outcome: 'did_not_run', state: 'Not run yet' },
  on: { outcome: 'collecting', state: 'Collecting' },
  found: { outcome: 'collecting', state: 'Collecting' },
  unknown: { outcome: 'unknown', state: 'Cannot tell if it ran' },
  error: { outcome: 'did_not_run', state: 'Could not read' },
}

/** "136 of 216 sessions seen this week": only the web SDK knows which sessions it watched. */
function sessionsSeen(s: CollectionSource): string {
  const sessions = s.sessions ?? 0
  if (sessions === 0) return 'No sessions this week'
  return `${(s.counted ?? 0).toLocaleString('en-US')} of ${plural(sessions, 'session')} seen this week`
}

function rageNote(s: CollectionSource): { note: string; tone: SourceTone } {
  // No visit at all is no proof of an old SDK: three apps on a new one had session tracking off in their code (2026-12-29).
  if (s.state === 'not_collected' && (s.sessions ?? 0) === 0) return { note: 'No visit this week. If this app does not track visits on purpose, switch Count visits off.', tone: 'off' }
  if (s.state === 'not_collected') return { note: `Needs Mushi Mushi web SDK ${RAGE_SDK} or later. ${sessionsSeen(s)}.`, tone: 'off' }
  if (s.state === 'collecting') return { note: `${sessionsSeen(s)}, none found.`, tone: 'on' }
  return { note: `${sessionsSeen(s)}: ${plural(s.found ?? 0, 'rage click')}. Counted, not listed here.`, tone: 'found' }
}

function sourceNote(s: CollectionSource, now: number): { note: string; tone: SourceTone } {
  const days = `the last ${s.windowDays} days`
  if (s.state === 'error') return { note: 'Mushi Mushi could not read this just now. Try again in a moment.', tone: 'error' }
  if (s.id === 'sdk_rage') {
    if (s.reason === 'visits_off') {
      return { note: `Not measured: Count visits is switched off${(s.appsOff ?? 1) > 1 ? ` in these ${s.appsOff} apps` : ''}.`, tone: 'off' }
    }
    const { note, tone } = rageNote(s)
    return { note: s.appsOff ? `${note} Count visits is switched off in ${plural(s.appsOff, 'app')}.` : note, tone }
  }
  if (s.id === 'code_audit') {
    if (s.state === 'not_collected') return { note: 'Nothing found yet. A worker set to “Audit the code, screen by screen” does this check.', tone: 'off' }
    if (s.state === 'unknown') {
      const last = s.lastAt ? ` The last finding came ${daysAgo(s.lastAt, now)}.` : ''
      return { note: `None in ${days}.${last} A run that finds nothing leaves no trace, so this cannot tell whether it ran.`, tone: 'unknown' }
    }
    if (s.state === 'collecting') return { note: `None in ${days}.`, tone: 'on' }
    return { note: `${plural(s.found ?? 0, 'finding')} in ${days}.`, tone: 'found' }
  }
  // Sentry
  if (s.state === 'unknown') return { note: `None in ${days}, and this cannot tell whether it looked.`, tone: 'unknown' }
  if (s.state === 'not_collected') {
    return s.reason === 'sentry_not_importing'
      ? { note: 'Sentry is connected but has not brought anything in for a day.', tone: 'off' }
      : { note: 'Sentry is not connected.', tone: 'off' }
  }
  if (s.state === 'collecting') return { note: `None in ${days}.`, tone: 'on' }
  const parts = Object.entries(s.byKind ?? {})
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) => {
      const word = SENTRY_KIND_WORD[kind]
      return word ? `${n} ${n === 1 ? word[0] : word[1]}` : `${n} other`
    })
  return { note: `${plural(s.found ?? 0, 'guess', 'guesses')} in ${days}${parts.length > 1 ? ` (${parts.join(', ')})` : ''}.`, tone: 'found' }
}

/** One status card per source the tab can have (spec §3.5). */
export function sourceCards(sources: readonly CollectionSource[] | null | undefined, now = Date.now()): SourceCard[] {
  return (sources ?? []).map((s) => {
    const { note, tone } = sourceNote(s, now)
    const visitsOff = s.reason === 'visits_off'
    const noVisits = s.reason === 'needs_sdk' && (s.sessions ?? 0) === 0
    return { id: s.id, label: SOURCE_LABEL[s.id] ?? s.id, tone, glyph: GLYPH[tone], ...CARD_STATE[tone], ...(visitsOff ? { state: 'Off on purpose' } : noVisits ? { state: 'No visits' } : {}), note, visitsOff, visitsLink: visitsOff || noVisits, ...(s.id === 'code_audit' && s.state === 'not_collected' ? { link: { to: '/pipeline?tab=workers', label: 'See your workers' } } : {}) }
  })
}

/**
 * The empty list's words, from what is collected. "No signals." alone said
 * nothing about whether anything was looked for.
 */
export function emptyCopy(
  sources: readonly CollectionSource[] | null | undefined,
  /** Whether "Keeps coming back" lists anything: only then may the words point at it. */
  opts: { comingBack?: boolean } = {},
): { title: string; sentence: string; kind: EmptyKind } {
  if (!sources || sources.length === 0) {
    return { title: 'No guesses listed', sentence: 'Could not check what is collected, so this does not mean none were found.', kind: 'new' }
  }
  if (sources.some((s) => s.state === 'found' && s.id !== 'sdk_rage')) {
    return {
      title: 'No guesses on the list now',
      sentence: `Some arrived in the last 30 days and were promoted, dismissed or left after 14 days.${opts.comingBack ? ' Those that keep coming back are listed under “Keeps coming back”.' : ''}`,
      kind: 'clear',
    }
  }
  if (sources.some((s) => s.state === 'error')) {
    return { title: 'No guesses listed', sentence: 'Some sources could not be read (“Where guesses come from” says which), so this may not mean none were found.', kind: 'new' }
  }
  const looking = sources.filter((s) => s.state === 'collecting' || s.state === 'found' || s.state === 'unknown').length
  if (looking === 0) {
    return { title: 'Nothing is collected yet', sentence: 'Nothing looks for trouble in this view yet. “Where guesses come from” says what each one needs.', kind: 'off' }
  }
  return {
    title: 'No guesses in the last 14 days',
    sentence: `Looking in ${plural(looking, 'place')}, none found. A guess shows here for 14 days.`,
    kind: 'clear',
  }
}

interface ComingBackRow {
  group: PersistenceGroup
  /** Days it arrived on, in the viewer's own days. */
  days: number
  label: string
  line: string
  status: string
}

/**
 * Guesses that arrived on two or more days, most days first: "Arrived on 9 of
 * the last 30 days, first 28 days ago, most recently 2 days ago". Days are the viewer's
 * own. A Sentry issue is one row however often it happens again, so a day
 * here is a day a new guess arrived.
 */
export function comingBack(
  persistence: SignalPersistence | null | undefined,
  opts: { now?: number; timeZone?: string; max?: number } = {},
): { rows: ComingBackRow[]; oneDay: number; more: number } {
  const now = opts.now ?? Date.now()
  if (!persistence) return { rows: [], oneDay: 0, more: 0 }
  const all = persistence.groups.map((group) => {
    const days = new Set(
      group.hours
        .map((h) => new Date(h))
        .filter((d) => !Number.isNaN(d.getTime()))
        .map((d) => d.toLocaleDateString('en-CA', { timeZone: opts.timeZone })),
    ).size
    return { group, days }
  })
  const repeat = all
    .filter((r) => r.days >= 2)
    .sort((a, b) => b.days - a.days || Date.parse(b.group.lastAt) - Date.parse(a.group.lastAt))
  const max = opts.max ?? 8
  const rows = repeat.slice(0, max).map(({ group, days }) => {
    const status: string[] = [group.onList > 0 ? 'on the list now' : 'left the list']
    if (group.promoted > 0) status.push('promoted to a bug')
    if (group.dismissed > 0) status.push(`dismissed ${group.dismissed === 1 ? 'once' : `${group.dismissed} times`}`)
    return {
      group,
      days,
      label: [kindLabel(group.kind), group.projectName].filter(Boolean).join(' · '),
      line: `Arrived on ${days} of the last ${persistence.windowDays} days, first ${daysAgo(group.firstAt, now)}, most recently ${daysAgo(group.lastAt, now)}`,
      status: status.join(', '),
    }
  })
  return { rows, oneDay: all.length - repeat.length, more: Math.max(0, repeat.length - max) }
}
