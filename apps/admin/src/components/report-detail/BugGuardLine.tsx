/**
 * The report page's bug guard line (ADR 0129): the test that guards this bug, how it was proven,
 * or that it looks too lax, and "Feature removed" for an owner or admin, with a reason.
 * `read`: the page's own read of the same guards (it also feeds the evidence rung, North Star G6),
 * so the page asks once; without it the line reads them itself.
 */
import { useState } from 'react'
import { Btn } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { useEntitlements } from '../../lib/useEntitlements'
import { useActiveProjectId } from '../ProjectSwitcher'
import { guardLine, type GuardRow } from '../../lib/bugGuards'

interface GuardsRead {
  data: { guards: GuardRow[] } | null
  reload: () => void
}

export function BugGuardLine({ projectId, reportId, read }: { projectId: string | null; reportId: string; read?: GuardsRead }) {
  const path = projectId && !read ? `/v1/admin/projects/${projectId}/reports/${reportId}/guards` : null
  const own = usePageData<{ guards: GuardRow[] }>(path)
  const { data, reload } = read ?? own
  const toast = useToast()
  const [retiring, setRetiring] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const activeProjectId = useActiveProjectId()
  const { projectRole } = useEntitlements()
  // The server's own rule (bug-guards.ts), stricter than the rest of the page: a member may change the bug, not
  // remove its guard. The role is known for the active app only; unknown, the button is not drawn.
  const mayRemove = projectId === activeProjectId && (projectRole === 'owner' || projectRole === 'admin')
  if (!projectId || !Array.isArray(data?.guards) || data.guards.length === 0) return null
  const retire = async (guardId: string) => {
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/guards/${guardId}/retire`, { method: 'POST', body: JSON.stringify({ reason, featureRemoved: true }) })
    if (!res.ok) {
      toast.error('The guard was not removed', res.error?.message ?? 'Try again in a moment.')
      return
    }
    setRetiring(null)
    setReason('')
    toast.success('Guard removed: the feature is gone.')
    reload()
  }
  return (
    <div className="layout-section space-y-1 text-sm" data-testid="bug-guard-line">
      {data.guards.map((g) => (
        <div key={g.id} className="flex flex-wrap items-center gap-2">
          <span>{guardLine(g)}</span>
          {mayRemove && g.state !== 'retired' && retiring !== g.id && (
            <Btn kind="destructive" size="sm" variant="ghost" onClick={() => setRetiring(g.id)}>
              Feature removed
            </Btn>
          )}
          {retiring === g.id && (
            <>
              <input aria-label="What was removed" className="min-w-48 rounded border px-2 py-1 text-sm" placeholder="What was removed" value={reason} onChange={(e) => setReason(e.target.value)} />
              <Btn kind="destructive" size="sm" disabled={reason.trim().length < 3} onClick={() => void retire(g.id)}>
                Remove the guard
              </Btn>
              <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setRetiring(null)}>
                Cancel
              </Btn>
            </>
          )}
        </div>
      ))}
    </div>
  )
}
