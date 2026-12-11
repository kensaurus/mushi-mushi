/**
 * FILE: apps/admin/src/pages/StoragePage.tsx
 * PURPOSE: BYO Storage configuration. The previous version only rendered cards
 *          for projects that already had a `project_storage_settings` row,
 *          which left brand-new accounts staring at a dead empty state. We now
 *          fetch the user's owned projects and render a configurable card per
 *          project, pre-filled with the cluster defaults. Saving any field
 *          PUTs to /v1/admin/storage/:projectId which upserts the row so the
 *          first save creates the override automatically.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useMemo, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { usePageCopy } from '../lib/copy'
import { usePublishPageContext } from '../lib/pageContext'
import { useRealtimeReload } from '../lib/realtime'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { StorageSnapshotStrip } from '../components/storage/StorageSnapshotStrip'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { storageVerdict } from '../components/storage/storageVerdict'
import { StorageReadout } from '../components/storage/StorageReadout'
import { EMPTY_STORAGE_STATS, type StorageStats, type StorageTabId } from '../components/storage/types'
import { Card, Btn, Badge, ErrorAlert, Input, InfoHint, SecretInput, SelectField, SegmentedControl } from '../components/ui'
import { StatusPill, type RunStatus } from '../components/signal/StatusMark'
import { relativeTime } from '../lib/setupGuideSteps'
import { currentHealth, isStaleCheck, plainStorageError, sortStorageCards, sortUsageRows, storageFieldsFor, storageHealthCounts, storageProblems } from '../lib/storageView'
import { SettingDefaultActions } from '../components/settings/SettingDefaultActions'
import { describeApiFailure } from '../lib/humanizeApiError'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { CHIP_TONE, chipToneKeyOf } from '../lib/chipTone'
import { PageLoadError } from '../components/PageLoadError'
import { consoleDate } from '../lib/format'

type Provider = 'supabase' | 's3' | 'r2' | 'gcs' | 'minio'

interface HealthDebugStep {
  step: string
  ok: boolean
  ms: number
  detail?: string
}

interface StorageSetting {
  project_id: string
  provider: Provider
  bucket: string
  region: string | null
  endpoint: string | null
  path_prefix: string
  signed_url_ttl_secs: number
  use_signed_urls: boolean
  access_key_vault_ref: string | null
  secret_key_vault_ref: string | null
  service_account_vault_ref: string | null
  kms_key_id: string | null
  encryption_required: boolean
  health_status: 'unknown' | 'healthy' | 'degraded' | 'failing'
  last_health_check_at: string | null
  last_health_error: string | null
  last_health_debug: HealthDebugStep[] | null
}

interface OwnedProject {
  id: string
  name: string
}

interface StorageUsageRow {
  project_id: string
  object_count: number
  last_write_at: string | null
}

/** Bucket state as a drawn mark: unknown is hollow "Not checked", never a ✓. */
const HEALTH_STATUS: Record<StorageSetting['health_status'], { status: RunStatus; label: string }> = {
  // A bucket is a connection: ConnectionStatus' words (docs/DESIGN-SYSTEM.md).
  unknown: { status: 'idle', label: 'Not checked yet' },
  healthy: { status: 'passed', label: 'Working' },
  degraded: { status: 'waiting', label: 'Needs attention' },
  failing: { status: 'failed', label: 'Needs attention' },
}

const PROVIDER_LABEL: Record<Provider, string> = {
  supabase: 'Supabase Storage',
  s3: 'AWS S3',
  r2: 'Cloudflare R2',
  gcs: 'Google Cloud Storage',
  minio: 'MinIO',
}

// New cards (no DB row yet) need a sensible baseline so the user can hit Save
// without filling every field. These match the cluster defaults.
function defaultsFor(projectId: string): StorageSetting {
  return {
    project_id: projectId,
    provider: 'supabase',
    bucket: 'mushi-public',
    region: null,
    endpoint: null,
    path_prefix: 'mushi-mushi/',
    signed_url_ttl_secs: 3600,
    use_signed_urls: true,
    access_key_vault_ref: null,
    secret_key_vault_ref: null,
    service_account_vault_ref: null,
    kms_key_id: null,
    encryption_required: false,
    health_status: 'unknown',
    last_health_check_at: null,
    last_health_error: null,
    last_health_debug: null,
  }
}

/**
 * Raw keys typed on the form. They are sent once on Save; the server stores
 * them in Vault and keeps only the name (the `*_vault_ref` columns).
 */
interface StorageSecretDraft {
  access_key?: string
  secret_key?: string
  service_account_json?: string
}

type StorageDraft = Partial<StorageSetting> & StorageSecretDraft

interface ValidationHint {
  field: string
  message: string
  blocking: boolean
}

function validateProvider(m: StorageSetting & StorageSecretDraft): ValidationHint[] {
  const hints: ValidationHint[] = []
  const p = m.provider
  // A key counts once it is saved (a ref exists) or typed on this form.
  const has = (ref: string | null, typed: string | undefined) => Boolean(ref) || Boolean(typed?.trim())

  if (p === 'minio' && !m.endpoint) {
    hints.push({ field: 'endpoint', message: 'MinIO requires an explicit endpoint URL.', blocking: true })
  }
  if (p === 'gcs' && !has(m.service_account_vault_ref, m.service_account_json)) {
    hints.push({ field: 'service_account_json', message: 'GCS needs the service-account key (JSON).', blocking: true })
  }
  if (['s3', 'r2', 'minio'].includes(p)) {
    if (!has(m.access_key_vault_ref, m.access_key)) {
      hints.push({ field: 'access_key', message: `${p.toUpperCase()} needs an access key ID.`, blocking: true })
    }
    if (!has(m.secret_key_vault_ref, m.secret_key)) {
      hints.push({ field: 'secret_key', message: `${p.toUpperCase()} needs a secret access key.`, blocking: true })
    }
  }
  if (p === 's3' && !m.region) {
    hints.push({ field: 'region', message: 'AWS S3 requires a region (e.g. us-east-1).', blocking: true })
  }
  if (p === 'r2' && m.region && m.region.toLowerCase() !== 'auto') {
    hints.push({ field: 'region', message: 'Cloudflare R2 ignores the region field — set it to "auto" or leave blank.', blocking: false })
  }
  return hints
}

const STORAGE_CHIP_TONE = {
  neutral: CHIP_TONE.neutral,
  ok: CHIP_TONE.ok,
  info: CHIP_TONE.neutral,
  warn: CHIP_TONE.warn,
  danger: CHIP_TONE.danger,
} as const

const STORAGE_TABS: Array<{ id: StorageTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Bucket health summary, snapshot KPIs, and active-project posture.',
  },
  {
    id: 'configure',
    label: 'Configure',
    description: 'Per-project provider, bucket, access keys (stored in Vault), and health-probe debug log.',
  },
  {
    id: 'usage',
    label: 'Usage',
    description: 'Screenshot object counts and last-write timestamps per owned project.',
  },
]

function isStorageTab(value: string | null): value is StorageTabId {
  return STORAGE_TABS.some((t) => t.id === value)
}

export function StoragePage() {
  const copy = usePageCopy('/storage')
  const activeProjectId = useActiveProjectId()
  const [searchParams, setSearchParams] = useSearchParams()

  const tabParam = searchParams.get('tab')
  // Usage is part of Overview now (it repeated the same table); old ?tab=usage links land there.
  const activeTab: StorageTabId = isStorageTab(tabParam) && tabParam !== 'usage' ? tabParam : 'overview'
  const activeTabMeta = STORAGE_TABS.find((t) => t.id === activeTab) ?? STORAGE_TABS[0]

  const statsPath = activeProjectId ? '/v1/admin/storage/stats' : null
  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<StorageStats>(statsPath)
  const stats = statsData ?? EMPTY_STORAGE_STATS

  const settingsQuery = usePageData<{ settings: StorageSetting[] }>(
    activeProjectId ? '/v1/admin/storage' : null,
  )
  const projectsQuery = usePageData<{ projects: OwnedProject[] }>(
    activeProjectId ? '/v1/admin/projects' : null,
  )
  const usageQuery = usePageData<{ usage: StorageUsageRow[] }>(
    activeProjectId ? '/v1/admin/storage/usage' : null,
  )
  const settings = settingsQuery.data?.settings ?? []
  const projects = projectsQuery.data?.projects ?? []
  const usageRows = usageQuery.data?.usage ?? []
  const loading = settingsQuery.loading || projectsQuery.loading
  const error = settingsQuery.error ?? projectsQuery.error
  const reloadAll = useCallback(() => {
    reloadStats()
    settingsQuery.reload()
    projectsQuery.reload()
    usageQuery.reload()
  }, [reloadStats, settingsQuery, projectsQuery, usageQuery])

  useRealtimeReload(['project_storage_settings'], reloadAll, { projectId: activeProjectId })

  const setActiveTab = useCallback(
    (id: StorageTabId) => {
      const next = new URLSearchParams(searchParams)
      if (id === 'overview') next.delete('tab')
      else next.set('tab', id)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  const usageByProject = useMemo(
    () => new Map(usageRows.map((u) => [u.project_id, u])),
    [usageRows],
  )

  // Drafts only carry fields the user has touched. We merge them on top of the
  // existing setting (or the defaults for un-configured projects) at render.
  const [drafts, setDrafts] = useState<Record<string, StorageDraft>>({})
  const [savingId, setSavingId] = useState<string | null>(null)
  const [checkingId, setCheckingId] = useState<string | null>(null)
  // Live debug steps from the most recent health probe (not yet persisted to DB)
  const [liveDebug, setLiveDebug] = useState<Record<string, HealthDebugStep[]>>({})
  // Which cards have their debug panel open
  const [debugOpen, setDebugOpen] = useState<Record<string, boolean>>({})
  // One app's form open at a time (`?app=` keeps it across reloads and links).
  const openAppId = searchParams.get('app')
  const setOpenApp = useCallback(
    (id: string | null, tab?: StorageTabId) => {
      const next = new URLSearchParams(searchParams)
      if (id) next.set('app', id)
      else next.delete('app')
      if (tab) {
        if (tab === 'overview') next.delete('tab')
        else next.set('tab', tab)
      }
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )
  const toast = useToast()

  // Show one card per owned project. Projects with an existing row use their
  // saved values; the rest get a synthesised "default" row that the user can
  // edit and save (the PUT endpoint upserts so the first save creates the row).
  const cards: Array<{ setting: StorageSetting; existing: boolean }> = useMemo(() => {
    const byId = new Map(settings.map((s) => [s.project_id, s]))
    return projects.map((p) => {
      const existing = byId.get(p.id)
      return existing
        ? { setting: existing, existing: true }
        : { setting: defaultsFor(p.id), existing: false }
    })
  }, [settings, projects])

  const nameOf = useCallback((id: string) => projects.find((p) => p.id === id)?.name ?? id, [projects])
  const sortedCards = useMemo(() => sortStorageCards(cards, (c) => nameOf(c.setting.project_id)), [cards, nameOf])
  // One source for "failing": the saved rows themselves, drawn as rows at the top.
  const problems = useMemo(() => storageProblems(settings, nameOf), [settings, nameOf])
  const teamCounts = useMemo(() => storageHealthCounts(settings), [settings])

  const draftFor = (projectId: string): StorageDraft => drafts[projectId] ?? {}
  const merged = (s: StorageSetting): StorageSetting & StorageSecretDraft => ({ ...s, ...draftFor(s.project_id) })

  const updateDraft = (projectId: string, patch: StorageDraft) => {
    setDrafts((prev) => ({ ...prev, [projectId]: { ...(prev[projectId] ?? {}), ...patch } }))
  }

  const save = async (projectId: string, isFirstSave: boolean) => {
    const patch = drafts[projectId] ?? {}
    const payload = isFirstSave
      ? { ...defaultsFor(projectId), ...patch }
      : patch
    if (!payload || Object.keys(payload).length === 0) return
    setSavingId(projectId)
    const res = await apiFetch(`/v1/admin/storage/${projectId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
    setSavingId(null)
    if (!res.ok) {
      const t = describeApiFailure(res.error, 'Could not save storage settings')
      toast.error(t.title, t.description)
      return
    }
    toast.success(isFirstSave ? 'Storage configured' : 'Storage settings saved')
    setDrafts((prev) => ({ ...prev, [projectId]: {} }))
    reloadAll()
  }

  const checkHealth = async (projectId: string) => {
    setCheckingId(projectId)
    const res = await apiFetch<{ healthy: boolean; error: string | null; debug: HealthDebugStep[] }>(
      `/v1/admin/storage/${projectId}/health`,
      { method: 'POST' },
    )
    setCheckingId(null)

    if (res.data?.debug) {
      setLiveDebug((prev) => ({ ...prev, [projectId]: res.data!.debug }))
      // Auto-open the debug panel so the user sees the output immediately
      setDebugOpen((prev) => ({ ...prev, [projectId]: true }))
    }

    if (res.data?.healthy) {
      toast.success('Health check passed', 'Bucket is reachable and accepts writes.')
    } else {
      const errMsg = res.data?.error ?? describeApiFailure(res.error, 'Health check failed').description
      toast.error('Health check failed', errMsg)
    }
    reloadAll()
  }

  // Failing buckets by currentHealth (an old failed check is not counted; walk r9 #36).
  const criticalCount = (settings.length ? teamCounts.failing : stats.failingCount) + (stats.neverProbedCount > 0 && stats.activeProjectConfigured ? 1 : 0)

  usePublishPageContext({
    route: '/storage',
    title: `${activeTabMeta.label} · Storage`,
    summary: activeTabMeta.description,
    filters: { tab: activeTab, project_id: activeProjectId ?? undefined },
    criticalCount,
  })

  const tabOptions = useMemo(
    () => [
      { id: 'overview' as const, label: 'Overview' },
      {
        id: 'configure' as const,
        label: 'Configure',
        count: problems.length > 0 ? problems.length : undefined,
      },
    ],
    [problems.length],
  )

  const usageList = sortUsageRows(
    projects.map((p) => {
      const u = usageByProject.get(p.id)
      return { id: p.id, name: p.name, objects: u?.object_count ?? 0, lastWrite: u?.last_write_at ?? null }
    }),
  )

  const usageTable = (
    <Card className="p-3">
      <div className="text-xs font-semibold mb-2 flex items-center gap-1" data-dav-anchor="storage:verify">
        Screenshots per app
        <InfoHint content="Uploaded screenshots and the most recent write, per app. Use it to spot an app burning through storage, or to confirm a quiet app before changing its provider." />
      </div>
      {usageRows.length === 0 ? (
        <p className="text-xs text-fg-muted">No screenshot uploads recorded yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-fg-secondary text-3xs font-semibold">
              <tr className="border-b border-edge-subtle">
                <th className="py-1.5 text-left">App</th>
                <th className="text-right">Screenshots</th>
                <th className="text-left pl-3">Last saved</th>
              </tr>
            </thead>
            <tbody>
              {usageList.map((r) => {
                const isActive = r.id === activeProjectId
                return (
                  <tr
                    key={r.id}
                    className={`border-b border-edge-subtle/40 ${r.objects === 0 ? 'text-fg-faint' : ''} ${isActive ? 'bg-surface-overlay' : ''}`}
                  >
                    <td className="py-1.5">
                      {r.name}
                      {isActive ? <span className="ml-1.5 text-3xs font-semibold text-fg-secondary">This app</span> : null}
                    </td>
                    <td className="text-right tabular-nums">{r.objects.toLocaleString()}</td>
                    <td className="pl-3 whitespace-nowrap">
                      {r.lastWrite ? (
                        <time dateTime={r.lastWrite} title={consoleDate(r.lastWrite, { time: true })} className="text-fg-muted">
                          {relativeTime(r.lastWrite) ?? consoleDate(r.lastWrite)}
                        </time>
                      ) : (
                        <span>—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td className="pt-1.5">All apps</td>
                <td className="pt-1.5 text-right tabular-nums">
                  {usageList.reduce((n, r) => n + r.objects, 0).toLocaleString()}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Card>
  )

  /** Failing buckets lead the page, worst first, each with a Fix button. */
  const problemRows =
    problems.length > 0 ? (
      <ul className="space-y-1.5" aria-label="Storage problems" data-testid="storage-problems">
        {problems.map((pr) => {
          // A failure from a check over a week old reads "Not checked yet", with its age first
          // (lib/storageView currentHealth, walk r9 #36).
          const shown = HEALTH_STATUS[pr.stale ? 'unknown' : pr.status]
          return (
          <li
            key={pr.projectId}
            data-stale={pr.stale ? 'yes' : 'no'}
            className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-2 text-xs ${
              pr.stale ? 'border-edge-subtle' : pr.status === 'failing' ? 'border-st-failed/55 bg-st-failed-soft' : 'border-st-waiting/50 bg-st-waiting-soft'
            }`}
          >
            <StatusPill status={shown.status} label={shown.label} />
            <span className="min-w-0 flex-1 basis-48 text-fg">
              <span className="font-semibold">{pr.name}</span> bucket
              {pr.stale && pr.checkedAt ? (
                <span className="text-fg-secondary">
                  {' '}— its last check, {relativeTime(pr.checkedAt) ?? consoleDate(pr.checkedAt)}, had a problem. Check it again.
                  {pr.error ? <span className="block text-2xs text-fg-muted">That check said: {pr.error}</span> : null}
                </span>
              ) : (
                <>
                  {pr.error ? <span className="text-fg-secondary"> — {pr.error}</span> : null}
                  {pr.checkedAt ? (
                    // Wraps: a nowrap run here pushed under the Fix button at 390 (2026-11-19).
                    <span className="ml-1 text-2xs text-fg-muted">· checked {relativeTime(pr.checkedAt) ?? consoleDate(pr.checkedAt)}</span>
                  ) : null}
                </>
              )}
            </span>
            <Btn kind="open" size="sm" variant="primary" className="shrink-0" onClick={() => setOpenApp(pr.projectId, 'configure')}>
              Fix
            </Btn>
          </li>
          )
        })}
      </ul>
    ) : null

  const renderProjectCard = ({ setting: s, existing }: { setting: StorageSetting; existing: boolean }) => {
        const m = merged(s)
        const dirty = Object.keys(draftFor(s.project_id)).length > 0
        const projectName = projects.find((p) => p.id === s.project_id)?.name ?? s.project_id
        const hints = validateProvider(m)
        const blockingHints = hints.filter((h) => h.blocking)
        const warnHints = hints.filter((h) => !h.blocking)
        const saveBlocked = existing ? (!dirty || blockingHints.length > 0) : blockingHints.length > 0
        const debugSteps = liveDebug[s.project_id] ?? s.last_health_debug ?? null
        const isDebugOpen = debugOpen[s.project_id] ?? false
        const fields = storageFieldsFor(m)

        return (
          <div key={s.project_id} className="px-3 pb-3 pt-2" aria-label={`Storage settings for ${projectName}`}>
            <div className="mb-2 text-3xs text-fg-muted">
              App ID <code className="font-mono wrap-anywhere">{s.project_id}</code>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <SelectField
                label="Provider"
                helpId="storage.provider"
                value={m.provider}
                onChange={(e) => updateDraft(s.project_id, { provider: e.target.value as Provider })}
              >
                <option value="supabase">Supabase Storage (default)</option>
                <option value="s3">AWS S3</option>
                <option value="r2">Cloudflare R2</option>
                <option value="gcs">Google Cloud Storage</option>
                <option value="minio">MinIO (self-hosted)</option>
              </SelectField>
              <Input
                label="Bucket"
                helpId="storage.bucket"
                value={m.bucket}
                onChange={(e) => updateDraft(s.project_id, { bucket: e.target.value })}
              />
              {fields.region ? (
                <Input
                  label="Region"
                  helpId="storage.region"
                  value={m.region ?? ''}
                  placeholder={m.provider === 'r2' ? 'auto' : 'us-east-1'}
                  onChange={(e) => updateDraft(s.project_id, { region: e.target.value || null as unknown as string })}
                />
              ) : null}
              {fields.endpoint ? (
                <Input
                  label="Endpoint (S3-compatible only)"
                  helpId="storage.endpoint"
                  value={m.endpoint ?? ''}
                  placeholder="https://s3.us-east-1.amazonaws.com"
                  onChange={(e) => updateDraft(s.project_id, { endpoint: e.target.value || null as unknown as string })}
                />
              ) : null}
              <Input
                label="Path prefix"
                helpId="storage.path_prefix"
                value={m.path_prefix}
                placeholder="mushi-mushi/"
                onChange={(e) => updateDraft(s.project_id, { path_prefix: e.target.value })}
              />
              {/* The default sits under its own field, not orphaned in the next grid cell. */}
              <div className="space-y-1">
                <Input
                  label="Signed URL TTL (seconds)"
                  helpId="storage.signed_url_ttl_secs"
                  type="number"
                  value={String(m.signed_url_ttl_secs)}
                  onChange={(e) => updateDraft(s.project_id, { signed_url_ttl_secs: parseInt(e.target.value, 10) || 3600 })}
                />
                <SettingDefaultActions
                  id={`ttl-${s.project_id}`}
                  current={m.signed_url_ttl_secs}
                  defaultValue={3600}
                  format={(v) => `${v} s`}
                  onApply={(v) => updateDraft(s.project_id, { signed_url_ttl_secs: v })}
                />
              </div>
              {/* Raw keys: the server stores them in Vault and keeps only the
                  name. These fields never show a saved key back. */}
              {fields.accessKeys ? (
                <>
                  <SecretInput
                    label="Access key ID"
                    helpId="storage.access_key_ref"
                    value={m.access_key ?? ''}
                    placeholder={m.access_key_vault_ref ? 'Saved — paste a new key to replace it' : 'AKIA…'}
                    onChange={(e) => updateDraft(s.project_id, { access_key: e.target.value })}
                  />
                  <SecretInput
                    label="Secret access key"
                    helpId="storage.secret_key_ref"
                    value={m.secret_key ?? ''}
                    placeholder={m.secret_key_vault_ref ? 'Saved — paste a new key to replace it' : 'Your secret access key'}
                    onChange={(e) => updateDraft(s.project_id, { secret_key: e.target.value })}
                  />
                </>
              ) : null}
              {fields.serviceAccount ? (
                <SecretInput
                  label="GCS service-account key (JSON)"
                  value={m.service_account_json ?? ''}
                  placeholder={m.service_account_vault_ref ? 'Saved — paste a new key to replace it' : '{"type": "service_account", …}'}
                  onChange={(e) => updateDraft(s.project_id, { service_account_json: e.target.value })}
                />
              ) : null}
              {fields.kms ? (
                <Input
                  label="KMS Key ID (optional)"
                  helpId="storage.kms_key_id"
                  value={m.kms_key_id ?? ''}
                  onChange={(e) => updateDraft(s.project_id, { kms_key_id: e.target.value || null as unknown as string })}
                />
              ) : null}
              <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={m.use_signed_urls}
                  onChange={(e) => updateDraft(s.project_id, { use_signed_urls: e.target.checked })}
                  className="h-3.5 w-3.5 rounded border-edge-subtle accent-brand"
                />
                <span>
                  Use signed URLs
                  <span className="ml-1 text-fg-muted text-2xs">(serve uploads via short-lived links)</span>
                </span>
              </label>
              <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={m.encryption_required}
                  onChange={(e) => updateDraft(s.project_id, { encryption_required: e.target.checked })}
                  className="h-3.5 w-3.5 rounded border-edge-subtle accent-brand"
                />
                <span>
                  Require encryption
                  <span className="ml-1 text-fg-muted text-2xs">(reject uploads without server-side encryption)</span>
                </span>
              </label>
            </div>

            {(blockingHints.length > 0 || warnHints.length > 0) && (
              <div className="mt-3 space-y-1">
                {blockingHints.map((h) => (
                  <p key={h.field} className="text-2xs text-danger flex items-start gap-1">
                    <span className="shrink-0 font-bold">✕</span>
                    {h.message}
                  </p>
                ))}
                {warnHints.map((h) => (
                  <p key={h.field} className="text-2xs text-warn flex items-start gap-1">
                    <span className="shrink-0 font-bold">!</span>
                    {h.message}
                  </p>
                ))}
              </div>
            )}

            {existing && s.last_health_error ? (
              <p className="mt-2 text-2xs text-danger">Last error: {plainStorageError(s.last_health_error, s.provider)}</p>
            ) : null}

            {existing && debugSteps && debugSteps.length > 0 && (
              <div className="mt-3">
                <Btn
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-2xs text-fg-muted hover:text-fg flex items-center gap-1 !px-0 !py-0 !border-0 !bg-transparent hover:!bg-transparent shadow-none hover:-translate-y-0"
                  onClick={() => setDebugOpen((prev) => ({ ...prev, [s.project_id]: !prev[s.project_id] }))}
                >
                  <span className={`inline-block transition-transform duration-150 ${isDebugOpen ? 'rotate-90' : ''}`}>▶</span>
                  <span>{isDebugOpen ? 'Hide' : 'Show'} debug log</span>
                  <span className="opacity-50">({debugSteps.length} steps)</span>
                </Btn>
                {isDebugOpen && (
                  <div className="mt-1 overflow-x-auto rounded border border-edge-subtle bg-surface-overlay">
                    <table className="w-full text-2xs font-mono">
                      <thead className="text-fg-secondary text-3xs border-b border-edge-subtle font-semibold">
                        <tr>
                          <th className="py-1 px-2 text-left">Step</th>
                          <th className="px-2">Result</th>
                          <th className="px-2 text-right">ms</th>
                          <th className="px-2 text-left">Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {debugSteps.map((step, i) => (
                          <tr key={i} className="border-b border-edge-subtle/40">
                            <td className="py-1 px-2">{step.step}</td>
                            <td className={`px-2 text-center font-semibold ${step.ok ? 'text-ok' : 'text-danger'}`}>
                              {step.ok ? '✓' : '✕'}
                            </td>
                            <td className="px-2 text-right text-fg-muted">{step.ms}</td>
                            <td className="px-2 text-fg-muted truncate max-w-xs" title={step.detail}>{step.detail ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              {!existing ? (
                <span className="text-2xs text-fg-muted">Save first to run a health check.</span>
              ) : null}
              <Btn kind="run"
                variant="ghost"
                size="sm"
                onClick={() => checkHealth(s.project_id)}
                disabled={!existing || savingId === s.project_id || checkingId === s.project_id}
                loading={checkingId === s.project_id}
                title={!existing ? 'Save the configuration first to enable health checks' : undefined}
                data-dav-anchor="storage:act"
              >
                Health check
              </Btn>
              <Btn kind="save"
                size="sm"
                onClick={() => save(s.project_id, !existing)}
                disabled={saveBlocked || savingId === s.project_id || checkingId === s.project_id}
                loading={savingId === s.project_id}
              >
                {existing ? 'Save' : 'Save & enable'}
              </Btn>
            </div>
          </div>
        )
  }

  /** One compact row per app (provider, bucket, status); the form opens on click. */
  const storageList = (
    <div data-dav-anchor="storage:decide">
    <Card className="p-0 overflow-hidden">
      <ul className="divide-y divide-edge-subtle" aria-label="Storage per app" data-testid="storage-app-list">
        {sortedCards.map((card) => {
          const st = card.setting
          const m = merged(st)
          const name = nameOf(st.project_id)
          const open = openAppId === st.project_id
          const isActive = st.project_id === activeProjectId
          const health = HEALTH_STATUS[currentHealth(st.health_status, st.last_health_check_at)]
          const stale = isStaleCheck(st.last_health_check_at)
          return (
            <li key={st.project_id} className={open ? 'bg-surface-overlay/40' : ''}>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpenApp(open ? null : st.project_id)}
                // mushi-mushi-allowlist: row columns line up with the table header
                className="grid w-full min-w-0 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-xs hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 md:grid-cols-[minmax(8rem,1.2fr)_minmax(8rem,1fr)_minmax(8rem,1fr)_auto]"
              >
                <span className="min-w-0 truncate font-semibold text-fg">
                  <span aria-hidden className="mr-1.5 inline-block w-3 text-fg-faint">{open ? '▾' : '▸'}</span>
                  {name}
                  {isActive ? <span className="ml-1.5 text-3xs font-semibold text-fg-secondary">This app</span> : null}
                </span>
                <span className="justify-self-end md:order-last">
                  {card.existing ? (
                    <StatusPill status={health.status} label={health.label} />
                  ) : (
                    <span className="text-2xs text-fg-muted whitespace-nowrap">Built-in</span>
                  )}
                </span>
                <span className="min-w-0 truncate text-fg-secondary">{PROVIDER_LABEL[m.provider]}</span>
                <span className="min-w-0 truncate font-mono text-2xs text-fg-muted">
                  {m.bucket}
                  {card.existing && st.last_health_check_at ? (
                    <span className={`ml-2 font-sans whitespace-nowrap ${stale ? 'text-warn-foreground' : ''}`}>
                      checked {relativeTime(st.last_health_check_at) ?? consoleDate(st.last_health_check_at)}
                    </span>
                  ) : null}
                </span>
              </button>
              {open ? renderProjectCard(card) : null}
            </li>
          )
        })}
      </ul>
    </Card>
    </div>
  )


  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-storage">
        <PageHeaderBar
          title={copy?.title ?? 'Storage'}

          helpTitle={copy?.help?.title ?? 'About BYO Storage'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            "Per-project storage backend for screenshots and attachments. Defaults to the cluster's Supabase Storage."
          }
          helpUseCases={
            copy?.help?.useCases ?? [
              'Pin screenshots to your existing AWS account for invoice consolidation',
              'Use Cloudflare R2 to dodge S3 egress fees on heavy report volumes',
              'Self-host with MinIO inside an air-gapped enterprise network',
            ]
          }
          helpHowToUse={
            copy?.help?.howToUse ??
            'Configure tab saves provider + bucket. Health check runs a write probe and shows step-by-step debug output.'
          }
        />
        <NoAppState purpose="set where its screenshots are stored" />
      </div>
    )
  }

  if ((statsLoading && !statsData) || loading) {
    return <TableSkeleton rows={5} columns={4} showFilters label="Loading storage" />
  }
  if (statsError) {
    return <PageLoadError error={statsError} resource="storage stats" onRetry={reloadAll} />
  }
  if (error) {
    return <ErrorAlert message={error} onRetry={reloadAll} />
  }

  return (
    <div className="space-y-4">
      <PageHeaderBar
        title={copy?.title ?? 'Storage'}
        projectScope={stats.projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About BYO Storage'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          "Per-project storage backend for screenshots and attachments. Defaults to the cluster's Supabase Storage."
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Pin screenshots to your existing AWS account for invoice consolidation',
            'Use Cloudflare R2 to dodge S3 egress fees on heavy report volumes',
            'Self-host with MinIO inside an air-gapped enterprise network',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Configure tab saves provider + bucket. Health check runs a write probe and shows step-by-step debug output.'
        }
      >
        {/* Scoped to the active project in words: next to the team-wide
            "Healthy buckets" count, a bare "UNKNOWN" read as a contradiction. */}
        {/* Built-in storage is said by the status line; the chip only marks a configured bucket. */}
        {storageVerdict(stats).action !== 'configure' && (
          <Badge tone={chipToneKeyOf(STORAGE_CHIP_TONE[storageVerdict(stats).tone])}>This app: {storageVerdict(stats).chip}</Badge>
        )}
      </PageHeaderBar>

      {problemRows}

      <PagePosture
        slots={[
          {
            id: 'storage-status',
            priority: POSTURE_PRIORITY.status,
            children: (
              <StorageSnapshotStrip
                stats={stats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                onTab={setActiveTab}
                onHealthCheck={activeProjectId ? () => checkHealth(activeProjectId) : undefined}
                checking={checkingId === activeProjectId}
              />
            ),
          },
        ]}
      />

      <SegmentedControl appearance="tabs"
        value={activeTab}
        onChange={setActiveTab}
        options={tabOptions}
        ariaLabel="Storage sections"
        size="sm"
        scrollable
      />

      {activeTab === 'overview' && (
        <>
          {usageTable}
          {cards.length === 0 ? (
            <NoAppState fallback="none" purpose="set where its screenshots are stored" />
          ) : null}
          <StorageReadout
            stats={stats}
            teamCounts={settings.length ? teamCounts : undefined}
            fetchedAt={statsFetchedAt}
            isValidating={statsValidating}
          />
        </>
      )}

      {activeTab === 'configure' && (
        <>
          {cards.length === 0 ? (
            <NoAppState fallback="none" purpose="set where its screenshots are stored" />
          ) : (
            storageList
          )}
        </>
      )}
    </div>
  )
}
