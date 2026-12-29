/**
 * FILE: apps/admin/src/components/skills/SkillSharedCatalog.tsx
 * PURPOSE: The Sources tab's "Shared catalog" section (issue #1399). The skill
 *          catalog holds the team's sources and the curated pack; until now an app with no repo of its
 *          own saw one line ("The catalog's 174 skills are shared") and nothing
 *          about where they came from, which version, or when they last synced.
 *
 * Each source is a SkillSourceCard. Sync now / Full re-sync appear
 * only when the caller may sync it (the rule the sync route applies). Another
 * team's source shows counts, version and last sync only; the server leaves
 * the repo out (skillSharedSource.ts).
 */

import { Btn } from '../ui'
import { SkillSourceCard } from './SkillSourceCard'
import { sharedCatalogLead, type SharedSkillSource } from '../../lib/skillSharedSource'

export function SkillSharedCatalog({
  sources,
  ownSourceCount,
  syncingId,
  forceSyncingId,
  onSync,
}: {
  sources: SharedSkillSource[]
  ownSourceCount: number
  syncingId: string | null
  forceSyncingId: string | null
  onSync: (id: string, force: boolean) => void
}) {
  if (sources.length === 0) return null
  return (
    <section className="flex min-w-0 flex-col gap-[var(--page-gap,1.25rem)]" aria-label="Shared catalog" data-testid="skill-shared-catalog">
      <p className="text-sm text-fg-secondary">{sharedCatalogLead(ownSourceCount)}</p>
      {sources.map((src, i) => {
        const detailed = src.visibility === 'detailed' ? src : null
        const busy = detailed ? syncingId === detailed.id || forceSyncingId === detailed.id : false
        return (
          <SkillSourceCard
            key={detailed?.id ?? `shared-${i}`}
            data-testid="skill-shared-source"
            repo={detailed ? { slug: detailed.repo_slug, ref: detailed.ref, sha: detailed.last_synced_sha } : null}
            skills={src.catalog_count}
            families={src.families_count}
            chains={src.chains_count}
            enabled={src.enabled}
            version={src.last_synced_version}
            syncedAt={src.last_synced_at}
            syncStats={src.last_sync_stats}
            error={detailed?.last_sync_error ?? (src.has_sync_error ? 'The last sync had errors. The team that added this source can see them.' : null)}
            addedBy={detailed?.owner_project_name}
            actions={
              detailed?.can_sync ? (
                <>
                  <Btn kind="bring" glyph="refresh" type="button" variant="ghost" size="sm" onClick={() => onSync(detailed.id, false)} disabled={busy}>
                    {syncingId === detailed.id ? 'Syncing…' : 'Sync now'}
                  </Btn>
                  <Btn kind="bring" type="button" variant="invisible" size="sm" onClick={() => onSync(detailed.id, true)} disabled={busy} title="Read every skill file again, also the unchanged ones">
                    {forceSyncingId === detailed.id ? 'Re-syncing…' : 'Full re-sync'}
                  </Btn>
                </>
              ) : null
            }
          />
        )
      })}
    </section>
  )
}
