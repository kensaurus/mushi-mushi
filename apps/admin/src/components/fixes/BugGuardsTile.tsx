/**
 * Bug guards (ADR 0129) on the Fixes page: how many fixed bugs a test guards, the guards that
 * look too lax (the bug came back while they existed), the ones removed with their reasons, and
 * the app's guard policy (owner or admin, with a reason). One read per page view, no polling.
 */
import { useState } from 'react'
import { Btn, Card, FILTER_SELECT_CLASS } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useToast } from '../../lib/toast'
import { guardPolicyWords, guardsHeadline, type GuardPolicy, type GuardsResponse } from '../../lib/bugGuards'
import { Sign } from '../signal/Sign'

export function BugGuardsTile({ projectId }: { projectId: string | null }) {
  const path = projectId ? `/v1/admin/projects/${projectId}/guards` : null
  const { data, reload } = usePageData<GuardsResponse>(path)
  const toast = useToast()
  const manage = mayManageActiveOrg(useEntitlements().projectRole)
  const [policy, setPolicy] = useState<GuardPolicy | null>(null)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  // A read that has not landed, or an answer of another shape (an older server): nothing to show.
  if (!projectId || !data?.coverage) return null
  const c = data.coverage
  const chosen = policy ?? data.policy
  const save = async () => {
    setSaving(true)
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/guards/policy`, { method: 'PUT', body: JSON.stringify({ policy: chosen, reason }) })
    setSaving(false)
    if (!res.ok) {
      toast.error('The guard policy was not changed. Only an owner or admin can change it, with a reason.')
      return
    }
    setPolicy(null)
    setReason('')
    toast.success(`Guard policy: ${guardPolicyWords(chosen)}`)
    reload()
  }
  return (
    <Card className="p-4" data-testid="bug-guards-tile">
      <h3 className="text-sm font-semibold">Bug guards</h3>
      {/* A count and a bar, not two sentences (text walls round 4); the sentences stay for screen readers and tests. */}
      {c.shipped > 0 ? (
        <>
          <p className="mt-1 flex items-baseline gap-1.5 text-sm" title={guardsHeadline(c, data.days)}>
            <span aria-hidden className="font-semibold tabular-nums">{c.guarded}/{c.shipped}</span>
            <span aria-hidden className="text-xs text-fg-secondary">guarded · {data.days} days</span>
            <span className="sr-only">{guardsHeadline(c, data.days)}</span>
          </p>
          <div aria-hidden className="mt-1 flex h-1.5 max-w-xs overflow-hidden rounded-full bg-surface-overlay">
            <span className="bg-ok" style={{ width: `${(c.byAssertion / c.shipped) * 100}%` }} />
            <span className="bg-warn" style={{ width: `${(c.exitCodeOnly / c.shipped) * 100}%` }} />
          </div>
          <p className="mt-1 flex flex-wrap gap-x-2 text-2xs tabular-nums text-fg-muted">
            <span aria-hidden><Sign char="●" /> {c.byAssertion} assertion</span>
            <span aria-hidden><Sign char="◆" /> {c.exitCodeOnly} exit code</span>
            <span aria-hidden>○ {c.unguarded} no test</span>
            <span className="sr-only">
              {c.byAssertion} proven by an assertion · {c.exitCodeOnly} by exit code only · {c.unguarded} with no test
            </span>
          </p>
        </>
      ) : (
        <p className="mt-1 text-sm">{guardsHeadline(c, data.days)}</p>
      )}
      {data.lax.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm">{data.lax.length} {data.lax.length === 1 ? 'guard' : 'guards'} to look at again: the bug came back while guarded, or a change to the test was let through</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {data.lax.map((g) => (
              <li key={g.id}>
                <code>{g.testPath}</code> guards {g.reportTitle ?? 'a fixed bug'}. Ask for a stronger test from the report.
              </li>
            ))}
          </ul>
        </details>
      )}
      {data.removed.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm">{data.removed.length} {data.removed.length === 1 ? 'guard' : 'guards'} removed</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {data.removed.map((g) => (
              <li key={g.id}>
                <code>{g.testPath}</code>: {g.retiredReason}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!manage ? <p className="mt-3 text-sm">A fix without a guard: <span className="font-semibold">{guardPolicyWords(data.policy)}</span></p> : <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="guard-policy">A fix without a guard</label>
        <select id="guard-policy" className={FILTER_SELECT_CLASS} value={chosen} onChange={(e) => setPolicy(e.target.value as GuardPolicy)}>
          <option value="warn">{guardPolicyWords('warn')}</option>
          <option value="require">{guardPolicyWords('require')}</option>
          <option value="off">{guardPolicyWords('off')}</option>
        </select>
        {chosen !== data.policy && (
          <>
            <input aria-label="Why you change it" className="min-w-48 rounded border px-2 py-1 text-sm" placeholder="Why you change it" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Btn kind="save" size="sm" disabled={saving || reason.trim().length < 3} onClick={() => void save()}>
              Save
            </Btn>
          </>
        )}
      </div>}
    </Card>
  )
}
