/**
 * FILE: apps/admin/src/lib/skillSharedSource.ts
 * PURPOSE: The Sources tab's "Shared catalog" section: the skill sources
 *          another app owns whose skills this app can read (its team's, and the curated pack)
 *          (GET /v1/admin/skills/sources?include=shared, issue #1399).
 *
 * The server decides what the caller may see
 * (packages/server/supabase/functions/_shared/skill-source-view.ts): the repo,
 * commit and owner app for the same team; counts, version and last sync for
 * everyone else. These helpers only format what came back.
 */

/** Counts from skill_sources.last_sync_stats. */
export interface SkillSyncStats {
  total?: number
  synced?: number
  unchanged?: number
  skipped?: number
  failed?: number
  kept_out?: number
}

interface SharedSourceCommon {
  shared: true
  enabled: boolean
  catalog_count: number
  families_count: number
  chains_count: number
  last_synced_version: string | null
  last_synced_at: string | null
  last_sync_stats: SkillSyncStats | null
  has_sync_error: boolean
}

/** Another team's source: counts only, no repo. */
interface SharedSourceAggregate extends SharedSourceCommon {
  visibility: 'aggregate'
}

/** A source this team owns, open on another of its apps. */
interface SharedSourceDetailed extends SharedSourceCommon {
  visibility: 'detailed'
  id: string
  repo_slug: string
  ref: string
  last_synced_sha: string | null
  last_synced_sha_short: string | null
  last_synced_count: number | null
  last_sync_error: string | null
  owner_project_id: string
  owner_project_name: string | null
  can_sync: boolean
}

export type SharedSkillSource = SharedSourceAggregate | SharedSourceDetailed

/** True for a row of the list that another app owns. */
export function isSharedSource(row: { shared?: boolean }): row is SharedSkillSource {
  return row.shared === true
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

/** GitHub link to the commit the sync read, else to the branch, else null. */
export function sharedSourceGithubUrl(src: Pick<SharedSourceDetailed, 'repo_slug' | 'ref' | 'last_synced_sha'>): string | null {
  if (!REPO_RE.test(src.repo_slug)) return null
  const base = `https://github.com/${src.repo_slug}`
  if (src.last_synced_sha && /^[0-9a-f]{40}$/.test(src.last_synced_sha)) return `${base}/tree/${src.last_synced_sha}`
  return src.ref ? `${base}/tree/${encodeURIComponent(src.ref)}` : base
}

function figure(n: number, one: string, many: string): readonly [string, string] {
  return [n.toLocaleString('en-US'), n === 1 ? one : many]
}

/** What a source holds, each count with its word. A count nobody sent is left out, and so is "0 chains". */
export function sourceFigures({ skills, families, chains }: { skills: number; families?: number; chains?: number }): Array<readonly [count: string, word: string]> {
  const out = [figure(skills, 'skill', 'skills')]
  if (families != null) out.push(figure(families, 'family', 'families'))
  if (chains) out.push(figure(chains, 'chain', 'chains'))
  return out
}

/**
 * What the last sync did, in words: "Last sync: 3 updated, 171 unchanged".
 * Null when the source has never recorded counts.
 */
export function syncStatsLine(stats: SkillSyncStats | null | undefined): string | null {
  if (!stats) return null
  const parts: string[] = []
  if (stats.synced) parts.push(`${stats.synced.toLocaleString('en-US')} updated`)
  if (stats.unchanged) parts.push(`${stats.unchanged.toLocaleString('en-US')} unchanged`)
  if (stats.skipped) parts.push(`${stats.skipped.toLocaleString('en-US')} skipped`)
  if (stats.kept_out) parts.push(`${stats.kept_out.toLocaleString('en-US')} kept out`)
  if (stats.failed) parts.push(`${stats.failed.toLocaleString('en-US')} failed`)
  if (parts.length === 0) return stats.total === 0 ? 'Last sync: no skill files found' : null
  return `Last sync: ${parts.join(', ')}`
}

/** The section's lead line: this app reads it, and whether it adds its own. */
export function sharedCatalogLead(ownSourceCount: number): string {
  return ownSourceCount > 0
    ? 'Your agents can use these skills too. Another app added them.'
    : 'Your agents can use these skills. This app has no repos of its own yet.'
}
