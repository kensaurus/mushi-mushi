/**
 * FILE: apps/admin/src/components/skills/SkillSharedCatalog.tsx
 * PURPOSE: The Sources tab's "Shared catalog" section (issue #1399). The skill
 *          catalog holds the team's sources and the curated pack; until now an app with no repo of its
 *          own saw one line ("The catalog's 174 skills are shared") and nothing
 *          about where they came from, which version, or when they last synced.
 *
 * Each card shows one source another app owns: repo@branch linked to GitHub at
 * the synced commit, pack version, short commit, last synced (relative, the
 * exact time on hover and beside it), skills / families / chains, what the
 * last sync did, any error, and the owner app. Sync now / Full re-sync appear
 * only when the caller may sync it (the rule the sync route applies). Another
 * team's source shows counts, version and last sync only; the server leaves
 * the repo out (skillSharedSource.ts).
 */

import { SurfacePanel, Btn, RelativeTime } from '../ui'
import { consoleDate } from '../../lib/format'
import {
  sharedCatalogLead,
  sharedSourceCountsLine,
  sharedSourceGithubUrl,
  syncStatsLine,
  type SharedSkillSource,
} from '../../lib/skillSharedSource'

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
    <section className="flex flex-col gap-2 min-w-0" aria-labelledby="skill-shared-catalog-title" data-testid="skill-shared-catalog">
      <div className="flex flex-col gap-0.5">
        <h3 id="skill-shared-catalog-title" className="text-sm font-semibold text-fg">Shared catalog</h3>
        <p className="text-xs text-fg-muted">{sharedCatalogLead(ownSourceCount)}</p>
      </div>
      {sources.map((src, i) => (
        <SharedSourceCard
          key={src.visibility === 'detailed' ? src.id : `shared-${i}`}
          src={src}
          syncingId={syncingId}
          forceSyncingId={forceSyncingId}
          onSync={onSync}
        />
      ))}
    </section>
  )
}

function SharedSourceCard({
  src,
  syncingId,
  forceSyncingId,
  onSync,
}: {
  src: SharedSkillSource
  syncingId: string | null
  forceSyncingId: string | null
  onSync: (id: string, force: boolean) => void
}) {
  const detailed = src.visibility === 'detailed' ? src : null
  const url = detailed ? sharedSourceGithubUrl(detailed) : null
  const stats = syncStatsLine(src.last_sync_stats)
  const busy = detailed ? syncingId === detailed.id || forceSyncingId === detailed.id : false

  return (
    <SurfacePanel className="p-4 flex items-start gap-3" data-testid="skill-shared-source">
      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
        <p className="text-sm font-semibold text-fg break-all">
          {detailed ? (
            url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity"
                title={detailed.last_synced_sha ? `Open ${detailed.repo_slug} at the synced commit on GitHub` : `Open ${detailed.repo_slug} on GitHub`}
              >
                {detailed.repo_slug}@{detailed.ref}
              </a>
            ) : (
              `${detailed.repo_slug}@${detailed.ref}`
            )
          ) : (
            'Shared skill catalog'
          )}
        </p>
        <p className="text-xs text-fg-muted">
          {src.last_synced_version ? <>Version {src.last_synced_version}</> : 'No pack version'}
          {detailed?.last_synced_sha_short ? (
            <>
              {' · '}commit <code className="font-mono">{detailed.last_synced_sha_short}</code>
            </>
          ) : null}
          {src.enabled ? null : ' · sync turned off'}
        </p>
        <p className="text-xs text-fg-muted">{sharedSourceCountsLine(src)}</p>
        <p className="text-xs text-fg-muted">
          {src.last_synced_at ? (
            <>
              Last synced <RelativeTime value={src.last_synced_at} /> ({consoleDate(src.last_synced_at, { time: true })})
            </>
          ) : (
            'Not synced yet'
          )}
          {stats ? <> · {stats}</> : null}
        </p>
        {detailed?.owner_project_name ? (
          <p className="text-xs text-fg-muted">Added by {detailed.owner_project_name}</p>
        ) : null}
        {detailed?.last_sync_error ? (
          <p className="text-xs text-danger">{detailed.last_sync_error}</p>
        ) : !detailed && src.has_sync_error ? (
          <p className="text-xs text-danger">The last sync had errors. The team that added this source can see them.</p>
        ) : null}
      </div>
      {detailed?.can_sync ? (
        <div className="flex flex-col gap-1 flex-shrink-0">
          <Btn kind="bring" glyph="refresh" type="button" variant="ghost" size="sm" onClick={() => onSync(detailed.id, false)} disabled={busy}>
            {syncingId === detailed.id ? 'Syncing…' : 'Sync now'}
          </Btn>
          <Btn kind="bring" glyph="refresh"
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onSync(detailed.id, true)}
            disabled={busy}
            title="Re-fetch every SKILL.md even if unchanged"
          >
            {forceSyncingId === detailed.id ? 'Re-syncing…' : 'Full re-sync'}
          </Btn>
        </div>
      ) : null}
    </SurfacePanel>
  )
}
