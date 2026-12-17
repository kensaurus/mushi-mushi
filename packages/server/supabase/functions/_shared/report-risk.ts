/**
 * FILE: packages/server/supabase/functions/_shared/report-risk.ts
 * PURPOSE: The risk tier of a report's next fix, before it is written: from the files its own text
 *          names (title, summary, description, diagnosis), by the quality gate's path rules
 *          (quality-gate.ts pathRisk). Used by the attention budget (D31, amended 2026-12-17).
 *
 *            high     it names a high-risk file (the database, sign-in, payments, CI, dependencies,
 *                     server functions…), or it is a security finding;
 *            low      it names files, and none of them is high risk;
 *            unknown  it names no file. Unknown is never low.
 *
 * Pure.
 */

import { pathRisk } from './quality-gate.ts'

export type ReportTier = 'low' | 'high' | 'unknown'

export interface ReportText {
  source?: string | null
  component?: string | null
  title?: string | null
  summary?: string | null
  description?: string | null
  root_cause?: string | null
  s2_component?: string | null
  suggested_fix?: string | null
}

/** Columns of a report reportTier reads (PostgREST select). */
export const REPORT_TIER_COLUMNS =
  'id, source, component, title, summary, description, root_cause:stage2_analysis->>rootCause, s2_component:stage2_analysis->>component, suggested_fix:stage2_analysis->>suggestedFix'

const SECURITY_SOURCES: ReadonlySet<string> = new Set(['security_check', 'security_advisory', 'security_scan'])
const FILE_EXT = /\.(?:tsx?|jsx?|[cm]js|[cm]ts|vue|svelte|astro|css|scss|less|html?|sql|json|jsonc|ya?ml|toml|mdx?|py|rb|go|rs|java|kt|swift|php|sh|prisma|xml|plist|gradle|lock|env)$/i
const MAX_TEXT = 20_000

/** The files a text names: tokens of path characters that end in a known file extension, without ":line". */
export function namedFiles(text: string): string[] {
  const out = new Set<string>()
  for (const raw of text.slice(0, MAX_TEXT).split(/[^\w@.()[\]/:-]+/)) {
    const t = raw.replace(/:\d+(?::\d+)?(?:-\d+)?$/, '').replace(/^[(.:/-]+(?=[\w@[(.])/, '').replace(/[).:,-]+$/, '')
    if (t.length >= 4 && t.length <= 200 && FILE_EXT.test(t) && !/^https?:/i.test(raw)) out.add(t)
  }
  return [...out]
}

export function reportTier(r: ReportText | null | undefined): ReportTier {
  if (!r) return 'unknown'
  if (r.source && SECURITY_SOURCES.has(r.source)) return 'high'
  const files = namedFiles([r.component, r.s2_component, r.title, r.summary, r.description, r.root_cause, r.suggested_fix].filter((t): t is string => typeof t === 'string').join('\n'))
  if (files.length === 0) return 'unknown'
  return files.some((f) => pathRisk(f).tier === 'high') ? 'high' : 'low'
}

/** Several reports in one fix: the strictest tier (high, then unknown). */
export function worstTier(tiers: readonly ReportTier[]): ReportTier {
  if (tiers.length === 0 || tiers.includes('unknown')) return tiers.includes('high') ? 'high' : 'unknown'
  return tiers.includes('high') ? 'high' : 'low'
}
