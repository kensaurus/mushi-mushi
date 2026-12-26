/**
 * FILE: apps/admin/src/components/design/DirectionsBoard.tsx
 * PURPOSE: The Directions board — every art direction in the repo side by
 *          side (3 columns at ≥1100 px, stacked below), each drawn from its own
 *          tokens. Data: GET /v1/admin/projects/:id/design/directions.
 *
 *          Actions go through POST …/design/changes with the same dry-run →
 *          confirm → draft PR flow as token edits, in a drawer, one at a time.
 *          The declared families' Google Fonts stylesheets load only while the
 *          board is shown.
 */

import { useCallback, useState } from 'react'
import { READ_ONLY_LINE } from '../ReadOnlyLine'
import { Card, ErrorAlert, Loading } from '../ui'
import { useEntitlements } from '../../lib/useEntitlements'
import { usePageData } from '../../lib/usePageData'
import type { DesignDirectionsResponse } from '../../lib/recipeTypes'
import { DirectionCard, type DirectionAction } from './DirectionCard'
import { DirectionChangeDrawer } from './DirectionChangeDrawer'
import type { DuplicateRequest } from './DuplicateDirectionForm'
import { useDesignChange } from './useDesignChange'
import { useFontStylesheets } from './useFontStylesheets'
import { HelpNote } from '../ui/HelpNote'

export function DirectionsBoard({ projectId }: { projectId: string }) {
  const path = `/v1/admin/projects/${projectId}/design/directions`
  const { data, loading, error, reload } = usePageData<DesignDirectionsResponse>(path)
  const { canEditProject } = useEntitlements()

  if (error) return <Card><ErrorAlert message={error} endpoint={path} onRetry={reload} /></Card>
  if (loading && !data) return <Card><Loading text="Loading directions…" /></Card>
  if (!data) return null
  // The server refuses a viewer's changes, so the board offers none.
  return <DirectionsBoardView projectId={projectId} data={canEditProject ? data : { ...data, editable: { ...data.editable, enabled: false, reason: READ_ONLY_LINE } }} />
}

/** @internal Exported for tests; the page renders `DirectionsBoard`. */
export function DirectionsBoardView({ projectId, data }: { projectId: string; data: DesignDirectionsResponse }) {
  useFontStylesheets(data.fontStylesheets)
  const change = useDesignChange(projectId)
  const { preview, confirm, reset } = change
  const [action, setAction] = useState<DirectionAction | null>(null)

  const start = useCallback(
    (next: DirectionAction) => {
      reset()
      setAction(next)
      if (next.kind === 'activate') void preview({ kind: 'activate', direction: next.direction })
    },
    [reset, preview],
  )
  const close = useCallback(() => {
    reset()
    setAction(null)
  }, [reset])
  const duplicate = useCallback((req: DuplicateRequest) => void preview({ kind: 'duplicate', ...req }), [preview])
  const chosen = data.directions.find((d) => d.name === action?.direction) ?? null

  if (data.directions.length === 0) {
    return (
      <Card>
        <p className="text-sm text-fg-secondary">
          No art directions: add token folders under <code>directions/&lt;name&gt;/</code>{' '}
          and point mushi.recipe.json at one.
        </p>
      </Card>
    )
  }

  const names = data.directions.map((d) => d.name)

  return (
    // One panel for the board (ADR 0147): the three directions are columns of it, not loose blocks.
    <Card className="flex flex-col gap-3">
      <HelpNote label="How these are drawn">
        {data.directions.length} directions, each drawn from its own tokens on the same example screen.
        {data.activeDirection ? (
          <>
            {' '}
            Active: <code>{data.activeDirection}</code>.
          </>
        ) : (
          ' No direction is active.'
        )}{' '}
        Fonts load from Google Fonts; a family it does not serve falls back to your system font.
      </HelpNote>
      {data.editable.enabled ? null : <p className="text-sm text-fg-secondary">{data.editable.reason ?? 'Changes are not available for this project.'}</p>}
      <div
        className="grid min-w-0 grid-cols-1 border-y border-edge min-[1100px]:grid-cols-3"
        data-testid="directions-board"
      >
        {data.directions.map((d) => (
          <DirectionCard key={d.name} direction={d} specimen={data.specimen} canChange={data.editable.enabled} onStart={start} />
        ))}
      </div>
      {action && chosen ? (
        <DirectionChangeDrawer kind={action.kind} direction={chosen} existingNames={names} change={change.state} onActivate={() => start(action)} onDuplicate={duplicate} onConfirm={() => void confirm()} onDiscard={() => (action.kind === 'duplicate' && change.state.phase !== 'submitted' ? reset() : close())} onClose={close} />
      ) : null}
    </Card>
  )
}
