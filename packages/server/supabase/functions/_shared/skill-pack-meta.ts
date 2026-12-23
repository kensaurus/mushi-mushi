/**
 * FILE: packages/server/supabase/functions/_shared/skill-pack-meta.ts
 * PURPOSE: What skill-sync reads about a skills pack besides its SKILL.md
 *          files: the pack version, the family each skill belongs to, and a
 *          readable account of a sync that could not read every file.
 *
 * Families come from the pack's own generated index when it has one (the
 * kenji pack: `docs/SKILLS.md`, which lists all 174 skills including the
 * `skills-cursor/` ones, then `skills/<x>/references/index.md`). A slug the
 * index does not list falls back to the slug prefix (categoryFromSlug).
 *
 * One import, itself import-free, so vitest loads this file directly
 * (packages/server/src/__tests__/skill-pack-meta.test.ts).
 */

import { categoryFromSlug } from './skill-frontmatter.ts'

/** Index files skill-sync looks for, best first. Paths are repo-relative. */
export function packIndexCandidates(paths: readonly string[]): string[] {
  const out: string[] = []
  if (paths.includes('docs/SKILLS.md')) out.push('docs/SKILLS.md')
  for (const p of paths) {
    if (/^skills\/[^/]+\/references\/index\.md$/.test(p)) out.push(p)
  }
  return out
}

const SLUG_RE = /^[a-z][a-z0-9-]{0,63}$/
/** `## Audit — inspect` or `### Audit — inspect (32)`. */
const HEADING_RE = /^#{2,3}\s+(.+?)\s*$/
/** `` - `audit-ux`: … `` (references/index.md) or `` | `audit-ux` | … `` (docs/SKILLS.md). */
const SKILL_LINE_RE = /^\s*(?:[-*]|\|)\s*`([a-z][a-z0-9-]{0,63})`/

interface PackFamily {
  /** Category key stored on agent_skills.category. */
  key: string
  /** The heading as the pack wrote it, without a trailing "(N)" count. */
  label: string
  slugs: string[]
}

/** First word of a heading as a key: "Core & cross-cutting" → core. */
function headingKey(label: string): string {
  const word = label.toLowerCase().match(/[a-z][a-z0-9]*/)
  return word ? word[0] : 'other'
}

/**
 * The family's key: the slug prefix most of its skills share (so existing keys
 * such as `workflow`, `protocol` and `meta` stay the same), else the heading's
 * first word (`core`, `cursor`).
 */
function familyKey(label: string, slugs: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const s of slugs) {
    const dash = s.indexOf('-')
    if (dash > 0) counts.set(s.slice(0, dash), (counts.get(s.slice(0, dash)) ?? 0) + 1)
  }
  let best = ''
  let bestN = 0
  for (const [prefix, n] of counts) {
    if (n > bestN) {
      best = prefix
      bestN = n
    }
  }
  return bestN * 2 > slugs.length ? best : headingKey(label)
}

/**
 * Families from a generated skill index. Headings with no skill lines under
 * them (a table of contents, a "Families" summary table) are dropped. A slug
 * listed twice keeps its first family. Returns [] when nothing parses.
 */
export function parseSkillIndex(markdown: string): PackFamily[] {
  const families: PackFamily[] = []
  const seen = new Set<string>()
  let current: { label: string; slugs: string[] } | null = null
  const flush = () => {
    if (current && current.slugs.length > 0) {
      families.push({ key: familyKey(current.label, current.slugs), label: current.label, slugs: current.slugs })
    }
  }
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(HEADING_RE)
    if (heading) {
      flush()
      current = { label: heading[1].replace(/\s*\(\d+\)\s*$/, '').trim(), slugs: [] }
      continue
    }
    if (!current) continue
    const skill = line.match(SKILL_LINE_RE)
    if (skill && SLUG_RE.test(skill[1]) && !seen.has(skill[1])) {
      seen.add(skill[1])
      current.slugs.push(skill[1])
    }
  }
  flush()
  return families
}

/** slug → category key, from parsed families. */
export function categoryMap(families: readonly PackFamily[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const f of families) for (const s of f.slugs) map.set(s, f.key)
  return map
}

/** The pack's category for a slug: its index family, else the slug prefix. */
export function categoryFor(slug: string, fromIndex: ReadonlyMap<string, string> | null): string {
  return fromIndex?.get(slug) ?? categoryFromSlug(slug)
}

/** `version` from a root package.json, when it is a plausible version string. */
export function parsePackVersion(packageJson: string): string | null {
  try {
    const v = (JSON.parse(packageJson) as { version?: unknown }).version
    if (typeof v !== 'string') return null
    const t = v.trim()
    return /^v?\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]+)?$/.test(t) && t.length <= 64 ? t : null
  } catch {
    return null
  }
}

/** A 40-hex git commit id, lower-cased, or null. */
export function parseCommitSha(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : null
}

/** Raise it when the sync checks more than before, so a commit it already read is checked once more. */
const SKILL_CHECKS = 2

/** Counts stored in skill_sources.last_sync_stats. */
export interface SkillSyncStats {
  /** SKILL.md files found in the repo. */
  total: number
  /** Rows written (new, changed, or a full re-sync). */
  synced: number
  /** Read fine and unchanged since the last sync. */
  unchanged: number
  /** Read fine but not stored: no frontmatter, a missing field, a secret. */
  skipped: number
  /** Could not be read from GitHub or written to the catalog. */
  failed: number
  /** Read, and kept out by the AI scan (skill-intake.ts). */
  kept_out: number
  /** SKILL_CHECKS of the sync that wrote this. */
  checks: number
}

export function emptySyncStats(total = 0): SkillSyncStats {
  return { total, synced: 0, unchanged: 0, skipped: 0, failed: 0, kept_out: 0, checks: SKILL_CHECKS }
}

/**
 * The text for skill_sources.last_sync_error, or null when nothing failed and
 * nothing was kept out. A kept-out skill comes first, in its own words; the
 * others are named. Then how many files failed, the first reason, and what to
 * do when GitHub's rate limit is the cause. Each part is capped at 500 characters.
 */
export function describeSyncFailures(
  stats: SkillSyncStats,
  reasons: readonly string[],
  keptOut: ReadonlyArray<{ slug: string; notice: string }> = [],
): string | null {
  const [first, ...others] = [...keptOut].sort((a, b) => a.slug.localeCompare(b.slug))
  const also = others.length > 0 ? ` Also kept out: ${others.map((k) => k.slug).join(', ')}.` : ''
  const kept = first ? clip(first.notice) + clip(also) : null
  return [kept, describeFailed(stats, reasons)].filter(Boolean).join(' ') || null
}

const clip = (text: string) => (text.length > 500 ? `${text.slice(0, 499)}…` : text)

function describeFailed(stats: SkillSyncStats, reasons: readonly string[]): string | null {
  if (stats.failed === 0 && reasons.length === 0) return null
  const first = reasons[0] ? ` First error: ${reasons[0].replace(/\.$/, '')}.` : ''
  const rateLimited = reasons.some((r) => /rate limit/i.test(r))
  const hint = rateLimited
    ? ' GitHub rate-limited the sync: set GITHUB_TOKEN on the skill-sync function, then sync again.'
    : reasons.some((r) => /too big to check/.test(r))
      ? ' Skills that were read are saved. Put the skills in a smaller repo, then sync again.'
      : ' Skills that were read are saved; sync again to retry the rest.'
  const head = stats.failed > 0
    ? `${stats.failed} of ${stats.total} skill files could not be synced.`
    : 'The pack details could not be read.'
  return clip(`${head}${first}${hint}`)
}

/**
 * Whether a source can skip this sync: same commit as last time, last sync
 * clean and with today's checks, and not a full re-sync. The skip still records the check.
 */
export function canSkipUnchangedCommit(
  source: { last_synced_sha?: string | null; last_sync_error?: string | null; last_sync_stats?: Partial<SkillSyncStats> | null },
  commitSha: string | null,
  force: boolean,
): boolean {
  return !force && commitSha !== null && source.last_synced_sha === commitSha && !source.last_sync_error && source.last_sync_stats?.checks === SKILL_CHECKS
}
