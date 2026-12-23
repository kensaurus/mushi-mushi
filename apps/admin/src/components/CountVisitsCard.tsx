/**
 * FILE: apps/admin/src/components/CountVisitsCard.tsx
 * PURPOSE: The app's "Count visits" switch, a line of its own on the app's
 *          page. Every member reads the state; owners and admins change it. It saves
 *          on its own: the widget form writes every field it holds, so an old
 *          tab's Save must not be able to turn counting back on.
 */
import { useState } from 'react'
import { apiFetch, invalidateApiCache } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { describeActionError } from '../lib/actionError'
import { usePageData } from '../lib/usePageData'
import { countVisitsAnchor, countVisitsPath, type CountVisitsState } from '../lib/countVisits'
import { HelpNote } from './ui/HelpNote'
import { Btn, Callout, Toggle } from './ui'

export function CountVisitsCard({ projectId }: { projectId: string }) {
  const toast = useToast()
  const path = countVisitsPath(projectId)
  const { data, loading, error, reload } = usePageData<CountVisitsState>(path)
  const [saving, setSaving] = useState(false)

  async function save(visits: boolean) {
    setSaving(true)
    const res = await apiFetch<CountVisitsState>(path, { method: 'PUT', body: JSON.stringify({ visits }) })
    setSaving(false)
    if (!res.ok) {
      toast.error('Not changed', describeActionError(res.error, 'Try again in a moment.'))
      return
    }
    invalidateApiCache(path)
    reload()
    toast.success(visits ? 'Visits are counted again' : 'Visits are no longer counted', 'It takes up to a minute to reach every server.')
  }

  return (
    <div id={countVisitsAnchor(projectId)} className="scroll-mt-chrome space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-1.5">
          <h4 className="shrink-0 text-xs font-medium text-fg">Count visits</h4>
          <HelpNote>
            Visits, page views, product events, sign-ins and pages found while people browse. When off, Mushi Mushi
            stores none of them, whatever the app sends. User activity, Users &amp; funnels and Journeys then get
            nothing new. Bug reports and rewards stay as they are.
          </HelpNote>
        </div>
        {data && (
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-xs font-medium text-fg" data-testid="count-visits-state">{data.visits ? 'On' : 'Off'}</span>
            <Toggle ariaLabel="Count visits" checked={data.visits} disabled={saving || !data.canEdit} onChange={(v) => void save(v)} />
          </div>
        )}
      </div>
      {data && !data.canEdit && <p className="text-xs text-fg-muted">Only owners and admins of this app can change it.</p>}
      {loading && !data && <p className="text-xs text-fg-muted">Loading…</p>}
      {error && !data && (
        <Callout tone="warn" label="Could not read this setting" action={<Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reload}>Retry</Btn>}>
          {error}
        </Callout>
      )}
    </div>
  )
}
