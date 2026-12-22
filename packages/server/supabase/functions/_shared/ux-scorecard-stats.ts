// SPDX-License-Identifier: MIT
/**
 * FILE: packages/server/supabase/functions/_shared/ux-scorecard-stats.ts
 * PURPOSE: The numbers a scorecard run shows (ADR 0067 corrections,
 *          2026-11-30), pure, so the Screens page and the scorecard view
 *          read one set of rules:
 *
 *   - duplicates are set aside before any number: two screens with the same
 *     picture, or the same visible text and controls, are one screen; the
 *     first by key is kept, the others are "same as" it;
 *   - the headline is a typical score (the median, a whole number) and a
 *     count in three bands, never a one-decimal mean of ordinal scores;
 *   - "serious" means one thing everywhere: high impact, with evidence seen
 *     on the screen; everything else is "other";
 *   - a cause is "on many screens" when it covers two or more distinct
 *     screens after duplicates, a contradiction too (the tile counts the rows
 *     that say "Seen on N screens"); contradictions are also counted on their own;
 *   - causes are read serious first, then by causeRank on distinct screens;
 *   - a check is compared only with an earlier check of the same platform,
 *     viewport and rubric version, screen by screen, and a screen is better
 *     or worse only when it moved by 2 points or more.
 *
 * No I/O, no Deno or Node globals: vitest and Deno both load it as is.
 */

import { causeRank, evidenceSeenIn, normText, typicalScore, type UxCause, type UxIssue, type UxPageFacts, type UxSeverity } from './ux-scorecard.ts'

// ── Duplicates ──────────────────────────────────────────────────────────────

/** Fewer characters than this of text and controls cannot tell two screens apart. */
const MIN_FINGERPRINT_CHARS = 24

/**
 * Pure: what a screen shows, as one string: its visible text and its
 * controls, normalised. Null when there is too little to tell screens apart
 * (a picture uploaded with no text read from it): such screens are never
 * matched on text.
 */
export function screenFingerprint(f: Pick<UxPageFacts, 'text' | 'controls'> | null | undefined): string | null {
  if (!f) return null
  const text = normText(f.text ?? '')
  const controls = (f.controls ?? []).map((c) => normText(c)).filter(Boolean)
  if (text.length + controls.join('').length < MIN_FINGERPRINT_CHARS) return null
  return `${text}\u0000${controls.join('\u0001')}`
}

export interface DuplicateInput {
  key: string
  /** A hash of the picture itself, when known: an identical picture is the same screen. */
  pictureHash?: string | null
  facts?: Pick<UxPageFacts, 'text' | 'controls'> | null
}

/**
 * Pure: screens that are the same as another one, as key → the key it is the
 * same as. Keys are walked in order (plain string order), so the kept screen
 * is the first by key (`/account` before `/account?tab=stats`) and the rule
 * never depends on the run's order.
 */
export function findDuplicates(pages: readonly DuplicateInput[]): Map<string, string> {
  const sameAs = new Map<string, string>()
  const byPrint = new Map<string, string>()
  const byPicture = new Map<string, string>()
  const sorted = [...pages].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  for (const p of sorted) {
    if (sameAs.has(p.key)) continue
    const print = screenFingerprint(p.facts)
    const picture = p.pictureHash || null
    const first = (picture ? byPicture.get(picture) : undefined) ?? (print ? byPrint.get(print) : undefined)
    if (first && first !== p.key) {
      sameAs.set(p.key, first)
      continue
    }
    if (picture && !byPicture.has(picture)) byPicture.set(picture, p.key)
    if (print && !byPrint.has(print)) byPrint.set(print, p.key)
  }
  return sameAs
}

// ── Severity ────────────────────────────────────────────────────────────────

/** Pure: a serious problem: high impact, with its evidence seen on the screen. */
export function isSerious(i: Pick<UxIssue, 'severity' | 'evidenceSeen'>): boolean {
  return i.severity === 'high' && i.evidenceSeen
}

/**
 * Pure: a screen's problems as "N serious, M other". An issue that carries its
 * cause's verdict (`serious`, from consolidateCauses) counts by it, so one
 * cause reads with one severity on every screen it is on.
 */
export function issueCounts(issues: ReadonlyArray<Pick<UxIssue, 'severity' | 'evidenceSeen'> & { serious?: boolean }>): { serious: number; other: number } {
  const serious = issues.filter((i) => i.serious ?? isSerious(i)).length
  return { serious, other: issues.length - serious }
}

// ── One cause, one severity, its real screens ───────────────────────────────

export interface CauseScreen {
  key: string
  label: string
}

/** A scored screen's issues, as consolidateCauses matches them to causes. */
export interface CausePageIssues {
  key: string
  label: string
  issues: ReadonlyArray<Pick<UxIssue, 'title' | 'severity' | 'evidenceSeen' | 'evidence'>>
  /** What the screen showed, when kept: a contradiction lists a screen only when its evidence is on it. */
  facts?: Pick<UxPageFacts, 'text' | 'title' | 'controls' | 'headings' | 'earlyText' | 'breadcrumb'> | null
}

/**
 * Pure: a contradiction's evidence is on this screen: a quoted phrase of it is
 * in the screen's words, or every number it cites is (R15, owner's re-check
 * 2026-12-01: "Japanese lengths match English word counts" listed a preface
 * whose evidence quoted the epilogue's "4,717"). A screen with no facts kept
 * is listed, as before.
 */
export function contradictionOnScreen(evidence: string, facts: CausePageIssues['facts']): boolean {
  if (!facts) return true
  const f = { title: facts.title ?? '', breadcrumb: facts.breadcrumb ?? '', headings: facts.headings ?? [], controls: facts.controls ?? [], text: facts.text ?? '', earlyText: facts.earlyText ?? '' }
  // A screen with no words read from it (a picture dropped without facts.json) cannot be checked: listed, as before.
  if (!f.text.trim() && !f.earlyText.trim() && !f.headings.length && !f.controls.length) return true
  if (evidenceSeenIn(evidence, f)) return true
  const numbers = [...new Set((evidence.match(/\d[\d,.]*\d|\d{2,}/g) ?? []).map((n) => n.replace(/[,.]/g, '')))].filter((n) => n.length >= 2)
  if (!numbers.length) return false
  const onScreen = [f.title, f.breadcrumb, f.headings.join(' '), f.controls.join(' '), f.text, f.earlyText].join(' ').replace(/(\d)[,.](?=\d)/g, '$1').split(/\D+/)
  return numbers.every((n) => onScreen.includes(n))
}

export type ConsolidatedCause<T> = T & {
  /** Distinct screens that really carry the cause (duplicates set aside). */
  screens: number
  /** Those screens, every one, so the console can list them all. */
  screenList: CauseScreen[]
  serious: boolean
}

const SEV_ORDER: Record<UxSeverity, number> = { high: 3, medium: 2, low: 1 }

/** A cause title without its "(shared root)" suffix, for matching the same cause twice. */
function causeTitleKey(title: string): string {
  return normText(title.replace(/\s*\([^()]*\)\s*$/, ''))
}

/**
 * Pure: the run's causes read so each number means one thing (live walk
 * 2026-12-01: "drops word spaces" was serious on two screens and other on a
 * third; "Seen on 6 screens" where 3 carried it; the serious tile said 3 and
 * the list showed 2).
 *
 *   - The same cause twice (same dimension, same title, same kind) is one cause.
 *   - Its screens are the ones that really carry it: a screen with an issue of
 *     that cause (same issue title, or the same quoted evidence). A page the
 *     grouping model only named is not "seen on". A contradiction keeps its
 *     pages: two screens disagreeing need no issue of their own.
 *   - Its severity is the highest of its findings (max, not majority: one
 *     screen where it misleads is enough to fix it first). It is serious when
 *     that is high and some finding's evidence was seen on its screen.
 *   - A cause no scored screen carries is dropped.
 *
 * With no screens given (an old run read without its pages) causes are kept
 * as stored. Ordered serious first, then by causeRank on distinct screens.
 */
export function consolidateCauses<T extends Pick<UxCause, 'dimension' | 'severity' | 'evidenceSeen' | 'pages' | 'confidence' | 'kind' | 'patternKey' | 'title'>>(
  causes: readonly T[],
  pages: readonly CausePageIssues[],
  sameAs: ReadonlyMap<string, string>,
): Array<ConsolidatedCause<T>> {
  // 1. The same cause twice is one cause (the first, by rank, keeps its key and words).
  const merged = new Map<string, T>()
  for (const c of causes) {
    const id = `${c.dimension}|${c.kind === 'contradiction' ? 'c' : 's'}|${causeTitleKey(c.title)}`
    const cur = merged.get(id)
    if (!cur) {
      merged.set(id, { ...c, pages: [...c.pages] })
      continue
    }
    for (const p of c.pages) if (!cur.pages.some((x) => x.key === p.key && x.issueTitle === p.issueTitle)) cur.pages.push(p)
    if (SEV_ORDER[c.severity] > SEV_ORDER[cur.severity]) cur.severity = c.severity
    cur.evidenceSeen = cur.evidenceSeen || c.evidenceSeen
    cur.confidence = Math.max(cur.confidence, c.confidence)
    if (cur.kind === 'page' && new Set(cur.pages.map((p) => p.key)).size > 1) (cur as { kind: UxCause['kind'] }).kind = 'shared'
  }
  const byKey = new Map(pages.map((p) => [p.key, p]))
  const out: Array<{ c: ConsolidatedCause<T>; rank: number }> = []
  for (const c of merged.values()) {
    const screens = new Map<string, CauseScreen>()
    const carrying: UxCause['pages'] = []
    let severity: UxSeverity | null = null
    let seen = false
    for (const cp of c.pages) {
      const page = byKey.get(cp.key)
      const canonical = sameAs.get(cp.key) ?? cp.key
      if (!pages.length) {
        carrying.push(cp)
        screens.set(canonical, { key: canonical, label: byKey.get(canonical)?.label ?? cp.label })
        continue
      }
      const ev = normText(cp.evidence ?? '')
      const found = page ? page.issues.filter((i) => i.title === cp.issueTitle || (ev.length >= 6 && normText(i.evidence) === ev)) : []
      if (!found.length && c.kind !== 'contradiction') continue
      // A contradiction's screen with no finding of its own is listed only when its evidence is on it.
      if (!found.length && !contradictionOnScreen(cp.evidence ?? '', page?.facts)) continue
      for (const i of found) {
        if (!severity || SEV_ORDER[i.severity] > SEV_ORDER[severity]) severity = i.severity
        seen = seen || i.evidenceSeen
      }
      carrying.push(cp)
      screens.set(canonical, { key: canonical, label: byKey.get(canonical)?.label ?? page?.label ?? cp.label })
    }
    if (pages.length && !screens.size) continue
    const finalSeverity = severity ?? c.severity
    const evidenceSeen = severity ? seen : c.evidenceSeen
    const screenList = [...screens.values()]
    const rank = causeRank({ severity: finalSeverity, confidence: c.confidence, kind: c.kind, pages: Array.from({ length: screenList.length }) as UxCause['pages'] })
    // `pages` keeps only the pages that carry the cause, so no list reads longer than "seen on".
    out.push({ c: { ...c, pages: carrying, severity: finalSeverity, evidenceSeen, screens: screenList.length, screenList, serious: isSerious({ severity: finalSeverity, evidenceSeen }) }, rank })
  }
  return out
    .sort((a, b) => Number(b.c.serious) - Number(a.c.serious) || b.rank - a.rank || (a.c.patternKey < b.c.patternKey ? -1 : a.c.patternKey > b.c.patternKey ? 1 : 0))
    .map((x) => x.c)
}

/**
 * Pure: which cause each screen's issue belongs to, as `${screenKey}|${issueTitle}`
 * → the cause's key and verdict, so a screen's issue reads with its cause's
 * one severity.
 */
export function issueCauseIndex(causes: ReadonlyArray<Pick<UxCause, 'patternKey' | 'pages' | 'severity'> & { serious: boolean }>): Map<string, { causeKey: string; severity: UxSeverity; serious: boolean }> {
  const out = new Map<string, { causeKey: string; severity: UxSeverity; serious: boolean }>()
  for (const c of causes) for (const p of c.pages) {
    const id = `${p.key}|${p.issueTitle}`
    if (!out.has(id)) out.set(id, { causeKey: c.patternKey, severity: c.severity, serious: c.serious })
  }
  return out
}

// ── The headline ────────────────────────────────────────────────────────────

export type ScoreBand = 'needsWork' | 'ok' | 'good'

/** Pure: a score's band: needs work (4 or less), OK with problems (5–6), good (7 or more). */
export function scoreBand(score: number): ScoreBand {
  if (score <= 4) return 'needsWork'
  if (score <= 6) return 'ok'
  return 'good'
}

export interface StatPage {
  key: string
  overall: number
  issues: ReadonlyArray<Pick<UxIssue, 'severity' | 'evidenceSeen'>>
}

export interface RunSummary {
  /** Scored screens counted (duplicates left out). */
  screens: number
  /** Scored screens set aside as the same as another. */
  duplicates: number
  /** The median score of the counted screens, a whole number. */
  typical: number | null
  bands: Record<ScoreBand, number>
  /** Serious causes (one severity per cause): the same rows the causes list marks serious. */
  serious: number
  /** Every other cause. */
  other: number
  /** Causes that cover two or more distinct screens, contradictions included. */
  manyScreens: number
  /** Causes where two screens (or one) disagree about the same thing. */
  contradictions: number
}

/** Pure: the distinct screens a cause covers once duplicates are set aside. */
export function causeScreens(c: Pick<UxCause, 'pages'>, sameAs: ReadonlyMap<string, string>): number {
  return new Set(c.pages.map((p) => sameAs.get(p.key) ?? p.key)).size
}

/**
 * Pure: the run's headline numbers, duplicates set aside. Serious and other
 * count causes, the way the causes list shows them (a cause on three screens
 * is one serious problem, not three): pass causes from consolidateCauses. A
 * cause without its own verdict is judged by isSerious and causeScreens.
 */
export function summarizeRun(
  pages: readonly StatPage[],
  causes: ReadonlyArray<Pick<UxCause, 'kind' | 'pages' | 'severity' | 'evidenceSeen'> & { serious?: boolean; screens?: number }>,
  sameAs: ReadonlyMap<string, string>,
): RunSummary {
  const counted = pages.filter((p) => !sameAs.has(p.key))
  const bands: Record<ScoreBand, number> = { needsWork: 0, ok: 0, good: 0 }
  for (const p of counted) bands[scoreBand(p.overall)] += 1
  const serious = causes.filter((c) => c.serious ?? isSerious(c)).length
  return {
    screens: counted.length,
    duplicates: pages.length - counted.length,
    typical: typicalScore(counted.map((p) => p.overall)),
    bands,
    serious,
    other: causes.length - serious,
    // Every cause on two or more screens, contradictions too: the tile counts the rows that say "Seen on N screens".
    manyScreens: causes.filter((c) => (c.screens ?? causeScreens(c, sameAs)) >= 2).length,
    contradictions: causes.filter((c) => c.kind === 'contradiction').length,
  }
}

// ── Causes, in the order to fix them ────────────────────────────────────────

export type RankedCause<T> = T & { screens: number; serious: boolean }

/**
 * Pure: causes in the order to fix them: serious first (high impact with
 * evidence seen), then by causeRank counted on distinct screens, then by key.
 * Each carries the distinct screens it covers and whether it is serious.
 */
export function orderCauses<T extends Pick<UxCause, 'severity' | 'evidenceSeen' | 'pages' | 'confidence' | 'kind' | 'patternKey'>>(causes: readonly T[], sameAs: ReadonlyMap<string, string>): Array<RankedCause<T>> {
  const ranked = causes.map((c) => {
    const screens = causeScreens(c, sameAs)
    // causeRank reads reach from the page count: count distinct screens, not duplicates.
    const rank = causeRank({ severity: c.severity, confidence: c.confidence, kind: c.kind, pages: Array.from({ length: screens }) as UxCause['pages'] })
    return { c: { ...c, screens, serious: isSerious(c) }, rank }
  })
  return ranked
    .sort((a, b) => Number(b.c.serious) - Number(a.c.serious) || b.rank - a.rank || (a.c.patternKey < b.c.patternKey ? -1 : a.c.patternKey > b.c.patternKey ? 1 : 0))
    .map((x) => x.c)
}

// ── Comparing two checks ────────────────────────────────────────────────────

/**
 * How far one screen's score can move between two reviews of the same build:
 * ±2 on the 10-point scale. Repeated LLM-judge runs at fixed settings vary by
 * about ±1 point per item, more on multi-step judgements (arXiv 2606.19544,
 * 2603.14732); two checks of one build six hours apart disagreed on 16 of 25
 * screens (live walk 2026-12-01). Tighten it once measured on our own runs.
 */
export const SCORE_MARGIN = 2

/** A screen is better or worse only when its score moved by at least the margin. */
export const COMPARE_MIN_CHANGE = SCORE_MARGIN

/** The build a check shows, as one comparable label ("1.4.0 (812)"), or null when it recorded none. */
export function runBuild(r: { app_version?: string | null; build_number?: string | null; ota_id?: string | null; commit_sha?: string | null } | null | undefined): string | null {
  if (!r) return null
  const parts: string[] = []
  if (r.app_version) parts.push(r.app_version.trim())
  if (r.build_number) parts.push(`(${r.build_number.trim()})`)
  if (r.ota_id) parts.push(r.ota_id.trim())
  if (r.commit_sha) parts.push(r.commit_sha.trim().slice(0, 7))
  return parts.length ? parts.join(' ') : null
}

export interface ComparableRun {
  local_run_id: string
  started_at: string
  platform?: string | null
  detail?: string | null
  counts?: { prompt?: string } | null
}

/** Pure: the viewport a run was taken at, from its detail line ("… · viewport 411x914"). */
export function runViewport(r: Pick<ComparableRun, 'detail'>): string | null {
  return /viewport (\d{3,4}x\d{3,4})/.exec(r.detail ?? '')?.[1] ?? null
}

/** Pure: whether an earlier run can be compared with this one: same platform, viewport and rubric version. */
export function comparableRuns(current: ComparableRun, earlier: ComparableRun): boolean {
  if (earlier.started_at >= current.started_at) return false
  if ((earlier.platform || 'web') !== (current.platform || 'web')) return false
  if (runViewport(earlier) !== runViewport(current)) return false
  const a = current.counts?.prompt ?? null
  const b = earlier.counts?.prompt ?? null
  return !!a && a === b
}

/**
 * Pure: the earlier checks the compare header may use, newest first (`runs` is newest first).
 * A partial check (partialRunIds: far fewer screens than one of the same kind that week) is
 * never one: "Compared 10 screens with the check on 5 Dec" read the 10-screen partial check
 * instead of the 60-screen one the page itself calls the headline (owner walk 2026-12-09, F30).
 */
export function compareCandidates<T extends { id: string }>(current: ComparableRun, runs: readonly T[], partial: ReadonlySet<string>, max = 3): T[] {
  return runs.filter((r) => !partial.has(r.id) && comparableRuns(current, r as unknown as ComparableRun)).slice(0, max)
}

/** Pure: the model most of a run's pages were scored by, or null when none says. */
export function runModel(pages: ReadonlyArray<{ model?: string | null }>): string | null {
  const n = new Map<string, number>()
  for (const p of pages) if (p.model) n.set(p.model, (n.get(p.model) ?? 0) + 1)
  let best: string | null = null
  for (const [m, c] of n) if (best === null || c > n.get(best)!) best = m
  return best
}

export interface CheckComparison {
  /** The earlier check compared with. */
  runId: string
  at: string
  /** Screens found in both checks (duplicates on either side left out). */
  compared: number
  better: Array<{ key: string; from: number; to: number }>
  worse: Array<{ key: string; from: number; to: number }>
  same: number
  /** A screen moving less than this is the review's own wobble (SCORE_MARGIN). */
  margin: number
  /** The builds the two checks show (runBuild), null when a check recorded none. */
  currentBuild: string | null
  previousBuild: string | null
  /**
   * 'changes': both checks recorded a build and they differ, so a move can
   * come from the app. 'noise': the same build, or a build missing on either
   * side: every move comes from the review, never "better" or "worse" for users.
   */
  verdict: 'changes' | 'noise'
  /** One plain line for the compare header. */
  summary: string
}

/** Pure: the compare header's one line. */
export function compareSummary(c: Pick<CheckComparison, 'verdict' | 'better' | 'worse' | 'same' | 'currentBuild' | 'previousBuild' | 'margin'>): string {
  if (c.verdict === 'noise') {
    if (c.currentBuild && c.currentBuild === c.previousBuild) return 'Same version: differences come from the review, not your app.'
    if (!c.currentBuild && !c.previousBuild) return 'Neither check recorded an app version, so treat differences as the review’s, not your app’s.'
    return 'One check has no app version, so Mushi Mushi cannot tell if your app changed. Treat differences as the review’s.'
  }
  return `${c.previousBuild} → ${c.currentBuild}: ${c.better.length} better, ${c.worse.length} worse, ${c.same} within ±${c.margin}.`
}

/**
 * Pure: two checks screen by screen. Screens match by key; a duplicate on
 * either side is left out; a screen is better or worse only when it moved
 * by COMPARE_MIN_CHANGE or more, else it is the same. Two checks of the
 * same build (or where a build is unknown) are review noise (`verdict`).
 */
export function compareChecks(
  current: ReadonlyArray<{ key: string; overall: number }>,
  currentSameAs: ReadonlyMap<string, string>,
  previous: { runId: string; at: string; pages: ReadonlyArray<{ key: string; overall: number }>; sameAs: ReadonlyMap<string, string>; build?: string | null },
  currentBuild: string | null = null,
): CheckComparison {
  const before = new Map(previous.pages.filter((p) => !previous.sameAs.has(p.key)).map((p) => [p.key, p.overall]))
  const previousBuild = previous.build ?? null
  const verdict: CheckComparison['verdict'] = currentBuild && previousBuild && currentBuild !== previousBuild ? 'changes' : 'noise'
  const out: CheckComparison = { runId: previous.runId, at: previous.at, compared: 0, better: [], worse: [], same: 0, margin: SCORE_MARGIN, currentBuild, previousBuild, verdict, summary: '' }
  for (const p of current) {
    if (currentSameAs.has(p.key)) continue
    const from = before.get(p.key)
    if (from === undefined) continue
    out.compared += 1
    const change = p.overall - from
    if (change >= COMPARE_MIN_CHANGE) out.better.push({ key: p.key, from, to: p.overall })
    else if (change <= -COMPARE_MIN_CHANGE) out.worse.push({ key: p.key, from, to: p.overall })
    else out.same += 1
  }
  out.summary = compareSummary(out)
  return out
}
