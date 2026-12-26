import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { apiErrorMessage } from '../../lib/humanizeApiError'
import { Btn, Card, Badge } from '../ui'
import { ExploreUnderstandEmpty } from './ExploreUnderstandEmpty'
import type { CodebaseUnderstandError, DomainExtractionSource, DomainView } from './exploreUnderstandTypes'

interface Props {
  projectId: string
  /** False for a viewer: they see the domains somebody had listed. */
  mayChange: boolean
  onFileClick?: (filePath: string) => void
}

export function ExploreDomainsPanel({ projectId, mayChange, onFileClick }: Props) {
  const [domains, setDomains] = useState<DomainView[]>([])
  const [source, setSource] = useState<DomainExtractionSource | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<CodebaseUnderstandError | null>(null)
  const [expandedDomain, setExpandedDomain] = useState<string | null>(null)

  const load = useCallback(async (force = false) => {
    if (!projectId) return
    setLoading(true)
    setError(null)
    const res = await apiFetch<{ domains: DomainView[]; source?: DomainExtractionSource }>(
      `/v1/admin/projects/${projectId}/codebase/domains${force ? '?force=1' : ''}`,
    )
    setLoading(false)
    if (!res.ok) {
      setError(res.error ?? { code: 'LOAD_FAILED', message: 'Failed to load domains' })
      return
    }
    setDomains(res.data?.domains ?? [])
    setSource(res.data?.source ?? null)
    if (res.data?.domains?.[0]) setExpandedDomain(res.data.domains[0].id)
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  if (error && (error.code === 'NO_LLM_KEY' || error.code === 'INDEX_DISABLED' || error.code === 'FORBIDDEN')) {
    return <ExploreUnderstandEmpty mayChange={mayChange} error={error} onRetry={() => void load()} />
  }

  // Any other failure is an error, not "no domains": say what happened.
  const errorText = error ? apiErrorMessage(error, 'Domains could not be extracted. Try again in a moment.') : null
  if (error && domains.length === 0) {
    return <ExploreUnderstandEmpty mayChange={mayChange} error={{ code: error.code, message: errorText! }} onRetry={() => void load()} />
  }

  if (loading && domains.length === 0) {
    return (
      <Card className="p-4 animate-pulse" aria-hidden>
        <div className="h-4 w-48 rounded bg-surface-overlay mb-3" />
        <div className="h-24 rounded bg-surface-overlay/60" />
      </Card>
    )
  }

  if (domains.length === 0) {
    return (
      <Card className="p-4">
        <p className="text-sm text-fg-muted">No domains extracted yet.</p>
        {mayChange && (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" className="mt-2" onClick={() => void load(true)}>
            Retry
          </Btn>
        )}
      </Card>
    )
  }

  return (
    <div className="space-y-3">
      {errorText ? (
        <p className="text-xs text-danger" role="alert">
          Refresh failed: {errorText} The previous domains are shown below.
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-sm text-fg-secondary">What your app does, step by step, and the files behind each step.</p>
        <div className="flex items-center gap-2 shrink-0">
          {source === 'fallback' && (
            <Badge tone="warn">Sorted by layer, not by AI</Badge>
          )}
          {mayChange && (
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => void load(true)} loading={loading}>
              Refresh
            </Btn>
          )}
        </div>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {domains.map((d) => (
          <button
            key={d.id}
            type="button"
            onClick={() => setExpandedDomain(d.id)}
            className={[
              'shrink-0 px-3 py-2 rounded-md border text-left min-w-[140px] max-w-[220px]',
              expandedDomain === d.id ? 'border-brand/50 bg-brand/10' : 'border-transparent hover:bg-surface-overlay',
            ].join(' ')}
          >
            <p className="text-sm font-medium text-fg truncate">{d.name}</p>
            <p className="text-xs text-fg-muted line-clamp-2 mt-0.5">{d.description}</p>
          </button>
        ))}
      </div>

      {domains
        .filter((d) => d.id === expandedDomain)
        .map((domain) => (
          <section key={domain.id} aria-label={domain.name}>
            <div className="divide-y divide-rule-subtle border-t border-rule-subtle">
              {domain.flows.map((flow) => (
                <div key={flow.id} className="py-3">
                  <p className="text-sm font-medium text-fg">{flow.name}</p>
                  <p className="text-xs text-fg-muted mt-0.5">{flow.description}</p>
                  <ol className="mt-2 space-y-2">
                    {flow.steps.map((step, si) => (
                      <li key={step.id} className="flex gap-2 items-start">
                        <span className="text-2xs text-brand tabular-nums shrink-0 pt-0.5">
                          {si + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-medium text-fg">{step.name}</p>
                          <p className="text-xs text-fg-muted">{step.description}</p>
                          {step.file_paths.length > 0 && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {step.file_paths.slice(0, 4).map((fp) => (
                                <button
                                  key={fp}
                                  type="button"
                                  onClick={() => onFileClick?.(fp)}
                                  className="text-xs px-1 py-px rounded truncate max-w-full"
                                >
                                  {fp.split('/').pop() ?? fp}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          </section>
        ))}
    </div>
  )
}
