/**
 * Agent skills, Sources: the GitHub repos this app syncs skills from, and the shared catalog
 * sources other apps own (SkillSharedCatalog).
 */

import { useState, useEffect, useRef } from 'react'
import { useEntitlements } from '../../lib/useEntitlements'
import { usePageData } from '../../lib/usePageData'
import { apiFetch } from '../../lib/supabase'
import { SurfacePanel, Btn, Input } from '../ui'
import { StatusGlyph } from '../signal/StatusGlyph'
import { SkillSharedCatalog } from './SkillSharedCatalog'
import { isSharedSource, syncStatsLine, type SharedSkillSource } from '../../lib/skillSharedSource'
import type { SkillsStats } from './SkillsStatsTypes'
import { ConfirmDialog } from '../ConfirmDialog'
import { PageLoadError } from '../PageLoadError'
import { skillSourcesEmptyLine } from '../../lib/skillPipelines'
import { consoleDate } from '../../lib/format'
import { LIVE_RUN_POLL_MS, tabVisible } from '../../lib/useFocusRefresh'
import type { SkillSource } from './skillPipelineTypes'
import { SkeletonRows } from './SkillPipelineBits'

export function SkillSourcesTab({
  projectId,
  addToast,
  stats,
  statsKnown,
}: {
  projectId: string | null
  addToast: (t: { type: string; message: string }) => void
  stats: SkillsStats
  /** False while stats are still the empty placeholder (catalogTotal 0). */
  statsKnown: boolean
}) {
  const { canEditProject } = useEntitlements()
  const [repoSlug, setRepoSlug] = useState('')
  const [ref, setRef] = useState('main')
  const [adding, setAdding] = useState(false)
  const [syncingId, setSyncingId] = useState<string | null>(null)
  const [forceSyncingId, setForceSyncingId] = useState<string | null>(null)
  const [removeTarget, setRemoveTarget] = useState<SkillSource | null>(null)
  const [removing, setRemoving] = useState(false)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const { data: sourcesRaw, loading, error, reload } = usePageData<Array<SkillSource | SharedSkillSource>>(
    projectId ? `/v1/admin/skills/sources?project_id=${projectId}&include=shared` : null,
  )

  // Shared rows never reach the own list, so Remove never shows on them.
  const sources = (sourcesRaw ?? []).filter((s): s is SkillSource => !isSharedSource(s))
  const sharedSources = (sourcesRaw ?? []).filter(isSharedSource)

  const addSource = async () => {
    if (!projectId || !repoSlug) return
    setAdding(true)
    try {
      const res = await apiFetch('/v1/admin/skills/sources', {
        method: 'POST',
        body: JSON.stringify({ project_id: projectId, repo_slug: repoSlug, ref }),
      })
      if (!res.ok) {
        addToast({ type: 'error', message: res.error?.message ?? "Couldn't add that repo — check the slug and try again" })
        return
      }
      setRepoSlug('')
      setRef('main')
      addToast({ type: 'success', message: 'Source added — tap Sync now to pull skills' })
      reload()
    } catch (err) {
      addToast({ type: 'error', message: String(err) })
    } finally {
      setAdding(false)
    }
  }

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current)
  }, [])

  const startSyncPoll = () => {
    if (pollRef.current) clearInterval(pollRef.current)
    let ticks = 0
    // The same minute of watching a sync the person started, every 10 s while visible (MB-089).
    pollRef.current = setInterval(() => {
      ticks += 1
      if (tabVisible()) reload()
      if (ticks >= 6) {
        if (pollRef.current) clearInterval(pollRef.current)
        pollRef.current = null
      }
    }, LIVE_RUN_POLL_MS)
  }

  const syncSource = async (id: string, force = false) => {
    if (force) setForceSyncingId(id)
    else setSyncingId(id)
    try {
      const res = await apiFetch(`/v1/admin/skills/sources/${id}/sync`, {
        method: 'POST',
        body: JSON.stringify({ force }),
      })
      if (!res.ok) {
        addToast({ type: 'error', message: res.error?.message ?? "Sync didn't start — try again in a moment" })
        return
      }
      const synced = (res.data as { synced?: number } | undefined)?.synced
      addToast({
        type: 'success',
        message: force
          ? `Full re-sync started${typeof synced === 'number' ? ` — ${synced} skills updated` : ''}`
          : 'Sync started — catalog count updates within a minute',
      })
      startSyncPoll()
      reload()
    } catch (err) {
      addToast({ type: 'error', message: String(err) })
    } finally {
      setSyncingId(null)
      setForceSyncingId(null)
    }
  }

  const removeSource = async (src: SkillSource) => {
    setRemoving(true)
    try {
      const res = await apiFetch(`/v1/admin/skills/sources/${src.id}`, { method: 'DELETE' })
      if (!res.ok) {
        addToast({ type: 'error', message: res.error?.message ?? "Couldn't remove that source — try again" })
        return
      }
      addToast({ type: 'success', message: `Removed ${src.repo_slug}. Its skills left the catalog.` })
      reload()
    } finally {
      setRemoving(false)
      setRemoveTarget(null)
    }
  }

  if (loading) return <SkeletonRows count={3} />
  if (error) return <PageLoadError error={error} resource="skill sources" onRetry={reload} />

  const addForm = canEditProject ? (
    <SurfacePanel className="pt-4 flex flex-col gap-3">
      <h2 className="text-sm font-semibold text-fg">Add skill source</h2>
      <p className="text-sm text-fg-secondary">Any GitHub repo containing <code className="font-mono">skills/*/SKILL.md</code> (skills.sh-compatible).</p>
      {/* Wraps at 390: the button spilled out of the card and the page scrolled sideways. */}
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap gap-2">
          {/* Bordered fields with a placeholder short enough for 390 px
              ("kensaurus/ski" was cut, round-3 review 2026-11-19).
              The placeholder is not the name, and it disappears once a
              value is entered, so the format stays in the hint below. */}
          <div className="min-w-0 flex-1 basis-48">
            <Input
              type="text"
              label="GitHub repository"
              placeholder="owner/repo"
              aria-describedby="skill-source-repo-format"
              value={repoSlug}
              onChange={(e) => setRepoSlug(e.target.value)}
            />
          </div>
          <div className="w-24 shrink-0">
            <Input
              type="text"
              label="Branch"
              placeholder="main"
              title="Git branch or tag (default: main)"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
            />
          </div>
          <Btn kind="save" glyph="plus" type="button" variant={sources.length === 0 ? 'primary' : 'ghost'} size="md" className="shrink-0 self-end whitespace-nowrap" onClick={addSource} disabled={adding || !repoSlug}>
            {adding ? 'Adding…' : 'Add source'}
          </Btn>
        </div>
        <p id="skill-source-repo-format" className="text-xs text-fg-muted">
          Format: owner/repo
        </p>
      </div>
    </SurfacePanel>
  ) : null

  return (
    <div className="flex min-w-0 flex-col gap-4" data-first-section="">
      {removeTarget ? (
        <ConfirmDialog confirmKind="destructive"
          title={`Remove ${removeTarget.repo_slug}?`}
          body={`Mushi Mushi stops syncing this repo and takes its ${removeTarget.catalog_count ?? 0} skills out of the catalog. Pipeline runs that already used them keep their history. You can add the repo again later.`}
          confirmLabel="Remove source"
          tone="danger"
          loading={removing}
          onConfirm={() => removeSource(removeTarget)}
          onCancel={() => {
            if (!removing) setRemoveTarget(null)
          }}
        />
      ) : null}

      {sources.length === 0 ? addForm : null}

      {sources.length === 0 && sharedSources.length === 0 && statsKnown ? (
        <p className="text-sm text-fg-secondary" data-testid="skill-sources-empty">
          {skillSourcesEmptyLine(stats.catalogTotal)}
        </p>
      ) : sources.length === 0 ? null : (
        sources.map((src) => (
          <SurfacePanel key={src.id} className="py-4 flex flex-wrap items-start gap-x-3 gap-y-2">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-semibold text-fg">{src.repo_slug}</p>
              <p className="text-sm text-fg-secondary">
                ref: {src.ref} · {src.enabled ? 'enabled' : 'disabled'}
                {src.last_synced_version ? <> · version {src.last_synced_version}</> : null}
                {src.last_synced_sha ? (
                  <>
                    {' · '}commit <code className="font-mono">{src.last_synced_sha.slice(0, 7)}</code>
                  </>
                ) : null}
              </p>
              <p className="text-sm text-fg-secondary">
                Catalog: {src.catalog_count ?? src.last_synced_count ?? 0} active skills
                {src.last_synced_at && (
                  <> · Last synced {consoleDate(src.last_synced_at, { time: true })}</>
                )}
              </p>
              {syncStatsLine(src.last_sync_stats) ? (
                <p className="text-sm text-fg-secondary">{syncStatsLine(src.last_sync_stats)}</p>
              ) : null}
              {src.last_sync_error && (
                <p className="flex items-start gap-1.5 text-sm text-danger-foreground"><StatusGlyph tone="danger" className="mt-1" />{src.last_sync_error}</p>
              )}
            </div>
            {/* One row of borderless actions (owner 2026-12-06), not a stack of boxes. */}
            {canEditProject ? <div className="flex shrink-0 flex-wrap items-center gap-1" data-testid="skill-source-actions">
              <Btn kind="bring" glyph="refresh"
                type="button"
                variant="invisible"
                size="sm"
                onClick={() => syncSource(src.id, false)}
                disabled={syncingId === src.id || forceSyncingId === src.id}
              >
                {syncingId === src.id ? 'Syncing…' : 'Sync now'}
              </Btn>
              <Btn kind="bring" glyph="refresh"
                type="button"
                variant="invisible"
                size="sm"
                onClick={() => syncSource(src.id, true)}
                disabled={syncingId === src.id || forceSyncingId === src.id}
                title="Re-fetch every SKILL.md even if unchanged"
              >
                {forceSyncingId === src.id ? 'Re-syncing…' : 'Full re-sync'}
              </Btn>
              <Btn kind="destructive"
                type="button"
                variant="invisible"
                size="sm"
                onClick={() => setRemoveTarget(src)}
                disabled={removing || syncingId === src.id || forceSyncingId === src.id}
                title="Stop syncing this repo and take its skills out of the catalog"
              >
                Remove
              </Btn>
            </div> : null}
          </SurfacePanel>
        ))
      )}

      {sources.length === 0 ? null : addForm}

      <SkillSharedCatalog
        sources={sharedSources}
        ownSourceCount={sources.length}
        syncingId={syncingId}
        forceSyncingId={forceSyncingId}
        onSync={(id, force) => void syncSource(id, force)}
      />
    </div>
  )
}
