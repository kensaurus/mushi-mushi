/**
 * FILE: packages/server/supabase/functions/_shared/skill-source-view.ts
 * PURPOSE: What one app's Sources tab may see of a skill source another app
 *          owns. An app reads its team's sources and the curated pack (skillScope); the repo that
 *          feeds it may be private.
 *
 *   - Same team (the two apps share an organization), or the caller can open
 *     the owner app: the full source — repo, branch, commit, owner app, the
 *     last error — and `can_sync` when the caller may sync it (the rule
 *     POST /v1/admin/skills/sources/:id/sync applies).
 *   - Anyone else: only aggregate facts (skill count, families, chains,
 *     version, last synced, the counts of the last sync, whether it had
 *     errors). No id, repo, branch, commit, owner app or error text: a commit
 *     id pasted into GitHub search can find the repo, and error text names it.
 *
 * No imports: vitest loads this file directly
 * (packages/server/src/__tests__/skill-shared-sources.test.ts).
 */

export interface SharedSourceRow {
  id: string
  project_id: string
  repo_slug: string
  ref: string
  enabled: boolean
  last_synced_at: string | null
  last_synced_count: number | null
  last_sync_error: string | null
  last_synced_sha?: string | null
  last_synced_version?: string | null
  last_sync_stats?: Record<string, unknown> | null
}

interface SharedSourceFacts {
  catalog_count: number
  families_count: number
  chains_count: number
}

interface SharedSourceViewer {
  /** organization_id of the app whose Sources tab is open. */
  currentOrgId: string | null
  /** Apps the caller can open (accessibleProjectIds, or the key's own app). */
  accessibleProjectIds: ReadonlySet<string>
  /** Those the caller may also change (writableApps): what the sync route asks. */
  writableProjectIds: ReadonlySet<string>
}

interface SharedSourceOwner {
  organization_id: string | null
  name: string | null
}

/** Only the counts from last_sync_stats, never free text. */
function statsCounts(stats: Record<string, unknown> | null | undefined): Record<string, number> | null {
  if (!stats || typeof stats !== 'object') return null
  const out: Record<string, number> = {}
  for (const k of ['total', 'synced', 'unchanged', 'skipped', 'failed', 'kept_out']) {
    const v = stats[k]
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return Object.keys(out).length > 0 ? out : null
}

/**
 * True when the caller may see the repo behind a shared source.
 * @internal Exported for tests.
 */
export function maySeeSharedRepo(
  viewer: SharedSourceViewer,
  ownerProjectId: string,
  owner: SharedSourceOwner | null,
): boolean {
  if (viewer.accessibleProjectIds.has(ownerProjectId)) return true
  return Boolean(viewer.currentOrgId && owner?.organization_id && viewer.currentOrgId === owner.organization_id)
}

/** The shape GET /v1/admin/skills/sources?include=shared returns for a shared source. */
export function shapeSharedSource(
  src: SharedSourceRow,
  facts: SharedSourceFacts,
  viewer: SharedSourceViewer,
  owner: SharedSourceOwner | null,
): Record<string, unknown> {
  const common = {
    shared: true,
    enabled: src.enabled,
    catalog_count: facts.catalog_count,
    families_count: facts.families_count,
    chains_count: facts.chains_count,
    last_synced_version: src.last_synced_version ?? null,
    last_synced_at: src.last_synced_at,
    last_sync_stats: statsCounts(src.last_sync_stats),
    has_sync_error: Boolean(src.last_sync_error),
  }
  if (!maySeeSharedRepo(viewer, src.project_id, owner)) {
    return { ...common, visibility: 'aggregate' }
  }
  const sha = src.last_synced_sha ?? null
  return {
    ...common,
    visibility: 'detailed',
    id: src.id,
    repo_slug: src.repo_slug,
    ref: src.ref,
    last_synced_sha: sha,
    last_synced_sha_short: sha ? sha.slice(0, 7) : null,
    last_synced_count: src.last_synced_count,
    last_sync_error: src.last_sync_error,
    owner_project_id: src.project_id,
    owner_project_name: owner?.name ?? null,
    can_sync: viewer.writableProjectIds.has(src.project_id),
  }
}
