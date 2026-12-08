/**
 * What a fix PR asks of its reviewer (ADR 0124): the expectation contract
 * Mushi check computed from the diff, with what was not checked always beside
 * the time. Show only. Also records this view's length as a bucket when it
 * ends (collapse, leaving the page, or the tab going to the background): one
 * request per view, never on a timer. Who looked is never sent. The merge
 * dialog may end it early (`flushFixViews`, ADR 0132) so a read counts.
 */

import { useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useViewAttention } from '../../lib/fixViewAttention'

interface ExpectationView {
  bucket: 'le2' | 'le10' | 'le30' | 'gt30'
  notChecked: string[]
  held: string[]
  checked: string[]
}

const BUCKET_WORDS: Record<ExpectationView['bucket'], string> = {
  le2: 'About 2 minutes',
  le10: 'About 10 minutes',
  le30: 'About 30 minutes',
  gt30: 'More than 30 minutes',
}

export function FixExpectation({ fixId }: { fixId: string }) {
  const [view, setView] = useState<{ expectation: ExpectationView | null; summary: string | null } | null>(null)
  useViewAttention(fixId)
  useEffect(() => {
    let live = true
    void apiFetch<{ expectation: ExpectationView | null; summary: string | null }>(`/v1/admin/fixes/${fixId}/expectation`).then((res) => {
      if (live && res.ok && res.data) setView(res.data)
    })
    return () => {
      live = false
    }
  }, [fixId])

  const e = view?.expectation
  if (!e || !view?.summary) return null
  return (
    <section aria-label="What this pull request asks of you" className="rounded-sm border border-edge-subtle bg-surface p-2 space-y-1">
      <p className="text-xs text-fg">
        <span className="font-medium">{BUCKET_WORDS[e.bucket]} to review.</span> {view.summary}
      </p>
      <p className="text-2xs text-fg-muted">
        <span className="font-medium">Not checked:</span> {e.notChecked.join('; ')}
      </p>
      {e.held.length > 0 && (
        <p className="text-2xs text-fg-muted">
          <span className="font-medium">Needs you:</span> {e.held.join('; ')}
        </p>
      )}
      <p className="text-2xs text-fg-faint">The time comes from the change's size and risk only; this repo's own history is not used yet.</p>
    </section>
  )
}
