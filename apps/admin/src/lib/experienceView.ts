/**
 * FILE: apps/admin/src/lib/experienceView.ts
 * PURPOSE: What the console does with a report's breakdown (ADR 0131): the Bugs list's
 *          `breakdown` filter, Home's "Where flow breaks" grid (area rows × families), and the
 *          bug page's "Felt · Broke · Saw" strip. Labels come from experienceBreakdown.ts;
 *          people never see a code. Pure, so the components stay thin and this is tested.
 *
 *          A grid cell links to the Bugs list with the same filters the server counted with
 *          (api/routes/experience-heat.ts): not dismissed, the same window, the area, the
 *          family, and who wrote it. The number in the cell is the length of that list.
 */

import { EB_CODES, EB_FAMILY, EB_FAMILY_LABEL, ebLabel, isEbCode, type EbCode, type EbFamily } from './experienceBreakdown'
import { FIRST_READ_SPECIES_SHOWN } from './firstReadAgreement'
import { fromCheck, type AssessableReport } from './assessment'
import { populationWords } from './population'

/** The families a person can filter on, in the taxonomy's order. "No impact" is not a breakdown. */
export const BREAKDOWN_FAMILIES = ['T', 'R', 'F', 'W', 'B', 'O'] as const satisfies readonly EbFamily[]
type BreakdownFamily = (typeof BREAKDOWN_FAMILIES)[number]

/** One line per family: what its codes have in common, for a chip's hover text. */
export function familyHint(family: EbFamily): string {
  const labels = EB_CODES.filter((c) => EB_FAMILY[c] === family).map((c) => ebLabel(c))
  return `${EB_FAMILY_LABEL[family]}: ${labels.join(', ')}`
}

/** A `breakdown` URL value the server accepts (a code or a family letter), else ''. */
export function sanitizeBreakdown(raw: string | null | undefined): string {
  const v = (raw ?? '').trim()
  if (isEbCode(v)) return v
  return v.length === 1 && (Object.keys(EB_FAMILY_LABEL) as string[]).includes(v) ? v : ''
}

/** The plain words for a `breakdown` filter value, for its context chip. */
/** The day breakdowns started being recorded (release 1 of ADR 0131): older reports have none. */
export const BREAKDOWNS_RECORDED_FROM = '8 Dec 2026'

export function breakdownFilterLabel(value: string): string | null {
  if (isEbCode(value)) return ebLabel(value)
  return (EB_FAMILY_LABEL as Record<string, string>)[value] ?? null
}

// ---- Home: "Where flow breaks" -------------------------------------------------------------

/** Who wrote it, as stored; `unknown` = the column is empty (older rows): only Everyone counts it. */
type HeatReporterKind = 'end_user' | 'operator' | 'tester' | 'agent' | 'machine' | 'unknown'

/** One group from GET /v1/admin/projects/:id/experience/heat.
 * @internal Exported for tests.
 */
export interface ExperienceHeatRow {
  area: string | null
  family: EbFamily
  code: EbCode
  reporter_kind: HeatReporterKind
  n: number
  /** Of n: Stage 1's first reads, not checked yet (review r3). Absent from an older server. */
  first_read?: number
  /** Of n: checked breakdowns (the diagnosis, a person, the reporter, a fixed rule). */
  checked?: number
}

export interface ExperienceHeatData {
  rows: ExperienceHeatRow[]
  total: number
  since: string
  days: number
  truncated: boolean
  /** The database has no breakdown columns yet (migration pending). */
  pending?: boolean
  /** How many of the last week's reports have a breakdown at all (server experience-read.ts). */
  coverage?: BreakdownCoverageData
}

/** GET …/experience/heat `coverage`: the last 7 days' Bugs-list reports, by who gave them a breakdown. */
export interface BreakdownCoverageData {
  days: number
  since: string
  /** Null when measured. `flag_off`: breakdowns are not recorded for this app; `pending`: the database has no columns yet. */
  notMeasured: 'flag_off' | 'pending' | 'read_failed' | null
  total: number
  /** Stage 2's diagnosis or a person's label. */
  diagnosed: number
  /** Stage 1's first read only. */
  provisional: number
  /** A fixed rule's (Signals) or the reporter's own choice. */
  other: number
  missing: number
  truncated: boolean
}

const reports = (n: number) => `${n} ${n === 1 ? 'report' : 'reports'}`

/**
 * One plain sentence for the coverage line, and whether it is a measurement. A zero always says
 * which zero it is (docs/experience/confidence.md): none counted, or not checked (the status
 * word for "no proof either way", statusWords.ts). It counts every report, whoever wrote it, so
 * it says "all": the grid's Your users / Everyone toggle does not change it.
 */
export function coverageSentence(c: BreakdownCoverageData | null | undefined): { text: string; measured: boolean } {
  if (!c || c.notMeasured === 'read_failed') return { text: "Not checked: this week's breakdowns could not be counted just now.", measured: false }
  if (c.notMeasured === 'pending') return { text: 'Not checked: breakdowns are not stored for this app yet.', measured: false }
  if (c.notMeasured === 'flag_off') {
    return c.total === 0
      ? { text: 'Not checked: breakdowns are off for this app.', measured: false }
      : { text: `Not checked: breakdowns are off for this app, so none of the ${reports(c.total)} from the last ${c.days} days were looked at.`, measured: false }
  }
  const floor = c.truncated ? ' (counted the first 10,000)' : ''
  if (c.total === 0) return { text: `No reports from anyone in the last ${c.days} days, so there is nothing to break down.`, measured: true }
  const have = c.total - c.missing
  if (have === 0) return { text: `0 of all ${reports(c.total)} in the last ${c.days} days have a breakdown yet${floor}.`, measured: true }
  const parts = [
    c.diagnosed > 0 ? `${c.diagnosed} diagnosed` : null,
    c.provisional > 0 ? `${c.provisional} first read only` : null,
    c.other > 0 ? `${c.other} by a fixed rule or the reporter` : null,
  ].filter(Boolean)
  const lead = have === c.total ? `All ${reports(c.total)}` : `${have} of all ${reports(c.total)}`
  return { text: `${lead} in the last ${c.days} days ${have === 1 ? 'has' : 'have'} a breakdown${floor}: ${parts.join(', ')}.`, measured: true }
}

/** `users`: what the app's own users reported. `everyone`: the team, agents and machines too. */
export type HeatScope = 'users' | 'everyone'

/**
 * The console's one "Your users / Everyone" switch: Home's "Where flow breaks" and the Judge page's
 * Promise health (review r7 S2) show these two choices, Your users first and by default.
 */
export const HEAT_SCOPES = [
  { id: 'users', label: populationWords('your_users') },
  // r4 P0-3: the population words come from population.ts only.
  { id: 'everyone', label: populationWords('everyone') },
] as const satisfies ReadonlyArray<{ id: HeatScope; label: string }>

/**
 * Who a scope counts: Your users is the stored reporter_kind end_user only (the Bugs list's
 * `reporter_kind=end_user`); Everyone is every report. The server's promise health counts by the
 * same rule (`_shared/promise-health.ts` inAudience).
 */
function inHeatScope(kind: string | null | undefined, scope: HeatScope): boolean {
  return scope === 'everyone' || kind === 'end_user'
}

interface FlowBreaksCell {
  n: number
  /** The worst code in the cell: its label is the cell's hover text. */
  top: EbCode
  /** The Bugs list that shows exactly these n reports. */
  href: string
  /** Of n: first reads and checked breakdowns; null when the server sent no split. */
  firstRead: number | null
  checked: number | null
}

interface FlowBreaksRow {
  area: string
  total: number
  cells: Partial<Record<BreakdownFamily, FlowBreaksCell>>
}

export interface FlowBreaksModel {
  rows: FlowBreaksRow[]
  /** Reports with a breakdown but no area yet: counted, not in a row (no list filter reaches them). */
  noArea: number
  total: number
  /** The largest cell: every cell is shaded on one scale, so darker means more anywhere in the grid. */
  max: number
}

/** True when the server says which breakdowns are first reads: only then can the grid filter by it. */
export function heatHasSplit(data: Pick<ExperienceHeatData, 'rows'> | null | undefined): boolean {
  return (data?.rows ?? []).some((r) => typeof r.first_read === 'number' && typeof r.checked === 'number')
}

/** A cell's split in words, for its hover text: "first read 2 · checked 1". */
export function cellSplitWords(cell: Pick<FlowBreaksCell, 'firstRead' | 'checked'>): string | null {
  return cell.firstRead === null || cell.checked === null ? null : `first read ${cell.firstRead} · checked ${cell.checked}`
}

/** The Bugs list for one cell, with the filters the server counted with.
 * @internal Exported for tests.
 */
export function flowBreaksHref(opts: { area: string; breakdown: string; days: number; scope: HeatScope; checkedOnly?: boolean }): string {
  const p = new URLSearchParams()
  p.set('status', 'active')
  p.set('days', String(opts.days))
  p.set('area', opts.area)
  p.set('breakdown', opts.breakdown)
  if (opts.scope === 'users') p.set('reporter_kind', 'end_user')
  // The list counts what the cell counts: checked breakdowns only (server `breakdown_by`).
  if (opts.checkedOnly) p.set('breakdown_by', 'checked')
  return `/reports?${p.toString()}`
}

/** One code's count inside a cell, with its split (null: the server sent none). */
interface CodeCount {
  n: number
  firstRead: number | null
  checked: number | null
}

/**
 * Area rows × family columns, worst area first; at most `limit` rows. `checkedOnly` (review r3)
 * counts checked breakdowns only, and every cell links to the list of exactly those.
 */
export function flowBreaksModel(
  data: Pick<ExperienceHeatData, 'rows' | 'days'>,
  scope: HeatScope,
  limit = 8,
  checkedOnly = false,
): FlowBreaksModel {
  const kept = data.rows.filter((r) => r.family !== 'N' && inHeatScope(r.reporter_kind, scope))
  const byArea = new Map<string, Map<BreakdownFamily, Map<EbCode, CodeCount>>>()
  const split = (v: number | undefined) => (typeof v === 'number' ? v : null)
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b)
  let noArea = 0
  let total = 0
  for (const r of kept) {
    // Checked only: a row's own number is its checked count (0 when the server sent no split).
    const n = checkedOnly ? (split(r.checked) ?? 0) : r.n
    if (n === 0) continue
    total += n
    if (!r.area) {
      noArea += n
      continue
    }
    const fam = r.family as BreakdownFamily
    const families = byArea.get(r.area) ?? new Map<BreakdownFamily, Map<EbCode, CodeCount>>()
    const codes = families.get(fam) ?? new Map<EbCode, CodeCount>()
    const was = codes.get(r.code) ?? { n: 0, firstRead: 0, checked: 0 }
    codes.set(r.code, {
      n: was.n + n,
      firstRead: add(was.firstRead, checkedOnly ? 0 : split(r.first_read)),
      checked: add(was.checked, split(r.checked)),
    })
    families.set(fam, codes)
    byArea.set(r.area, families)
  }
  let max = 0
  const rows: FlowBreaksRow[] = [...byArea.entries()].map(([area, families]) => {
    const cells: FlowBreaksRow['cells'] = {}
    let rowTotal = 0
    for (const fam of BREAKDOWN_FAMILIES) {
      const codes = families.get(fam)
      if (!codes) continue
      let n = 0
      let firstRead: number | null = 0
      let checked: number | null = 0
      let top: EbCode | null = null
      for (const [code, c] of codes) {
        n += c.n
        firstRead = add(firstRead, c.firstRead)
        checked = add(checked, c.checked)
        if (top === null || c.n > (codes.get(top)?.n ?? 0)) top = code
      }
      if (!top || n === 0) continue
      cells[fam] = { n, top, href: flowBreaksHref({ area, breakdown: fam, days: data.days, scope, checkedOnly }), firstRead, checked }
      rowTotal += n
      max = Math.max(max, n)
    }
    return { area, total: rowTotal, cells }
  })
  rows.sort((a, b) => b.total - a.total || a.area.localeCompare(b.area))
  return { rows: rows.slice(0, limit), noArea, total, max }
}

// ---- Bug page: "Felt · Broke · Saw" --------------------------------------------------------

export interface LayerHypothesisView {
  layer: string
  hypothesis: string
  evidence?: string[]
  predicts?: string | null
  test?: string | null
  test_result?: 'supports' | 'refutes' | 'inconclusive' | null
  confidence?: number
}

export interface ExperienceView {
  intent?: string | null
  layer_trace?: LayerHypothesisView[]
  /** Who set the breakdown; `person` is never overwritten by a model or a rule. */
  source?: string | null
  /** The evidence stored at write-back (ADR 0133); the strip counts the signs again from the row. */
  grade?: { level?: string; signs?: string[]; contradiction?: string } | null
  /** A calibrated probability; null until calibration exists. A model's own number is never here. */
  p?: number | null
  /** First reads a later first read replaced, oldest first (review r7 S4). */
  history?: Array<{ code?: string; at?: string; why?: string | null }> | null
}

export const LAYER_LABEL: Readonly<Record<string, string>> = {
  fe: 'Screen',
  api: 'API',
  be: 'Server',
  db: 'Database',
  infra: 'Hosting',
}

/**
 * Where a hypothesis stands, as a mark (review r7, 2026-12-11, lead, on the owner's delegation):
 * ○ not tested, ● confirmed. A hypothesis's `test_result` is written by the diagnosis model and
 * nothing ran (server assessment.ts), so it never fills the mark on its own: before r7 a model's
 * "supports" showed as "Tested, it held". ● needs a real test: the check that found the bug ran
 * again after the fix went live and passed (`live_confirmation.by === 'check'`: it failed before
 * the fix, it passes after), and the diagnosis had named this cause as the one that held.
 */
export type HypothesisMark = 'confirmed' | 'untested'

export function hypothesisMark(
  h: Pick<LayerHypothesisView, 'test_result'>,
  report: { live_confirmation?: { by?: string | null } | null } = {},
): HypothesisMark {
  return h.test_result === 'supports' && report.live_confirmation?.by === 'check' ? 'confirmed' : 'untested'
}

export const HYPOTHESIS_MARK: Readonly<Record<HypothesisMark, { glyph: string; label: string; tone: 'ok' | 'off' }>> = {
  confirmed: { glyph: '●', label: 'Confirmed: the check that found it failed before the fix and passed after it', tone: 'ok' },
  untested: { glyph: '○', label: 'Not tested yet', tone: 'off' },
}

/** The Broke column's key: when ○ becomes ●, in one line. */
export const BROKE_MARK_LINE = '○ not tested. ● only once the check that found it failed before the fix and passed after it.'

/** What the strip says for a hypothesis that stores neither a test nor a prediction (North Star G7). */
export const NO_FALSIFIER_LINE = 'No falsifier stated yet'

/**
 * What would prove a hypothesis wrong, in one line (North Star G7, the owner's spec 2026-12-14).
 * Built only from what the diagnosis stored: `test` is "the check that would prove it wrong" and
 * `predicts` is "what we would see if it is right" (server experience-breakdown.ts LayerHypothesis,
 * docs/experience/breakdowns.md "Layer trace"). Both are the model's own words, so they are quoted.
 * Null when neither is stored: nothing is invented, and the strip says NO_FALSIFIER_LINE.
 */
export function falsifierLine(h: Pick<LayerHypothesisView, 'predicts' | 'test'>): string | null {
  const test = h.test?.trim() || null
  const predicts = h.predicts?.trim() || null
  if (test && predicts) return `Wrong if “${test}” does not show “${predicts}”`
  if (test) return `Would be proved wrong by: “${test}”`
  if (predicts) return `Wrong if this is not seen: “${predicts}”`
  return null
}

/**
 * First words of an intent that is already a sentence with its own subject ("The app attempted to
 * fetch…", "A visitor reads the page…"): the diagnosis writes those for monitor and agent reports.
 */
const SENTENCE_SUBJECTS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'i', "i'm", 'we', 'they', 'he', 'she', 'it', 'you',
  'my', 'our', 'their', 'your', 'someone', 'somebody', 'nobody', 'no', 'there', 'user', 'users', 'visitor', 'visitors', 'customer',
])

/**
 * The Felt column's "what they were trying to do" line (completion review 2026-12-14: a monitor's
 * report read "Trying to The app attempted to fetch word-sync data."). A verb phrase ("sign in to my
 * account", "Save a new display name") follows "Trying to", its first word in lower case unless it is
 * an acronym or a name with capitals inside ("iPad"); a sentence that has its own subject, or a bare
 * reference such as "backlog:BL-014", is shown as it is, with no lead. Null when there is no intent.
 */
export function feltIntentLine(intent: string | null | undefined): { lead: string | null; text: string } | null {
  let text = intent?.trim() ?? ''
  if (!text) return null
  const first = (text.split(/\s+/)[0] ?? '').replace(/[,:;.!?]+$/, '').toLowerCase()
  if (SENTENCE_SUBJECTS.has(first) || /^\S*:\S+$/.test(text)) return { lead: null, text }
  // "to sign in" and "Trying to sign in" both say it once.
  text = text.replace(/^(?:trying\s+)?to\s+/i, '')
  if (/^[A-Z][a-z]+\b/.test(text)) text = text.charAt(0).toLowerCase() + text.slice(1)
  return { lead: 'Trying to ', text }
}

/** What the diagnosis itself said of an untested cause, for its hover; null when it said nothing. */
export function modelVerdictHint(h: Pick<LayerHypothesisView, 'test_result'>): string | null {
  if (h.test_result === 'supports') return 'The diagnosis expects this to hold; nothing has tested it.'
  if (h.test_result === 'refutes') return 'The diagnosis thinks this is unlikely; nothing has tested it.'
  return null
}

/** The strip shows only when the report has a breakdown a person can read. */
export function hasBreakdown(report: { eb_primary?: string | null }): boolean {
  return ebLabel(report.eb_primary) !== null && report.eb_primary !== 'none'
}

/** What a first read says about itself, on every surface that shows one (P1-B.2, 2026-12-09). */
export const FIRST_READ_LINE = 'First read, not checked yet'

/**
 * The breakdown is Stage 1's first read only (`experience.source` = `stage1`): not checked by the
 * diagnosis or a person yet. Shown as provisional, and Fix first does not rank by it (fixFirst.ts).
 * A rule's code, the reporter's choice, the diagnosis's and a person's are not first reads.
 */
export function isFirstRead(report: { experience?: unknown }): boolean {
  const exp = report.experience
  return Boolean(exp && typeof exp === 'object' && (exp as { source?: unknown }).source === 'stage1')
}

// ---- Which words a breakdown gets (review r7 S4, 2026-12-11, lead, on the owner's delegation) ----

/**
 * The mark beside a breakdown: ◆ checked (the diagnosis, a person, the reporter, a fixed rule),
 * ◇ a first read not checked yet, ◌ predicted (one of Mushi Mushi's own checks found it and
 * nobody has run into it). Before r7 every breakdown that was not a first read took ◆, so a
 * Screens finding showed a filled ◆ "Numbers don't agree" that no one had experienced.
 */
export type BreakdownMark = 'checked' | 'first_read' | 'predicted'

export const BREAKDOWN_MARK: Readonly<Record<BreakdownMark, { glyph: string; label: string }>> = {
  checked: { glyph: '◆', label: 'Checked' },
  first_read: { glyph: '◇', label: FIRST_READ_LINE },
  predicted: { glyph: '◌', label: 'Predicted by a check; nobody has run into it' },
}

/** Fields that say who wrote a report and how its breakdown was set. */
export type BreakdownReport = Pick<AssessableReport, 'source' | 'custom_metadata' | 'environment'> & {
  eb_primary?: string | null
  experience?: unknown
  /** Absent on Bugs rows (the list does not carry it); the bug page has it. */
  reporter_kind?: string | null
}

/**
 * A report written by one of Mushi Mushi's own checks (Screens, a design review, an audit, a
 * scan): its breakdown is what a person would meet, not what someone met. Sentry and other
 * monitors are not checks: their events happened to someone. A report the stored reporter_kind
 * says a person wrote (a user or the team) is never a prediction.
 * @internal Exported for tests.
 */
export function isPredictedFinding(r: BreakdownReport): boolean {
  if (r.reporter_kind === 'end_user' || r.reporter_kind === 'operator') return false
  return fromCheck(r)
}

export interface BreakdownWords {
  mark: BreakdownMark
  /** What a person reads: the plain label, or only its family for a first read below the bar. */
  words: string
  /** True when `words` is only the family (a first read before first reads agree often enough). */
  familyOnly: boolean
  /** The Bugs list filter that shows every report like this one: a code, or a family letter. */
  filter: string
}

/**
 * The words for a report's breakdown, or null when it has none a person can read (`none` is no
 * breakdown). A first read names only its family until the committed agreement record reaches the
 * bar (firstReadAgreement.ts); checked breakdowns always use the full words. A check's finding reads
 * "Would show as: …" so a prediction never looks like an experience, and never uses that gate
 * (lead, on the owner's delegation): its words are a prediction already, first read or not.
 */
export function breakdownWords(r: BreakdownReport, speciesShown: boolean = FIRST_READ_SPECIES_SHOWN): BreakdownWords | null {
  const code = r.eb_primary
  if (!isEbCode(code) || code === 'none') return null
  const firstRead = isFirstRead(r)
  const predicted = isPredictedFinding(r)
  const familyOnly = firstRead && !predicted && !speciesShown
  const family = EB_FAMILY[code]
  const base = familyOnly ? EB_FAMILY_LABEL[family] : ebLabel(code)!
  return {
    mark: predicted ? 'predicted' : firstRead ? 'first_read' : 'checked',
    words: predicted ? `Would show as: ${base}` : base,
    familyOnly,
    filter: familyOnly ? family : code,
  }
}

/** Why a first read shows only its family, for a hover. */
export const FAMILY_ONLY_HINT = 'First reads show only the kind of break until they match checked ones often enough.'

/**
 * "First read changed from X on 10 Dec" for the newest replaced first read, or null when none was
 * replaced. X follows the same rule as the breakdown itself: only its family below the bar; when
 * the family did not change either, the line says so instead of naming the same family twice.
 */
export function firstReadChange(
  r: { eb_primary?: string | null; experience?: unknown },
  opts: { speciesShown?: boolean; timeZone?: string } = {},
): { text: string; why: string | null } | null {
  const exp = r.experience && typeof r.experience === 'object' ? (r.experience as ExperienceView) : null
  const history = Array.isArray(exp?.history) ? exp!.history : []
  const last = [...history].reverse().find((h) => isEbCode(h?.code) && typeof h?.at === 'string' && !Number.isNaN(Date.parse(h.at)))
  if (!last || !isEbCode(last.code)) return null
  const speciesShown = opts.speciesShown ?? FIRST_READ_SPECIES_SHOWN
  const day = new Date(last.at!).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: opts.timeZone })
  const why = typeof last.why === 'string' && last.why.trim() ? last.why.trim() : null
  if (speciesShown) return { text: `First read changed from ${ebLabel(last.code)} on ${day}`, why }
  const was = EB_FAMILY[last.code]
  const now = isEbCode(r.eb_primary) ? EB_FAMILY[r.eb_primary] : null
  return was === now
    ? { text: `First read changed on ${day}, within ${EB_FAMILY_LABEL[was]}`, why }
    : { text: `First read changed from ${EB_FAMILY_LABEL[was]} on ${day}`, why }
}

/** Fields that say whether a report came with logs. */
export type TraceReport = Pick<AssessableReport, 'source' | 'custom_metadata' | 'environment' | 'console_logs' | 'network_logs' | 'breadcrumbs'> & {
  sdk_package?: string | null
}

/**
 * Why a report has no trace (○ Trace): `collected` when logs came with it but none shows a
 * failure, `not_collected` when none came at all. Ingest stores logs that were not sent as null
 * and logs that were sent but empty as [] (checked on production 2026-12-11). Backend spans are
 * not counted: the bug page always sends a list, so an empty one says nothing.
 */
export function traceAbsence(r: TraceReport): { state: 'collected' | 'not_collected'; short: string; hint: string } {
  const sent = [r.console_logs, r.network_logs, r.breadcrumbs].some((v) => Array.isArray(v))
  if (sent) {
    return { state: 'collected', short: 'collected, no errors', hint: 'Logs came with this report, and none shows an error, a failed request or a failing span.' }
  }
  if (fromCheck(r) || (!r.sdk_package && r.source !== 'widget')) {
    return { state: 'not_collected', short: 'not collected', hint: 'Not collected: a check, an import or an API report sends no console or network logs.' }
  }
  return { state: 'not_collected', short: 'not collected', hint: "Not collected: the app's SDK sent no console or network logs. Its capture is off, or its version does not send them." }
}
