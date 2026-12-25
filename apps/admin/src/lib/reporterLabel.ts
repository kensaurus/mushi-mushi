/**
 * FILE: apps/admin/src/lib/reporterLabel.ts
 * PURPOSE: What the console calls whoever filed a report. The only place those words are made.
 *
 * Why (2026-10-04 console audit): with no display name the API falls back to
 * the host app's user id, so the header read "REPORTER a076d7d9-9eea-…". A
 * value that is an id is never shown as a name; the id goes in the tooltip.
 *
 * Why one place (review 2026-12-14 M4, North Star §3.3, T5): the bug page's Reporter row said "A
 * signed-in user" while its Felt strip said "Felt — by your team" about the same person: the row
 * read only the name, the strip only the stored reporter_kind. Both now come from the kind's words
 * below (KIND_WORDS), as does the diagnosis map's "Reported by …". `reporterLabel.test.ts` fails on
 * any of these words written anywhere else in the console.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Who wrote a report (server `_shared/reporter-kind.ts` REPORTER_KINDS, stored in `reports.reporter_kind`). */
type ReporterKind = 'end_user' | 'operator' | 'tester' | 'agent' | 'machine'

/**
 * Each kind in words: `who` stands alone (the Reporter row), `by` follows "by" (the Felt strip, the
 * diagnosis map). A user, the team or a paid tester felt it; an agent or a monitor observed it.
 * A paid tester (Mushi Bounties, reports.tester_id) is not one of the app's users (owner's console
 * audit, 2026-12-16): their reports leave "Your users".
 */
const KIND_WORDS: Readonly<Record<ReporterKind, { who: string; by: string; verb: 'Felt' | 'Observed' }>> = {
  end_user: { who: 'A user', by: 'a user', verb: 'Felt' },
  operator: { who: 'Someone on your team', by: 'your team', verb: 'Felt' },
  tester: { who: 'A paid tester', by: 'a paid tester', verb: 'Felt' },
  agent: { who: 'An agent', by: 'an agent', verb: 'Observed' },
  machine: { who: 'A monitor or check', by: 'a monitor or check', verb: 'Observed' },
}

/**
 * Each kind as a group of reports, a plural heading (Home's "whose voice" bar, reporterVoice.ts;
 * the "Your users / Everyone" switch, experienceView.ts HEAT_SCOPES; the Promises table's column).
 */
export const REPORTER_GROUP: Readonly<Record<ReporterKind, string>> = {
  end_user: 'Your users',
  operator: 'Your team',
  tester: 'Paid testers',
  agent: 'Agents',
  machine: 'Machines and checks',
}

function kindOf(k: string | null | undefined): ReporterKind | null {
  return k && Object.prototype.hasOwnProperty.call(KIND_WORDS, k) ? (k as ReporterKind) : null
}

/**
 * The Felt column's label and whose it is, from the stored reporter_kind (S2): "Felt" and "by your
 * team", "Observed" and "by an agent". Two parts, so the label stays on one line in a narrow strip.
 * Unknown (older rows): just "Felt".
 */
export function feltHeading(reporterKind: string | null | undefined, knownBy?: string | null): { label: string; by: string | null } {
  // "Felt" only for what someone lived (owner's review r5): a finding worked out from code is not.
  if (knownBy === 'inferred') return { label: 'Read in code', by: 'by an audit' }
  if (knownBy === 'observed' && kindOf(reporterKind) !== 'agent' && kindOf(reporterKind) !== 'machine') return { label: 'Observed', by: null }
  const k = kindOf(reporterKind)
  return k ? { label: KIND_WORDS[k].verb, by: `by ${KIND_WORDS[k].by}` } : { label: 'Felt', by: null }
}

/**
 * The bug page's source chip for a report sent through the widget or SDK (review r4 P2-10): "From your
 * team", "From a user", never a bare "User report" over a report the strip says your team felt.
 * Null when the kind is unknown (an older row): the chip keeps its source label.
 */
export function reportChipLabel(reporterKind: string | null | undefined): string | null {
  const k = kindOf(reporterKind)
  return k ? `From ${KIND_WORDS[k].by}` : null
}

/** The diagnosis map's first node: "Reported by Mika", else "Reported by your team"; unknown reads as a user. */
export function reportedBy(name: string | null, reporterKind: string | null | undefined): string {
  return `Reported by ${name ?? KIND_WORDS[kindOf(reporterKind) ?? 'end_user'].by}`
}

interface ReporterFields {
  reporter_display_name?: string | null
  reporter_identity?: { display_name: string | null; external_user_id: string } | null
  /** Who wrote it (stored reporter_kind); absent from an older server. */
  reporter_kind?: string | null
}

export interface ReporterLabel {
  /** Name, or a plain description when there is none. */
  text: string
  /** Short id shown in small monospace after the text, when useful. */
  shortId: string | null
  /** Full id for the tooltip. */
  title: string | null
}

/**
 * `showIds` (operator accounts): keep the short id after the label, to tell
 * two nameless reporters apart. Everyone else reads "A user": a piece of a
 * UUID or of a token hash is not a name (re-audit 2026-11-11). The app's own
 * user id stays in the tooltip either way.
 *
 * A report someone on the team, an agent or a monitor wrote is named by that kind when it has no
 * name, the same words as its Felt heading (M4): never "A signed-in user" beside "by your team".
 */
export function reporterLabel(report: ReporterFields, reporterShort: string, opts: { showIds?: boolean } = {}): ReporterLabel {
  const showIds = opts.showIds === true
  const externalId = report.reporter_identity?.external_user_id ?? null
  const candidates = [report.reporter_identity?.display_name, report.reporter_display_name]
  for (const raw of candidates) {
    const name = raw?.trim()
    if (name && !UUID_RE.test(name) && name !== externalId) {
      return { text: name, shortId: null, title: externalId ? `App user id ${externalId}` : null }
    }
  }
  // A signed-in user of the host app without a name: the id is the app's own.
  const appUserId =
    externalId ?? candidates.map((c) => c?.trim()).find((c): c is string => Boolean(c && UUID_RE.test(c))) ?? null
  const kind = kindOf(report.reporter_kind)
  if (kind && kind !== 'end_user') {
    return { text: KIND_WORDS[kind].who, shortId: showIds ? (appUserId?.slice(0, 8) ?? reporterShort) : null, title: appUserId ? `App user id ${appUserId}` : null }
  }
  if (appUserId) {
    return showIds
      ? { text: 'Signed-in user', shortId: appUserId.slice(0, 8), title: `App user id ${appUserId}` }
      : { text: 'A signed-in user', shortId: null, title: `App user id ${appUserId}` }
  }
  return showIds ? { text: 'Anonymous reporter', shortId: reporterShort, title: null } : { text: KIND_WORDS.end_user.who, shortId: null, title: null }
}
