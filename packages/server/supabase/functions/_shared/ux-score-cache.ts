/**
 * FILE: packages/server/supabase/functions/_shared/ux-score-cache.ts
 * PURPOSE: Plan 025 P8 / ADR 0072: score a scorecard page only when what it
 *          shows changed. Pure apart from Web Crypto (Deno and Node 22).
 *
 * The cache key is what the model would be shown, minus the numbers that move
 * on every load:
 *   - the prompt version (a rubric change re-scores every page);
 *   - the viewport;
 *   - the page's text facts: title, breadcrumb, headings, visible text,
 *     controls, axe counts and rules, sideways scroll, whether the console
 *     had errors;
 *   - a perceptual hash of the settled screenshot (the CLI's 64-bit dHash),
 *     so a moved layout or a new colour is a new key;
 *   - for a public page only, the look question's version (ADR 0067,
 *     2026-12-22). A signed-in page's key is the same as before it.
 * Left out: settle time, layout shift, the early text and the error count.
 * Those vary run to run, and the two caps they feed are re-applied to the
 * reused score from today's facts (reuseScore), so a slower page still loses
 * its speed score.
 * Left out of the words too: the build time a version line shows in brackets
 * ("v1.4.0 (2026.12.14.1104)", withoutBuildTime). It moves with every build
 * and says nothing about the page. Only the key leaves it out: the model is
 * sent, and the row keeps, the words as captured.
 *
 * Text is in the key because a 9×8 dHash does not see copy change ("Not run
 * yet" → "7 of 7 passed"), and truthfulness and copy are scored dimensions.
 * No shot hash, no key: an older CLI keeps scoring every page.
 */

import {
  applyFacts,
  evidenceSeenIn,
  UX_DIMENSIONS,
  UX_LOOK_VERSION,
  UX_SCORECARD_PROMPT_VERSION,
  type UxDimension,
  type UxPageFacts,
  type UxPageScore,
} from './ux-scorecard.ts'

/** A reused verdict is at most this old; a newer model or rubric gets its turn. */
export const UX_SCORE_CACHE_DAYS = 30
const SHOT_HASH_RE = /^[0-9a-f]{16}$/

/** A version label and, right after it, its build time: "vdev (2026.12.14.1104)", "v1.4.0 (2026.12.14.1104)". */
const BUILD_TIME_RE = /\b(v(?:dev|\d[\w.+-]*) ?)\(\d{4}\.\d{2}\.\d{2}\.\d{4}\)/g

/**
 * Pure: the words with one fixed build time (zeros), so two builds read the same
 * and a quote of it keeps its length. The label stays, so a new version is
 * still a change, and so is any date, price or count that no version label
 * stands in front of.
 */
export function withoutBuildTime(text: string): string {
  return text.replace(BUILD_TIME_RE, '$1(0000.00.00.0000)')
}

/** Pure: the canonical text the key hashes. Exported for tests. */
export function scoreCacheInput(facts: UxPageFacts, shotHash: string, promptVersion = UX_SCORECARD_PROMPT_VERSION): string {
  const axe = facts.axe ? { c: facts.axe.critical, s: facts.axe.serious, r: [...facts.axe.rules].sort() } : null
  return JSON.stringify([
    promptVersion,
    `${facts.viewport.width}x${facts.viewport.height}`,
    facts.path,
    withoutBuildTime(facts.title),
    withoutBuildTime(facts.breadcrumb ?? ''),
    facts.headings.map(withoutBuildTime),
    withoutBuildTime(facts.text),
    facts.controls.map(withoutBuildTime),
    axe,
    facts.overflowX,
    facts.consoleErrors > 0,
    shotHash,
    ...(facts.publicPage === true ? [UX_LOOK_VERSION] : []),
  ])
}

/** sha256 hex of the page's cache input, or null when the CLI sent no usable shot hash. */
export async function scoreCacheKey(facts: UxPageFacts, shotHash: unknown, promptVersion = UX_SCORECARD_PROMPT_VERSION): Promise<string | null> {
  if (typeof shotHash !== 'string' || !SHOT_HASH_RE.test(shotHash)) return null
  const bytes = new TextEncoder().encode(scoreCacheInput(facts, shotHash, promptVersion))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * The shot hash of a picture's bytes: the first 16 hex of its sha256, the
 * same as the MCP upload sends. The website check computes it from the
 * picture it stored, so an unchanged page keeps its score instead of drawing
 * a second, different sample (two checks of one build, 2026-12-01: the same
 * screen moved 4 → 7 because nothing was reused).
 */
export async function shotHashOfBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Pure: an earlier verdict for the same capture, re-read against today's
 * facts. The model's own numbers (`capped[d]` where a fact had capped it)
 * are capped again by today's settle time and axe results; evidence is
 * checked against today's text, build times aside, as the key left them out.
 * Null when the stored verdict is not a
 * scorecard verdict of this prompt version.
 */
export function reuseScore(cached: unknown, facts: UxPageFacts, promptVersion = UX_SCORECARD_PROMPT_VERSION): UxPageScore | null {
  if (!cached || typeof cached !== 'object') return null
  const c = cached as Partial<UxPageScore>
  if (c.promptVersion !== promptVersion || !c.scores || typeof c.scores !== 'object') return null
  const raw = {} as Record<UxDimension, number>
  for (const d of UX_DIMENSIONS) {
    const n = Number(c.capped?.[d] ?? c.scores[d])
    if (!Number.isFinite(n)) return null
    raw[d] = Math.max(1, Math.min(10, Math.round(n)))
  }
  const words = {
    title: withoutBuildTime(facts.title),
    breadcrumb: withoutBuildTime(facts.breadcrumb ?? ''),
    headings: facts.headings.map(withoutBuildTime),
    controls: facts.controls.map(withoutBuildTime),
    text: withoutBuildTime(facts.text),
    earlyText: withoutBuildTime(facts.earlyText ?? ''),
  }
  const issues = (Array.isArray(c.issues) ? c.issues : []).map((i) => ({ ...i, evidenceSeen: evidenceSeenIn(withoutBuildTime(String(i.evidence ?? '')), words) }))
  // Evidence is re-checked against today's text first: a finding whose quote is gone no longer drags the page.
  const { scores, capped, overall } = applyFacts(raw, facts, issues)
  return {
    key: facts.key,
    page: typeof c.page === 'string' ? c.page : '',
    scores,
    why: c.why ?? {},
    capped,
    overall,
    issues,
    claims: Array.isArray(c.claims) ? c.claims : [],
    promptVersion,
    ...(typeof c.model === 'string' ? { model: c.model } : {}),
    ...(facts.publicPage === true && c.look?.version === UX_LOOK_VERSION ? { look: c.look } : {}),
  }
}

/** Pure: the cutoff a reusable verdict must be newer than. */
export function scoreCacheCutoff(now: Date, days = UX_SCORE_CACHE_DAYS): string {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
}

export interface RunCostRow {
  cost_usd: number | string | null
  judge_cached: boolean | null
  score: number | null
}

/**
 * Pure: a page's cost once one more call was made for it (a second look). Null
 * when either is unpriced: the run then counts the page as unpriced, where a
 * sum of the known half would read as the whole.
 */
export function addPageCost(before: number | string | null | undefined, more: number | null): number | null {
  const n = before == null ? NaN : Number(before)
  return Number.isFinite(n) && more != null ? Math.round((n + more) * 1e6) / 1e6 : null
}

/**
 * Pure: a scorecard run's cost from its pages: total USD, pages scored by a
 * model call, pages reused, pages with an unpriced call. A reused page costs
 * 0 until a second look is paid for it.
 */
export function runCostFromSurfaces(rows: readonly RunCostRow[]): { cost_usd: number; cost: { judged: number; cached: number; unpriced: number } } {
  let usd = 0
  let judged = 0
  let cached = 0
  let unpriced = 0
  for (const r of rows) {
    if (r.score == null) continue
    if (r.judge_cached) cached++
    else judged++
    const n = r.cost_usd == null ? NaN : Number(r.cost_usd)
    if (Number.isFinite(n)) usd += n
    else unpriced++
  }
  return { cost_usd: Math.round(usd * 1e6) / 1e6, cost: { judged, cached, unpriced } }
}
