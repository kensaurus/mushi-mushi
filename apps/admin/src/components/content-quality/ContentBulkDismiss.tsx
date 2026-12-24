/**
 * FILE: apps/admin/src/components/content-quality/ContentBulkDismiss.tsx
 * PURPOSE: Bulk dismiss for the Content checks list. A person dismisses the
 *          rows they ticked, or every row matching the current filter, after
 *          an in-page confirmation that states the exact number of rows (a
 *          server dry run, not the list total) and a required reason.
 *
 *          The server refuses with COUNT_CHANGED when the live count differs
 *          from the confirmed one; the dialog then recounts and asks again.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { refreshNavCounts } from '../../lib/useNavCounts'
import { apiErrorText } from '../../lib/apiErrorText'
import { ConfirmDialog } from '../ConfirmDialog'
import { Btn, Textarea } from '../ui'

/** The list filter, in the shape the dismiss route takes. */
export interface ContentDismissFilter {
  status: 'open' | 'in_review'
  reason?: string
  content_type?: string
  /** `null` = rows with no source. */
  source?: string | null
  score_band?: string
}

type DismissScope = { kind: 'ids'; ids: string[] } | { kind: 'filter'; filter: ContentDismissFilter }

interface DismissCount {
  matched: number
  will_dismiss: number
  max_rows: number
}

interface DismissResult {
  dismissed: number
  remaining: number
}

const fmt = (n: number) => n.toLocaleString()

function countSentence(count: DismissCount): string {
  if (count.will_dismiss === 0) return 'No rows match any more, so nothing will be dismissed.'
  if (count.will_dismiss < count.matched) {
    return `This dismisses ${fmt(count.will_dismiss)} of ${fmt(count.matched)} matching rows (one run dismisses at most ${fmt(count.max_rows)}). Run it again for the rest.`
  }
  return `This dismisses exactly ${fmt(count.will_dismiss)} row${count.will_dismiss === 1 ? '' : 's'}.`
}

interface DialogProps {
  projectId: string
  scope: DismissScope
  onDone: (result: DismissResult) => void
  onCancel: () => void
}

function BulkDismissDialog({ projectId, scope, onDone, onCancel }: DialogProps) {
  const path = `/v1/admin/projects/${projectId}/content-quality/dismiss`
  const scopeJson = useMemo(
    () => JSON.stringify(scope.kind === 'ids' ? { ids: scope.ids } : { filter: scope.filter }),
    [scope],
  )
  const [count, setCount] = useState<DismissCount | null>(null)
  const [countError, setCountError] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const countRows = useCallback(async () => {
    setCount(null)
    setCountError(null)
    try {
      const res = await apiFetch<DismissCount>(path, {
        method: 'POST',
        body: JSON.stringify({ ...JSON.parse(scopeJson), dry_run: true }),
        cache: 'no-store',
      })
      if (res.ok && res.data) setCount(res.data)
      else setCountError(apiErrorText(res.error, 'The rows could not be counted. Close and try again.'))
    } catch {
      setCountError('The rows could not be counted. Check your connection and try again.')
    }
  }, [path, scopeJson])

  useEffect(() => {
    void countRows()
  }, [countRows])

  async function confirm() {
    if (!count || count.will_dismiss === 0) return
    const reason = note.trim()
    if (reason.length < 3) {
      setNoteError('Say why these rows are noise (at least 3 characters).')
      return
    }
    setSaving(true)
    setNotice(null)
    try {
      const res = await apiFetch<DismissResult>(path, {
        method: 'POST',
        body: JSON.stringify({ ...JSON.parse(scopeJson), reason, expected_count: count.will_dismiss }),
        cache: 'no-store',
      })
      if (res.ok && res.data) {
        // The sidebar's Content checks badge counts open flags; it has no realtime feed.
        refreshNavCounts()
        onDone(res.data)
        return
      }
      if (res.error?.code === 'COUNT_CHANGED') {
        setNotice('The number of matching rows changed. Check the new number and confirm again.')
        void countRows()
        return
      }
      setNotice(apiErrorText(res.error, 'Nothing was dismissed. Try again.'))
    } catch {
      setNotice('Nothing was dismissed. Check your connection and try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ConfirmDialog confirmKind="save"
      title="Dismiss content checks"
      body="Dismissed rows leave the Open list. The source sending the same item again does not reopen them; new flags, new downvotes or a clearly lower score do. You can reopen any row from its page."
      details={
        <p className="font-medium text-fg" aria-live="polite">
          {count ? countSentence(count) : (countError ?? 'Counting the matching rows…')}
        </p>
      }
      confirmLabel={count && count.will_dismiss > 0 ? `Dismiss ${fmt(count.will_dismiss)}` : 'Dismiss'}
      cancelLabel="Keep them"
      tone="danger"
      loading={saving}
      confirmDisabled={!count || count.will_dismiss === 0}
      onConfirm={confirm}
      onCancel={() => {
        if (!saving) onCancel()
      }}
    >
      <Textarea
        label="Reason (required)"
        placeholder="e.g. test rows from the bridge setup"
        value={note}
        maxLength={500}
        rows={2}
        error={noteError}
        disabled={saving}
        onChange={(e) => {
          setNote(e.target.value)
          if (noteError) setNoteError(undefined)
        }}
      />
      {notice && (
        <p role="alert" className="text-sm text-danger leading-snug">
          {notice}
        </p>
      )}
    </ConfirmDialog>
  )
}

interface BarProps {
  projectId: string
  selectedIds: string[]
  /** Every row on the page is ticked. */
  allSelected: boolean
  onSelectAll: (on: boolean) => void
  /** Rows the current filter matches (the list total). */
  matchingTotal: number
  filter: ContentDismissFilter
  onDismissed: (result: DismissResult) => void
}

/** "Select this page · Dismiss N selected, or Dismiss all matching" above the list. */
export function ContentBulkDismissBar({ projectId, selectedIds, allSelected, onSelectAll, matchingTotal, filter, onDismissed }: BarProps) {
  const [scope, setScope] = useState<DismissScope | null>(null)

  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-rule-subtle px-4 py-1 text-sm">
      <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-fg-secondary">
        <input
          type="checkbox"
          aria-label="Select: this page"
          checked={allSelected}
          onChange={(e) => onSelectAll(e.target.checked)}
          className="size-4 rounded-sm border-edge accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        />
        Select this page
      </label>
      <span className="ml-auto">
        {selectedIds.length > 0 ? (
          <Btn kind="save" size="sm" variant="ghost" onClick={() => setScope({ kind: 'ids', ids: selectedIds })}>
            Dismiss {fmt(selectedIds.length)} selected
          </Btn>
        ) : (
          <Btn
            kind="save"
            size="sm"
            variant="ghost"
            disabled={matchingTotal === 0}
            onClick={() => setScope({ kind: 'filter', filter })}
            title="Dismiss every row the current filters match, not only this page."
          >
            Dismiss all {fmt(matchingTotal)} matching
          </Btn>
        )}
      </span>
      {scope && (
        <BulkDismissDialog
          projectId={projectId}
          scope={scope}
          onDone={(result) => {
            setScope(null)
            onDismissed(result)
          }}
          onCancel={() => setScope(null)}
        />
      )}
    </div>
  )
}
