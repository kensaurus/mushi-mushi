import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { apiErrorMessage } from '../../lib/humanizeApiError'
import { Btn, Card } from '../ui'
import { useFollowRun } from '../../lib/useFollowRun'
import { RunLine } from '../signal/RunLine'
import { Readout } from '../settings/SettingsRow'

interface ScopeSettings {
  scope_paths: string[] | null
  exclude_globs: string[] | null
  output_language: string
}

interface AnalyzeJob {
  id: string
  status: string
  /** `unchanged` when the stored code is the same as when the map was made. */
  plan?: { node_count?: number; edge_count?: number; unchanged?: boolean } | null
  error?: string | null
}

interface Props {
  projectId: string
  /** False for a viewer: they read the saved scope. */
  mayChange: boolean
  /** The saved scope after each load and save, so the readout above agrees. */
  onScopeChange?: (scopePaths: string[]) => void
  /** The map was built again: the page reads it anew. */
  onRebuilt?: () => void
}

/** Most maps are built within a minute; one that waits behind another takes longer. */
const REBUILD_LIMIT_MS = 5 * 60_000

/** Why a map was not built, without the server's own table names. */
function whyNotBuilt(error: string | null | undefined): string {
  if (/timeout|timed out/i.test(error ?? '')) return 'It took too long.'
  if (/write failed/i.test(error ?? '')) return 'The new map could not be saved.'
  if (/read failed/i.test(error ?? '')) return 'The stored code could not be read.'
  return 'Mushi Mushi could not say why.'
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** @internal Exported for tests. How a finished job ended, from what the server stored on it. */
export function rebuildEnd(job: AnalyzeJob): { status: 'passed' | 'failed' | 'idle'; text: string } {
  if (job.status === 'failed') return { status: 'failed', text: `The code map was not rebuilt, so the old one stays. ${whyNotBuilt(job.error)} Try again in a few minutes.` }
  if (job.plan?.unchanged) return { status: 'idle', text: 'The stored code has not changed since this map was made, so the map stays as it is.' }
  const { node_count: parts, edge_count: links } = job.plan ?? {}
  return { status: 'passed', text: parts == null ? 'The code map was rebuilt.' : `The code map was rebuilt: ${count(parts, 'part', 'parts')} of your code${links == null ? '' : ` and ${count(links, 'link', 'links')} between them`}.` }
}

export function ExploreIndexScopePanel({ projectId, mayChange, onScopeChange, onRebuilt }: Props) {
  const [scopePaths, setScopePaths] = useState('')
  const [excludeGlobs, setExcludeGlobs] = useState('')
  const [outputLanguage, setOutputLanguage] = useState('en')
  const [saving, setSaving] = useState(false)
  const [starting, setStarting] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<AnalyzeJob | null>(null)
  const [saved, setSaved] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const loadSettings = useCallback(async () => {
    if (!projectId) return
    const res = await apiFetch<ScopeSettings>(`/v1/admin/projects/${projectId}/codebase/settings`)
    if (!res.ok || !res.data) {
      setNotice(apiErrorMessage(res.error, 'Could not load the index scope. Reload the page.'))
      return
    }
    onScopeChange?.(res.data.scope_paths ?? [])
    setScopePaths((res.data.scope_paths ?? []).join('\n'))
    setExcludeGlobs((res.data.exclude_globs ?? []).join('\n'))
    setOutputLanguage(res.data.output_language ?? 'en')
    setLoaded(true)
  }, [projectId, onScopeChange])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  const saveSettings = useCallback(async () => {
    if (!projectId) return
    setSaving(true)
    setSaved(false)
    setNotice(null)
    const scopeArr = scopePaths
      .split(/[\n,]/)
      .map((p) => p.trim())
      .filter(Boolean)
    const excludeArr = excludeGlobs
      .split(/[\n,]/)
      .map((p) => p.trim())
      .filter(Boolean)
    const res = await apiFetch<ScopeSettings>(`/v1/admin/projects/${projectId}/codebase/settings`, {
      method: 'PATCH',
      body: JSON.stringify({
        scope_paths: scopeArr.length ? scopeArr : null,
        exclude_globs: excludeArr.length ? excludeArr : null,
        output_language: outputLanguage.trim() || 'en',
      }),
    })
    setSaving(false)
    if (res.ok) {
      setSaved(true)
      onScopeChange?.(res.data?.scope_paths ?? scopeArr)
    } else {
      setNotice(apiErrorMessage(res.error, 'Could not save the scope. Try again.'))
    }
  }, [projectId, scopePaths, excludeGlobs, outputLanguage, onScopeChange])

  const readJob = useCallback(async () => {
    if (!projectId || !jobId) return
    const res = await apiFetch<AnalyzeJob>(`/v1/admin/projects/${projectId}/codebase/analyze/${jobId}`)
    if (res.ok && res.data) setJob(res.data)
  }, [projectId, jobId])
  const finished = job && job.id === jobId && (job.status === 'completed' || job.status === 'failed') ? job : null
  const { state: rebuild, start: followRebuild, clear: forgetRebuild } = useFollowRun({ mark: finished?.id ?? null, read: () => void readJob(), limitMs: REBUILD_LIMIT_MS })

  // Another app: its map was not started here.
  useEffect(() => {
    setRefused(null)
    setJobId(null)
    setJob(null)
    forgetRebuild()
  }, [projectId, forgetRebuild])

  const rebuilt = finished?.status === 'completed' && !finished.plan?.unchanged ? finished.id : null
  const onRebuiltRef = useRef(onRebuilt)
  onRebuiltRef.current = onRebuilt
  useEffect(() => {
    if (rebuilt) onRebuiltRef.current?.()
  }, [rebuilt])

  const reanalyze = useCallback(async () => {
    if (!projectId) return
    setStarting(true)
    setRefused(null)
    const res = await apiFetch<{ job_id: string; status: string }>(
      `/v1/admin/projects/${projectId}/codebase/analyze`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    setStarting(false)
    if (!res.ok || !res.data?.job_id) {
      setRefused(apiErrorMessage(res.error, 'Try again in a moment.'))
      return
    }
    setJob(null)
    setJobId(res.data.job_id)
    followRebuild(null)
  }, [projectId, followRebuild])

  if (!mayChange) {
    return (
      <Card className="p-4 space-y-3">
        <p className="text-sm font-medium text-fg">Index scope</p>
        {notice && <p className="text-xs text-danger" role="status">{notice}</p>}
        {loaded && (
          <Readout
            items={[
              ['Scope paths', scopePaths || 'The whole repo'],
              ['Exclude globs', excludeGlobs || 'None'],
              ['LLM output language', outputLanguage],
            ]}
          />
        )}
      </Card>
    )
  }

  return (
    <Card className="p-4 space-y-3">
      <p className="text-sm font-medium text-fg">Index scope &amp; analyze</p>
      <p className="text-xs text-fg-muted">
        Limit indexing and RAG to specific folders. Leave scope empty for the whole repo.
      </p>
      <label className="block space-y-1">
        <span className="text-xs text-fg-secondary font-semibold">Scope paths</span>
        <textarea
          value={scopePaths}
          onChange={(e) => setScopePaths(e.target.value)}
          placeholder="packages/web&#10;apps/admin"
          rows={3}
          className="w-full text-xs font-mono rounded border border-edge-subtle bg-surface-raised px-2 py-1.5"
        />
      </label>
      <label className="block space-y-1">
        <span className="text-xs text-fg-secondary font-semibold">Exclude globs</span>
        <textarea
          value={excludeGlobs}
          onChange={(e) => setExcludeGlobs(e.target.value)}
          placeholder="**/generated/**&#10;**/*.test.ts"
          rows={2}
          className="w-full text-xs font-mono rounded border border-edge-subtle bg-surface-raised px-2 py-1.5"
        />
      </label>
      <label className="block space-y-1">
        <span className="text-xs text-fg-secondary font-semibold">LLM output language</span>
        <input
          value={outputLanguage}
          onChange={(e) => setOutputLanguage(e.target.value)}
          placeholder="en"
          className="w-24 text-sm rounded-md border border-edge-subtle bg-surface-raised px-3 py-2"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Btn kind="save" size="sm" variant="primary" loading={saving} onClick={() => void saveSettings()}>
          Save scope
        </Btn>
        <Btn kind="run" size="sm" variant="ghost" loading={starting || rebuild === 'running'} onClick={() => void reanalyze()}>
          Rebuild the code map
        </Btn>
        {saved && <span className="text-xs text-ok self-center">Saved</span>}
      </div>
      {notice && (
        <p className="text-xs text-danger" role="status">
          {notice}
        </p>
      )}
      <RunLine
        testId="map-rebuild-run"
        state={refused ? 'ended' : rebuild}
        runningMark={job?.status === 'running' ? 'running' : 'waiting'}
        running={job?.status === 'running' ? 'The code map is being rebuilt from the stored code.' : 'The rebuild is asked for and waits for its turn.'}
        ended={refused ? { status: 'failed', text: `The rebuild did not start. ${refused}` } : finished ? rebuildEnd(finished) : null}
        late="No answer yet after 5 minutes. It may still come: this line changes when it does."
      />
    </Card>
  )
}
