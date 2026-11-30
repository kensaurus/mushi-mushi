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
 *   - a cause is "on many screens" only when it covers two or more distinct
 *     screens after duplicates; contradictions are counted on their own;
 *   - causes are read serious first, then by causeRank on distinct screens;
 *   - a check is compared only with an earlier check of the same platform,
 *     viewport and rubric version, screen by screen, and a screen is better
 *     or worse only when it moved by 2 points or more.
 *
 * No I/O, no Deno or Node globals: vitest and Deno both load it as is.
 */

import { causeRank, normText, typicalScore, type UxCause, type UxIssue, type UxPageFacts } from './ux-scorecard.ts'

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

/** Pure: a screen's problems as "N serious, M other". */
export function issueCounts(issues: ReadonlyArray<Pick<UxIssue, 'severity' | 'evidenceSeen'>>): { serious: number; other: number } {
  const serious = issues.filter(isSerious).length
  return { serious, other: issues.length - serious }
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
  serious: number
  other: number
  /** Causes that cover two or more distinct screens. */
  manyScreens: number
  /** Causes where two screens (or one) disagree about the same thing. */
  contradictions: number
}

/** Pure: the distinct screens a cause covers once duplicates are set aside. */
export function causeScreens(c: Pick<UxCause, 'pages'>, sameAs: ReadonlyMap<string, string>): number {
  return new Set(c.pages.map((p) => sameAs.get(p.key) ?? p.key)).size
}

/** Pure: the run's headline numbers, duplicates set aside. */
export function summarizeRun(pages: readonly StatPage[], causes: ReadonlyArray<Pick<UxCause, 'kind' | 'pages'>>, sameAs: ReadonlyMap<string, string>): RunSummary {
  const counted = pages.filter((p) => !sameAs.has(p.key))
  const bands: Record<ScoreBand, number> = { needsWork: 0, ok: 0, good: 0 }
  let serious = 0
  let other = 0
  for (const p of counted) {
    bands[scoreBand(p.overall)] += 1
    const n = issueCounts(p.issues)
    serious += n.serious
    other += n.other
  }
  return {
    screens: counted.length,
    duplicates: pages.length - counted.length,
    typical: typicalScore(counted.map((p) => p.overall)),
    bands,
    serious,
    other,
    manyScreens: causes.filter((c) => c.kind !== 'contradiction' && causeScreens(c, sameAs) >= 2).length,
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

/** A screen is better or worse only when its score moved by this much. */
export const COMPARE_MIN_CHANGE = 2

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
}

/**
 * Pure: two checks screen by screen. Screens match by key; a duplicate on
 * either side is left out; a screen is better or worse only when it moved
 * by COMPARE_MIN_CHANGE or more, else it is the same.
 */
export function compareChecks(
  current: ReadonlyArray<{ key: string; overall: number }>,
  currentSameAs: ReadonlyMap<string, string>,
  previous: { runId: string; at: string; pages: ReadonlyArray<{ key: string; overall: number }>; sameAs: ReadonlyMap<string, string> },
): CheckComparison {
  const before = new Map(previous.pages.filter((p) => !previous.sameAs.has(p.key)).map((p) => [p.key, p.overall]))
  const out: CheckComparison = { runId: previous.runId, at: previous.at, compared: 0, better: [], worse: [], same: 0 }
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
  return out
}
