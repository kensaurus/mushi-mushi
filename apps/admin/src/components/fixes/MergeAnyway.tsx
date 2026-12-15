/**
 * FILE: apps/admin/src/components/fixes/MergeAnyway.tsx
 * PURPOSE: "Merge anyway" on a fix the AI review held or asked to change (D22, lead 2026-12-10;
 *          report eac8064d, PR #1448). The page turned Merge off ("the review asked for changes")
 *          and, after two review rounds, the automatic changes too, so a person who had read the fix
 *          could only accept it on GitHub. Now the person merges it here, with a one-line reason.
 *
 *          It goes through the normal gated merge (POST /v1/admin/fixes/:id/merge with override and
 *          overrideReason): a console session only, an owner or admin, audited, and recorded on the
 *          person's merge decision as merge_over_review with the reason. A high-risk change still
 *          needs the person to have read its diff (ADR 0132): when they have not, this opens the
 *          diff here first and says why, and Merge anyway turns on once the read counts.
 *
 *          R4-2 (the lead's decision, on the owner's delegation, 2026-12-10): Merge anyway is a
 *          person's decision, so it goes through "Verify it's you" (a fresh check) first,
 *          with no way past it; an agent driving the owner's browser cannot pass it.
 */

import { useEffect, useState } from 'react'
import { Btn, Input } from '../ui'
import { FixDiffReader } from './FixDiffReader'
import { diffAreaWords, diffReadBlocksMerge, fetchDiffRead, type DiffReadView } from '../../lib/diffRead'
import { flushFixViews } from '../../lib/fixViewAttention'
import { mergeFixAttempt, mergeProofView } from '../../lib/mergeFix'
import { withPersonProof } from '../../lib/personProof'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'

const REASON_MIN = 3
const REASON_MAX = 300

interface Props {
  fixId: string
  prUrl: string
  /** What the "Verify it's you" dialog lists ("Fix #1414: Sign-in loops"); the pull request's link otherwise. */
  label?: string
  /** The report's status after the merge (fixed when it closed). */
  onMerged?: (reportStatus: string | null) => void
}

export function MergeAnyway({ fixId, prUrl, label, onMerged }: Props) {
  const proof = useVerifyItsYou()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [diffRead, setDiffRead] = useState<DiffReadView | null>(null)
  /** The server said the diff was not read (its words), so the diff stays open here. */
  const [mustRead, setMustRead] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let live = true
    void fetchDiffRead(fixId).then((d) => {
      if (live) setDiffRead(d)
    })
    return () => {
      live = false
    }
  }, [open, fixId])

  const unread = diffReadBlocksMerge(diffRead) || mustRead !== null
  const trimmed = reason.trim()

  const merge = async () => {
    setBusy(true)
    setError(null)
    await flushFixViews(fixId)
    const res = await withPersonProof(
      proof.ask,
      { title: "Verify it's you: merge anyway", action: 'merge past the review', items: [label ?? prUrl], gate: true },
      async (withProof) => mergeProofView(await mergeFixAttempt(fixId, 'squash', { override: true, overrideReason: trimmed, personProof: withProof })),
    )
    setBusy(false)
    if (!res) return
    const out = res.out
    if (out.ok) {
      setOpen(false)
      onMerged?.(out.reportStatus ?? null)
      return
    }
    if (out.code === 'DIFF_NOT_READ' || out.code === 'DIFF_READ_UNAVAILABLE') {
      setMustRead(out.error ?? 'Read the diff before merging this change.')
      return
    }
    setError(out.error ?? 'It did not merge.')
  }

  if (!open) {
    return (
      <>
        {proof.dialog}
        <Btn kind="send" glyph="merge" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid="fix-merge-anyway">
          Merge anyway
        </Btn>
      </>
    )
  }
  const why = mustRead ?? (diffRead?.required && !diffRead.read ? `Read the diff first: it touches ${diffAreaWords(diffRead.areas)}.` : null)
  return (
    <div className="flex w-full max-w-2xl flex-col gap-1.5" data-testid="fix-merge-anyway-form">
      {proof.dialog}
      {/* A warning before the merge and its steps: one visible line (text walls round 3, regression fix). */}
      <p className="text-2xs text-fg-secondary">
        You merge past the AI review. Give a one-line reason (kept with the merge), then verify it&apos;s you.
      </p>
      {unread && why ? (
        <>
          <p className="text-xs font-medium text-danger" role="status" data-testid="fix-merge-anyway-read-first">
            {why} A minute on it here counts, or a review on GitHub. Merge anyway turns on after that.
          </p>
          <FixDiffReader
            fixId={fixId}
            prUrl={prUrl}
            onRead={() => {
              setMustRead(null)
              void fetchDiffRead(fixId).then(setDiffRead)
            }}
          />
        </>
      ) : null}
      <Input
        label="Why you merge it anyway"
        value={reason}
        maxLength={REASON_MAX}
        onChange={(e) => setReason(e.currentTarget.value)}
        placeholder="For example: I read the diff; the review's point is about a comment."
        data-testid="fix-merge-anyway-reason"
      />
      {error ? (
        <p className="text-xs text-danger" role="alert" data-testid="fix-merge-anyway-error">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Btn kind="send" glyph="merge" size="sm" loading={busy} disabled={trimmed.length < REASON_MIN || unread} onClick={() => void merge()} data-testid="fix-merge-anyway-confirm">
          Merge anyway
        </Btn>
        <Btn kind="quiet" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </Btn>
      </div>
    </div>
  )
}
