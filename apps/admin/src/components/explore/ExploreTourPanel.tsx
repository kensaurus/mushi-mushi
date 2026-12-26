import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { apiErrorMessage } from '../../lib/humanizeApiError'
import { Btn, Card } from '../ui'
import { LAYER_LABELS } from './exploreLayers'
import { ExploreUnderstandEmpty } from './ExploreUnderstandEmpty'
import type { ExploreLayer } from './exploreTypes'
import type { CodebaseUnderstandError, TourStop } from './exploreUnderstandTypes'

interface Props {
  projectId: string
  /** False for a viewer: they see the tour somebody made. */
  mayChange: boolean
  activeStopOrder: number | null
  onSelectStop: (stop: TourStop) => void
  onStartTour?: () => void
}

export function ExploreTourPanel({ projectId, mayChange, activeStopOrder, onSelectStop, onStartTour }: Props) {
  const [stops, setStops] = useState<TourStop[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<CodebaseUnderstandError | null>(null)

  const load = useCallback(async (force = false) => {
    if (!projectId) return
    setLoading(true)
    setError(null)
    const res = await apiFetch<{ stops: TourStop[] }>(
      `/v1/admin/projects/${projectId}/codebase/tour${force ? '?force=1' : ''}`,
    )
    setLoading(false)
    if (!res.ok) {
      setError(
        res.error ?? { code: 'LOAD_FAILED', message: 'Failed to load tour' },
      )
      return
    }
    setStops(res.data?.stops ?? [])
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  if (error && (error.code === 'NO_LLM_KEY' || error.code === 'INDEX_DISABLED')) {
    return <ExploreUnderstandEmpty mayChange={mayChange} error={error} onRetry={() => void load()} />
  }

  // Any other failure is an error, not "nothing indexed": say what happened.
  const errorText = error ? apiErrorMessage(error, 'The tour could not be built. Try again in a moment.') : null
  if (error && stops.length === 0) {
    return <ExploreUnderstandEmpty mayChange={mayChange} error={{ code: error.code, message: errorText! }} onRetry={() => void load()} />
  }

  if (loading && stops.length === 0) {
    return (
      <Card className="p-4 animate-pulse" aria-hidden>
        <div className="h-4 w-40 rounded bg-surface-overlay mb-3" />
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-14 rounded bg-surface-overlay/60" />
          ))}
        </div>
      </Card>
    )
  }

  if (stops.length === 0) {
    return (
      <Card className="p-4">
        <p className="text-sm text-fg-muted">{mayChange ? 'No tour stops yet — index the repo first.' : 'No tour has been made yet.'}</p>
      </Card>
    )
  }

  return (
    <div className="space-y-3">
      {errorText ? (
        <p className="text-xs text-danger" role="alert">
          Regenerate failed: {errorText} The previous tour is shown below.
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-sm text-fg-secondary">Read these in order. Open a stop to see its files on the map.</p>
        <div className="flex gap-2">
          {onStartTour && (
            <Btn kind="open" size="sm" variant="primary" onClick={onStartTour}>
              Start tour on Graph
            </Btn>
          )}
          {mayChange && (
            <Btn kind="run" size="sm" variant="ghost" onClick={() => void load(true)} loading={loading}>
              Regenerate
            </Btn>
          )}
        </div>
      </div>

      <ol className="divide-y divide-rule-subtle border-t border-rule-subtle">
        {stops.map((stop) => {
          const active = activeStopOrder === stop.order
          return (
            <li key={stop.order}>
              <button
                type="button"
                onClick={() => onSelectStop(stop)}
                className={[
                  'w-full px-2 py-2.5 text-left',
                  active ? 'bg-brand/10' : 'hover:bg-surface-overlay',
                ].join(' ')}
              >
                <div className="flex items-baseline gap-2">
                  <span className="w-5 shrink-0 text-sm text-fg-secondary tabular-nums">
                    {stop.order}
                  </span>
                  <span className="text-sm font-medium text-fg">{stop.title}</span>
                  <span className="ml-auto text-sm text-fg-secondary">{LAYER_LABELS[stop.layer as ExploreLayer] ?? stop.layer}</span>
                </div>
                <p className="mt-0.5 pl-7 text-sm text-fg-secondary line-clamp-3">{stop.rationale}</p>
                <p className="mt-0.5 truncate pl-7 text-sm text-fg-secondary">
                  {stop.file_paths.slice(0, 3).join(' · ')}
                  {stop.file_paths.length > 3 ? ` +${stop.file_paths.length - 3}` : ''}
                </p>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
