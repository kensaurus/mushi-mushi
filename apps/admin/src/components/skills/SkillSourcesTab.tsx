/**
 * Agent skills, Sources: the GitHub repos this app syncs skills from, and the shared catalog
 * sources other apps own (SkillSharedCatalog).
 */

import { useState, useEffect, useRef } from 'react'
import { useEntitlements } from '../../lib/useEntitlements'
import { usePageData } from '../../lib/usePageData'
import { apiFetch } from '../../lib/supabase'
import { Btn, Card, Input } from '../ui'
import { PageColumns } from '../ui/page-layout'
import { SkillSharedCatalog } from './SkillSharedCatalog'
import { SkillSourceCard } from './SkillSourceCard'
import { isSharedSource, type SharedSkillSource } from '../../lib/skillSharedSource'
import type { SkillsStats } from './SkillsStatsTypes'
import { ConfirmDialog } from '../ConfirmDialog'
import { PageLoadError } from '../PageLoadError'
import { skillSourcesEmptyLine } from '../../lib/skillPipelines'
import { LIVE_RUN_POLL_MS, tabVisible } from '../../lib/useFocusRefresh'
import type { AgentSkill, SkillSource } from './skillPipelineTypes'
import { Link } from 'react-router-dom'
import { Plant } from '../ground/placeMarks'
import { SkillsGround, changedAtSync } from '../ground/places/SkillsGround'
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

  // The catalog's own first read (same address, so it is read once for both tabs).
  const catalog = usePageData<{ data: AgentSkill[]; total?: number }>('/v1/admin/skills?limit=200')

  // Shared rows never reach the own list, so Remove never shows on them.
  const sources = (sourcesRaw ?? []).filter((s): s is SkillSource => !isSharedSource(s))
  const sharedSources = (sourcesRaw ?? []).filter(isSharedSource)

  const syncedAt = (sourcesRaw ?? []).map((s) => s.last_synced_at).filter((t): t is string => t != null).sort().at(-1) ?? null

  const pictured = (catalog.data?.data.length ?? 0) > 0
  const changed = changedAtSync(catalog.data?.data ?? [], sourcesRaw ?? [])

  // A sync that ended or a repo that left changes the skills too: the picture reads them again.
  const reloadCatalog = catalog.reload
  const readFor = useRef<string | null>(null)
  const sourcesNow = sourcesRaw ? `${sourcesRaw.length} ${syncedAt ?? ''}` : null
  useEffect(() => {
    if (sourcesNow === null) return
    if (readFor.current !== null && readFor.current !== sourcesNow) reloadCatalog()
    readFor.current = sourcesNow
  }, [sourcesNow, reloadCatalog])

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

  const addForm = (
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
        Format: owner/repo, with files at <code className="font-mono">skills/name/SKILL.md</code>
      </p>
    </div>
  )

  const addPanel = (
    <Card className="flex min-w-0 flex-col gap-3">
      <h2 className="section-title">Add your own skills</h2>
      <p className="text-sm text-fg">A skill tells your coding agent how to do one kind of job.</p>
      {canEditProject ? addForm : <p className="text-sm text-fg-secondary">Viewers can’t add a repo. Ask an owner or admin.</p>}
    </Card>
  )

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

      {pictured ? <SkillsGround skills={catalog.data!.data} total={catalog.data!.total ?? 0} changed={changed} /> : null}
      <PageColumns aside={addPanel} asideLabel="Add your own skills" asideFirst={sources.length === 0 && sharedSources.length === 0}>
        {sources.length === 0 && sharedSources.length === 0 && statsKnown ? (
          <p className="text-sm text-fg-secondary" data-testid="skill-sources-empty">
            {skillSourcesEmptyLine(stats.catalogTotal)}
          </p>
        ) : null}
        {sources.map((src) => {
          const busy = syncingId === src.id || forceSyncingId === src.id
          return (
            <SkillSourceCard
              key={src.id}
              repo={{ slug: src.repo_slug, ref: src.ref, sha: src.last_synced_sha ?? null }}
              skills={src.catalog_count ?? src.last_synced_count ?? 0}
              enabled={src.enabled}
              version={src.last_synced_version ?? null}
              syncedAt={src.last_synced_at}
              syncStats={src.last_sync_stats}
              error={src.last_sync_error}
              counted={pictured && sources.length === 1 && sharedSources.length === 0}
              actions={
                canEditProject ? (
                  <>
                    <Btn kind="bring" glyph="refresh" type="button" variant="ghost" size="sm" onClick={() => syncSource(src.id, false)} disabled={busy}>
                      {syncingId === src.id ? 'Syncing…' : 'Sync now'}
                    </Btn>
                    <Btn kind="bring" type="button" variant="invisible" size="sm" onClick={() => syncSource(src.id, true)} disabled={busy} title="Read every skill file again, also the unchanged ones">
                      {forceSyncingId === src.id ? 'Re-syncing…' : 'Full re-sync'}
                    </Btn>
                    <Btn kind="destructive" type="button" variant="invisible" size="sm" onClick={() => setRemoveTarget(src)} disabled={removing || busy} title="Stop syncing this repo and take its skills out of the catalog">
                      Remove
                    </Btn>
                  </>
                ) : null
              }
            />
          )
        })}
        {changed.length > 0 && changed.length <= 24 ? (
          <Card data-testid="skills-changed">
            <h2 className="section-title">Changed at the last sync</h2>
            <ul className="mt-3 flex flex-wrap gap-2">
              {changed.map((s) => (
                <li key={s.id}>
                  <Link to={`/skills?tab=catalog&skill=${encodeURIComponent(s.slug)}`} className="skill-tag">
                    <svg viewBox="-9 -31 18 33" width={16} height={28} aria-hidden="true"><Plant x={0} y={0} fresh i={0} /></svg>
                    {s.title}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        <SkillSharedCatalog
          sources={sharedSources}
          ownSourceCount={sources.length}
          syncingId={syncingId}
          forceSyncingId={forceSyncingId}
          onSync={(id, force) => void syncSource(id, force)}
        />
      </PageColumns>
    </div>
  )
}
