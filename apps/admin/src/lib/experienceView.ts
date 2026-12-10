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
type HeatReporterKind = 'end_user' | 'operator' | 'agent' | 'machine' | 'unknown'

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
  { id: 'users', label: 'Your users' },
  { id: 'everyone', label: 'Everyone' },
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
}

export const LAYER_LABEL: Readonly<Record<string, string>> = {
  fe: 'Screen',
  api: 'API',
  be: 'Server',
  db: 'Database',
  infra: 'Hosting',
}

/**
 * Where a hypothesis stands, as a mark: tested and it held, tested and it did not, or not tested.
 * "Inconclusive" and "no test written" are both untested: nothing proves it either way.
 */
export type HypothesisMark = 'supports' | 'refutes' | 'untested'

export function hypothesisMark(h: Pick<LayerHypothesisView, 'test_result'>): HypothesisMark {
  return h.test_result === 'supports' ? 'supports' : h.test_result === 'refutes' ? 'refutes' : 'untested'
}

export const HYPOTHESIS_MARK: Readonly<Record<HypothesisMark, { glyph: string; label: string; tone: 'ok' | 'danger' | 'off' }>> = {
  supports: { glyph: '✓', label: 'Tested, it held', tone: 'ok' },
  refutes: { glyph: '✕', label: 'Tested, ruled out', tone: 'danger' },
  untested: { glyph: '○', label: 'Not tested yet', tone: 'off' },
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
