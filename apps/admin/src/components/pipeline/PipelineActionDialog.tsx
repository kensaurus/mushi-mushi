/**
 * FILE: apps/admin/src/components/pipeline/PipelineActionDialog.tsx
 * PURPOSE: The confirm step of a pipeline action: what it changes, on how
 *          many PRs, and (for Close and Remove) the reason, which is kept as
 *          a team note on each report. "Not a code bug" closes the reports
 *          with a close reason the reporter is told.
 *          Close PR, Remove from queue and Not a code bug on more than one item
 *          list every one they change (app, title, link) and ask for an explicit
 *          tick, which starts off (owner rule: no one-click bulk destructive action).
 */

import { useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { Checkbox, Input, Textarea } from '../ui'
import { CloseReasonSelect } from '../reports/CloseReasonSelect'
import { FixedHowField } from '../reports/FixedHowField'
import { ACTION_KIND, ACTION_META, type PipelineAction } from '../../lib/pipeline'

/** One item a bulk Close PR, Remove from queue or Not a code bug would change, as the dialog lists it. */
export interface CloseListItem {
  id: string
  app: string | null
  title: string
  prUrl: string | null
  prNumber: number | null
}

/** "#42", "123" or a GitHub pull request link (the server checks it on GitHub). */
const FOLDED_INTO_RE = /^(#?\d{1,7}|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d{1,7}\/?)$/i

/** The bulk actions that change several items at once: what the list says and what the tick says. */
const BULK_WORDS: Partial<Record<PipelineAction, { list: (n: number) => string; tick: (n: number) => string }>> = {
  close: { list: (n) => `These ${n} pull requests close:`, tick: (n) => `Close these ${n} pull requests` },
  remove: { list: (n) => `These ${n} pull requests leave the merge queue:`, tick: (n) => `Take these ${n} out of the queue` },
  dismiss: { list: (n) => `These ${n} reports close as not a code bug, and their reporters are told:`, tick: (n) => `Close these ${n} reports` },
}

export interface PendingAction {
  action: PipelineAction
  fixIds: string[]
  /** Lined up with fixIds: the report each item belongs to ("Not a code bug" closes it). */
  reportIds?: Array<string | null>
  /** "12 PRs: their own CI is red", or the one PR's title. */
  target: string
}

interface Props {
  pending: PendingAction
  busy: boolean
  /** A bulk Close PR, Remove or Not a code bug: what each fix id is (the page looks it up from its groups). */
  closeList?: readonly CloseListItem[]
  /**
   * `note`: the close picker's "Anything to add?" (Close only). `opts.commentOnPr`: Close PR only,
   * off unless ticked: also post the reason on the pull request. `opts.foldedInto`: Close PR only,
   * the PR it was folded into (#42 or a link), recorded as folded, not rejected (ADR 0124).
   */
  onConfirm: (reason: string | undefined, note?: string, opts?: { commentOnPr: boolean; foldedInto?: string }) => void
  onCancel: () => void
}

export function PipelineActionDialog({ pending, busy, closeList, onConfirm, onCancel }: Props) {
  const meta = ACTION_META[pending.action]
  const isDismiss = pending.action === 'dismiss'
  // "It is fixed: close" asks how it was fixed, kept as a team note on each report (ADR 0104).
  const isFixed = pending.action === 'mark_fixed'
  const [reason, setReason] = useState(isDismiss ? 'wont_fix' : '')
  const [note, setNote] = useState('')
  const isClosePr = pending.action === 'close'
  const [commentOnPr, setCommentOnPr] = useState(false)
  const [foldedInto, setFoldedInto] = useState('')
  const foldedBad = foldedInto.trim() !== '' && !FOLDED_INTO_RE.test(foldedInto.trim())
  const n = pending.fixIds.length
  const tooShort = meta.needsReason && reason.trim().length < 3
  // Closing several PRs, taking several out of the queue or closing several reports needs its own
  // tick, after the list of what it changes.
  const bulkWords = n > 1 ? BULK_WORDS[pending.action] : undefined
  const bulkClose = bulkWords != null
  const [closeAll, setCloseAll] = useState(false)
  const listed = bulkClose ? pending.fixIds.map((id) => closeList?.find((c) => c.id === id) ?? null) : []
  return (
    <ConfirmDialog confirmKind={ACTION_KIND[pending.action]}
      title={`${meta.label}${n > 1 ? ` · ${n} ${isDismiss || pending.action === 'mark_fixed' || pending.action === 'requeue' ? 'reports' : 'PRs'}` : ''}`}
      body={meta.confirm}
      details={<span className="font-medium text-fg">{pending.target}</span>}
      confirmLabel={meta.label}
      tone={meta.variant === 'danger' ? 'danger' : 'default'}
      loading={busy}
      confirmDisabled={tooShort || (bulkClose && !closeAll) || foldedBad}
      onConfirm={() => onConfirm(meta.needsReason || isDismiss || isFixed ? reason.trim() || undefined : undefined, isDismiss ? note.trim() || undefined : undefined, ...(isClosePr ? [{ commentOnPr, ...(foldedInto.trim() ? { foldedInto: foldedInto.trim() } : {}) }] : []))}
      onCancel={onCancel}
    >
      {isDismiss && <CloseReasonSelect value={reason} onChange={setReason} count={n} note={note} onNoteChange={setNote} />}
      {isFixed && <FixedHowField value={reason} onChange={setReason} count={n} />}
      {meta.needsReason && (
        <Textarea
          label="Why? Kept as a team note on each report."
          id="pipeline-action-reason"
          rows={2}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="For example: fixed by hand in #44"
          data-testid="pipeline-action-reason"
        />
      )}
      {bulkClose && (
        <div className="space-y-1">
          <p className="text-xs font-semibold text-fg-secondary">{bulkWords.list(n)}</p>
          <ul className="max-h-48 space-y-1 overflow-y-auto text-2xs" data-testid="pipeline-close-list">
            {listed.map((c, i) => (
              <li key={pending.fixIds[i]} className="wrap-break-word">
                {c ? (
                  <>
                    <span className="text-fg-muted">{c.app ?? 'an app'}</span>
                    {' · '}
                    <span className="text-fg">{c.title}</span>
                    {c.prUrl && (
                      <>
                        {' · '}
                        <a href={c.prUrl} target="_blank" rel="noreferrer" className="text-accent-foreground hover:text-accent underline underline-offset-2">
                          {c.prNumber != null ? `#${c.prNumber}` : 'pull request'}
                        </a>
                      </>
                    )}
                  </>
                ) : (
                  <span className="text-fg-muted">An item this page no longer lists (fix {pending.fixIds[i]!.slice(0, 8)})</span>
                )}
              </li>
            ))}
          </ul>
          <Checkbox label={bulkWords.tick(n)} checked={closeAll} onChange={setCloseAll} />
        </div>
      )}
      {isClosePr && (
        <Input
          label="Folded into another pull request? (optional)"
          id="pipeline-action-folded-into"
          value={foldedInto}
          onChange={(e) => setFoldedInto(e.target.value)}
          placeholder="#42 or its link"
          error={foldedBad ? 'A pull request number (#42) or its GitHub link.' : undefined}
          data-testid="pipeline-action-folded-into"
        />
      )}
      {isClosePr && (
        <Checkbox
          label={n > 1 ? 'Also post the reason on each pull request (anyone who can see the repo reads it)' : 'Also post the reason on the pull request (anyone who can see the repo reads it)'}
          checked={commentOnPr}
          onChange={setCommentOnPr}
        />
      )}
    </ConfirmDialog>
  )
}
