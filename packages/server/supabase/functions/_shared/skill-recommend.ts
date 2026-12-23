/**
 * FILE: _shared/skill-recommend.ts
 * PURPOSE: Per-report skill recommendation for classify-report Stage 2.
 *
 * Mushi is a sieve, not a garbage collector: a report gets a skill only when the
 * vector match clears a calibrated bar, and otherwise gets nothing. There is no
 * keyword default. Before 2026-12-06 the bar was a cosine of 0.65, which this
 * embedding model never reaches, so 480 of 546 recommendations were the
 * hard-coded `debug-error` fallback.
 *
 * Every decision writes `reports.recommended_skills_meta` in the same update as
 * `reports.recommended_skills`, so the bar can be re-tuned from recorded numbers
 * and the console can show "recommended N, used M" per skill
 * (`public.skill_recommendation_precision`, migration 20261208150000).
 *
 * Pure apart from the injected db and embedder: no Deno globals and no npm:
 * value imports, so vitest imports it directly (skill-recommend.test.ts).
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** The model behind `agent_skills.description_embedding` (skill-sync) and the query. */
export const SKILL_REC_EMBEDDING_MODEL = 'text-embedding-3-small'

/**
 * The bar. Measured 2026-12-06 on hosted: 40 recent report embeddings
 * (text-embedding-3-small) against all 174 skill description embeddings.
 *
 *   best similarity per report:   min 0.286, median 0.395, p90 0.461, max 0.473
 *   best minus runner-up:         median 0.008, p75 0.021, p90 0.039, max 0.097
 *   runner-up minus third:        median 0.010
 *
 * FLOOR 0.42 sits above the median best match (15 of 40 reports clear it).
 * MARGIN 0.02 is about the p75 gap, twice the typical spacing between ranks, so
 * a pick stands clear of the skills below it instead of winning by noise.
 * Together they recommend for 2 of 40 reports (5%). The sample embedded report
 * text, while the recommender embeds the Stage 2 symptom query, so re-tune both
 * from `recommended_skills_meta` once real decisions accumulate.
 */
export const SKILL_REC_FLOOR = 0.42
export const SKILL_REC_MARGIN = 0.02
/** At most this many skills are recommended for one report. */
export const SKILL_REC_MAX = 3
/** Candidates read from `match_skills_in_sources` and recorded in the meta. */
export const SKILL_REC_CANDIDATES = 5
/**
 * Threshold passed to `match_skills_in_sources`. Cosine similarity is never below -1,
 * so the RPC returns the nearest candidates unfiltered and the bar lives here only.
 */
const RPC_NO_THRESHOLD = -1

export type SkillRecPath = 'vector' | 'none' | 'embedding_failed' | 'match_failed'
export type SkillRecReason =
  | 'cleared'
  | 'below_floor'
  | 'within_margin'
  | 'no_candidates'
  | 'embedding_failed'
  | 'match_failed'

export interface SkillCandidate {
  slug: string
  title: string
  description: string
  similarity: number
}

export interface RecommendedSkill {
  slug: string
  title: string
  rationale: string
}

/** Shape of `reports.recommended_skills_meta`. */
export interface SkillRecMeta {
  version: 1
  path: SkillRecPath
  reason: SkillRecReason
  model: string
  floor: number
  margin: number
  top_similarity: number | null
  second_similarity: number | null
  picked: number
  candidates: Array<{ slug: string; similarity: number }>
  decided_at: string
  error?: string
}

export interface SkillRecDecision {
  picked: SkillCandidate[]
  reason: 'cleared' | 'below_floor' | 'within_margin' | 'no_candidates'
  top: number | null
  second: number | null
}

/**
 * The rule. Rank candidates by similarity and recommend the top k for the
 * smallest k in 1..SKILL_REC_MAX where the k-th clears `floor` and stands at
 * least `margin` above the (k+1)-th. With k = 1 that is "the best match clears
 * the floor and beats the runner-up by the margin"; a larger k recommends a
 * group of close skills that together stand clear of the rest. A candidate with
 * no runner-up (a catalog smaller than k + 1) has nothing to be confused with
 * and counts as clear. No k qualifies: recommend nothing.
 */
export function decideSkillRecommendation(
  candidates: readonly SkillCandidate[],
  floor = SKILL_REC_FLOOR,
  margin = SKILL_REC_MARGIN,
): SkillRecDecision {
  const ranked = [...candidates]
    .filter((c) => Number.isFinite(c.similarity))
    .sort((a, b) => b.similarity - a.similarity)
  const top = ranked[0]?.similarity ?? null
  const second = ranked[1]?.similarity ?? null
  if (top === null) return { picked: [], reason: 'no_candidates', top, second }
  if (top < floor) return { picked: [], reason: 'below_floor', top, second }
  for (let k = 1; k <= Math.min(SKILL_REC_MAX, ranked.length); k++) {
    const kth = ranked[k - 1].similarity
    if (kth < floor) break
    const next = ranked[k]?.similarity
    if (next === undefined || kth - next >= margin) {
      return { picked: ranked.slice(0, k), reason: 'cleared', top, second }
    }
  }
  return { picked: [], reason: 'within_margin', top, second }
}

export interface SkillRecClassification {
  category: string
  severity: string
  summary: string
  component?: string
  rootCause?: string
  suggestedFix?: string
}

/** Symptom query from the structured Stage 2 output, never the raw user text. */
export function skillQuery(c: SkillRecClassification): string {
  return [
    `${c.severity} ${c.category} bug`,
    c.component ? `in ${c.component}` : '',
    c.summary,
    c.rootCause ? `Root cause: ${c.rootCause}` : '',
    c.suggestedFix ? `Fix direction: ${c.suggestedFix}` : '',
  ].filter(Boolean).join('. ').slice(0, 512)
}

/** One-line rationale from the skill description (no LLM call). */
export function buildRationale(description: string, c: Pick<SkillRecClassification, 'severity'>): string {
  const first = description.split('.')[0]?.trim() ?? description.slice(0, 120)
  const severity = c.severity === 'critical' ? 'Critical fix needed. ' : ''
  return `${severity}${first}.`.slice(0, 200)
}

const round4 = (n: number | null): number | null => (n === null ? null : Math.round(n * 10_000) / 10_000)

function meta(
  path: SkillRecPath,
  reason: SkillRecReason,
  decided: Partial<SkillRecDecision> & { candidates?: readonly SkillCandidate[] },
  now: Date,
  error?: string,
): SkillRecMeta {
  const m: SkillRecMeta = {
    version: 1,
    path,
    reason,
    model: SKILL_REC_EMBEDDING_MODEL,
    floor: SKILL_REC_FLOOR,
    margin: SKILL_REC_MARGIN,
    top_similarity: round4(decided.top ?? null),
    second_similarity: round4(decided.second ?? null),
    picked: decided.picked?.length ?? 0,
    candidates: [...(decided.candidates ?? [])]
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, SKILL_REC_CANDIDATES)
      .map((c) => ({ slug: c.slug, similarity: round4(c.similarity) as number })),
    decided_at: now.toISOString(),
  }
  if (error) m.error = error.slice(0, 200)
  return m
}

type Db = Pick<SupabaseClient, 'from' | 'rpc'>

export interface RecommendSkillsInput {
  db: Db
  /** Embeds the query with SKILL_REC_EMBEDDING_MODEL; throws when no embedder is configured. */
  embed: (text: string) => Promise<number[]>
  reportId: string
  /** The skill sources the report's app may read (skillScope). */
  sourceIds: () => Promise<string[]>
  classification: SkillRecClassification
  now?: () => Date
}

/**
 * Decide and store the recommendation for one report. Every path ends in one
 * update that writes `recommended_skills` (an empty list when nothing clears
 * the bar, which also clears an older pick) together with
 * `recommended_skills_meta`; the list is never written without its meta.
 * Throws when that update fails (the caller logs it; classification goes on).
 */
export async function recommendSkills(input: RecommendSkillsInput): Promise<SkillRecMeta> {
  const { skills, recorded } = await decideForReport(input, input.now?.() ?? new Date())
  const { error } = await input.db
    .from('reports')
    .update({ recommended_skills: skills, recommended_skills_meta: recorded })
    .eq('id', input.reportId)
  if (error) throw new Error(`recommended_skills write failed: ${error.message}`)
  return recorded
}

async function decideForReport(
  input: RecommendSkillsInput,
  now: Date,
): Promise<{ skills: RecommendedSkill[]; recorded: SkillRecMeta }> {
  let embedding: number[]
  try {
    embedding = await input.embed(skillQuery(input.classification))
  } catch (err) {
    return { skills: [], recorded: meta('embedding_failed', 'embedding_failed', {}, now, String(err)) }
  }

  let sources: string[]
  try {
    sources = await input.sourceIds()
  } catch (err) {
    return { skills: [], recorded: meta('match_failed', 'match_failed', {}, now, String(err)) }
  }

  // Pass the number[] directly; JSON.stringify relies on an implicit
  // string -> vector cast that can fail depending on client serialization.
  const { data, error } = await input.db.rpc('match_skills_in_sources', {
    query_embedding: embedding,
    source_ids: sources,
    match_threshold: RPC_NO_THRESHOLD,
    match_count: SKILL_REC_CANDIDATES,
  })
  if (error) {
    return { skills: [], recorded: meta('match_failed', 'match_failed', {}, now, error.message) }
  }

  const candidates = (data ?? []) as SkillCandidate[]
  const decided = decideSkillRecommendation(candidates)
  const skills = decided.picked.map((c) => ({
    slug: c.slug,
    title: c.title,
    rationale: buildRationale(c.description ?? '', input.classification),
  }))
  return {
    skills,
    recorded: meta(skills.length > 0 ? 'vector' : 'none', decided.reason, { ...decided, candidates }, now),
  }
}
