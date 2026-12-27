// mushi-ui: intentional overlay — not Modal/Drawer (reason: inline confirm popover anchored to merge trigger; preserves triage table context)
/**
 * Confirm popover for merging a Mushi draft PR from the console.
 * Mirrors DispatchFixPreflight — user stays in control, nothing auto-merges.
 *
 * Shows the AI review of the PR (ADR 0030) before the merge button: a
 * "fix first" lists its findings, a "hold" needs "Merge anyway" ticked
 * (the server refuses a hold without `override: true`), and a PR with no
 * review says "Not reviewed".
 *
 * The server runs every merge gate on the PR's head (ADR 0088): a finished
 * review of that commit, CI that passed, no weakened tests. When it refuses,
 * the popover lists each gate; an owner or admin can merge anyway with a
 * reason, anyone else is told who can.
 *
 * ADR 0132: a high-risk change (sign-in, payments, permissions, secrets, a
 * migration, deleting data) merges only after a person read its diff. Until
 * the server says one did, the merge button waits and one line offers the
 * diff; a minute with it open counts, and so does a review on GitHub. Opening
 * the dialog sends any open view of this fix first, so reading the fix's
 * detail already counts. No override: an owner's reason is not a read.
 *
 * R4-2 (the lead's decision, on the owner's delegation, 2026-12-10): a merge that needs a read
 * (diff_read.required) and Merge anyway go through "Verify it's you" (a fresh check)
 * before the merge is sent; a PERSON_PROOF_REQUIRED answer opens it too and sends again. Any
 * other merge goes without it and is recorded as not verified.
 */

import { useCallback, useEffect, useId, useRef, useState, type SyntheticEvent } from 'react'
import { mergeFixAttempt, mergeProofView, type MergeMethod } from '../../lib/mergeFix'
import { withPersonProof } from '../../lib/personProof'
import { inModalDialog, useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { fetchFixReview, rerunFixReview, reviewBlocksMerge, type FixReview } from '../../lib/fixReview'
import { usePhone } from '../../lib/phone'
import { useFollowRun } from '../../lib/useFollowRun'
import { Modal } from '../Modal'
import { Btn, Checkbox, Input } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import { FixDiffReader } from './FixDiffReader'
import { diffAreaWords, diffReadBlocksMerge, fetchDiffRead, type DiffReadView } from '../../lib/diffRead'
import { flushFixViews } from '../../lib/fixViewAttention'
import { CHIP_TONE } from '../../lib/chipTone'
import { FixCiFeedback } from './FixCiFeedback'
import { FixReviewSummary } from './FixReviewSummary'
import { FixGateChecklist } from './FixGateChecklist'
import { MergeGateRefusal } from './MergeGateRefusal'
import type { MergeRefusal } from '../../lib/mergeGates'
import { CLOUD_FIX_AGENTS } from '../../lib/fixVerification'
import type { CiInfraVerdict } from '../../lib/ciTypes'
import { HelpNote } from '../ui/HelpNote'
import { Sign } from '../signal/Sign'

/** The server gives a review up after this long (fix-review.ts REVIEW_RUN_STALE_MS). */
const REVIEW_LIMIT_MS = 15 * 60_000

interface Props {
  fixId: string
  prUrl: string
  prNumber?: number | null
  summary?: string | null
  ciConclusion?: string | null
  ciStatus?: string | null
  ciUpdatedAt?: string | null
  ciInfra?: CiInfraVerdict | null
  projectId?: string | null
  /** GitHub's PR state: the dialog says "draft" only for a draft (report 9831ade8). */
  prState?: string | null
  /** Who opened the PR. Mushi's merge checks run on cloud agents' PRs only. */
  agent?: string | null
  busy?: boolean
  onMerged?: (reportStatus: string | null) => void
  /** Compact label for tight layouts (FixCard). */
  compact?: boolean
  /** GitHub's mergeable_state ('dirty' = conflicts with the base, F4) and the base branch. */
  mergeableState?: string | null
  baseRef?: string | null
  /** At the foot of a phone (BugStateBar): the one main step there. */
  atFoot?: boolean
}

export function MergeFixPreflight({
  fixId,
  prUrl,
  prNumber,
  summary,
  ciConclusion,
  ciStatus,
  ciUpdatedAt,
  ciInfra,
  projectId,
  prState,
  agent,
  busy = false,
  onMerged,
  compact = false,
  mergeableState = null,
  baseRef = null,
  atFoot = false,
}: Props) {
  const phone = usePhone()
  const [open, setOpen] = useState(false)
  const [merging, setMerging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [liveCiConclusion, setLiveCiConclusion] = useState(ciConclusion ?? null)
  const [review, setReview] = useState<FixReview | null>(null)
  const [reviewLoading, setReviewLoading] = useState(false)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [rerunning, setRerunning] = useState(false)
  /** The server kept the stored review of this commit (P2-14); a person may still force a new one. */
  const [reusedNote, setReusedNote] = useState<string | null>(null)
  const [overrideHold, setOverrideHold] = useState(false)
  const [overrideReason, setOverrideReason] = useState('')
  const [refusal, setRefusal] = useState<MergeRefusal | null>(null)
  const [diffRead, setDiffRead] = useState<DiffReadView | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const popoverId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const proof = useVerifyItsYou()

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as Node | null
      if (!t) return
      if (popoverRef.current?.contains(t)) return
      if (triggerRef.current?.contains(t)) return
      // "Verify it's you" opens over the popover: a click in it must not close the merge.
      if (inModalDialog(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const loadReview = useCallback(async () => {
    setReviewLoading(true)
    // A view of this fix that is still open (its detail panel) counts as a read once sent (ADR 0132).
    await flushFixViews(fixId)
    const res = await fetchFixReview(fixId)
    setReviewLoading(false)
    if (res.ok) {
      setReview(res.review)
      setDiffRead(res.diffRead)
      setReviewError(null)
    } else {
      setReviewError(res.error)
    }
  }, [fixId])

  useEffect(() => {
    if (!open) return
    setOverrideHold(false)
    setOverrideReason('')
    setRefusal(null)
    setReusedNote(null)
    setDiffOpen(false)
    void loadReview()
  }, [open, loadReview])

  // A queued or running review is read again until its verdict is in, however it was started.
  const readReview = useCallback(async () => {
    const res = await fetchFixReview(fixId)
    if (!res.ok) return
    setReview(res.review)
    setDiffRead(res.diffRead)
  }, [fixId])
  const reviewRunning = review != null && (review.state === 'queued' || review.rerunning === true)
  const { state: followed, start: followReview, clear: stopFollowing } = useFollowRun({ mark: review ? (reviewRunning ? 'running' : 'ended') : undefined, read: () => void readReview(), limitMs: REVIEW_LIMIT_MS })
  useEffect(() => {
    if (open && reviewRunning) followReview('running')
    else if (!open) stopFollowing()
  }, [open, reviewRunning, followReview, stopFollowing])

  // The diff was open for a minute: ask the server again whether that counts.
  const reloadDiffRead = useCallback(() => {
    void fetchDiffRead(fixId).then((d) => {
      if (d) setDiffRead(d)
    })
  }, [fixId])
  const diffBlocks = diffReadBlocksMerge(diffRead)

  const handleRerun = async (force = false) => {
    setRerunning(true)
    const res = await rerunFixReview(fixId, { force })
    setRerunning(false)
    if (res.ok) {
      setReview(res.review)
      setReusedNote(res.reused)
      setReviewError(null)
      // Asked again after no answer came: the clock starts again.
      if (res.review.state === 'queued' || res.review.rerunning) followReview('running')
    } else {
      setReviewError(res.error)
    }
  }

  // A hold needs "Merge anyway" ticked AND a reason: the server refuses either missing.
  // Any "Merge anyway" needs a reason (the audit log keeps it).
  const holdBlocks =
    (reviewBlocksMerge(review) && (!overrideHold || !overrideReason.trim())) || (overrideHold && !overrideReason.trim())
  const reviewPending = review?.state === 'queued' && !review.verdict

  const ciFailed = liveCiConclusion === 'failure' || liveCiConclusion === 'cancelled' || liveCiConclusion === 'timed_out'
  // A PR that conflicts with its base never reads "CI passed" alone (F4).
  const conflicts = (mergeableState ?? '').toLowerCase() === 'dirty'
  const ciPassed = liveCiConclusion === 'success' && !conflicts

  const handleMerge = async (method: MergeMethod) => {
    setMerging(true)
    setError(null)
    // Merge anyway, and a change that needs a person's read, need the person's check first (R4-2).
    const needsProof = overrideHold || diffRead?.required === true
    const res = await withPersonProof(
      proof.ask,
      {
        title: overrideHold ? "Verify it's you: merge anyway" : "Verify it's you: merge a high-risk fix",
        action: overrideHold ? 'merge past the review' : 'merge a high-risk fix',
        items: [`Pull request${prNumber ? ` #${prNumber}` : ''}${summary ? `: ${summary}` : ''}`],
        gate: true,
      },
      async (withProof) =>
        mergeProofView(
          await mergeFixAttempt(fixId, method, {
            ...(overrideHold ? { override: true, overrideReason: overrideReason.trim() } : {}),
            ...(withProof ? { personProof: true } : {}),
          }),
        ),
      { upfront: needsProof },
    )
    setMerging(false)
    if (!res) return
    const result = res.out
    if (!result.ok) {
      setError(result.error ?? 'Merge failed')
      setRefusal(result.refusal && result.refusal.gates.length > 0 ? result.refusal : null)
      // A review finished while the popover was open: show it.
      if (result.code === 'REVIEW_HOLD') void loadReview()
      return
    }
    setOpen(false)
    onMerged?.(result.reportStatus ?? 'fixed')
  }

  const disabled = busy || merging

  const toggle = (e: SyntheticEvent) => {
    e.stopPropagation()
    if (disabled) return
    setOpen((v) => !v)
    setError(null)
  }

  const title = `${prState === 'draft' ? 'Merge draft PR' : 'Merge PR'}${prNumber ? ` #${prNumber}` : ''}`
  const checks = (
    <>
      {/* What the merge does stays one visible line; the details sit in the (i) (text walls round 3, regression fix). */}
      <HelpNote lead={<>Squash-merges via GitHub and closes the report as Merged.</>} className="text-2xs text-fg-secondary">
          Squash-merge into your default branch via GitHub. This closes the linked report as{' '}
          <span className="font-medium text-fg">Merged</span>, tells the reporter, and runs
          your connected integrations (Sentry resolve, Jira done, etc.).{' '}
          <span className="text-fg-faint">You confirm — nothing merges automatically.</span>
        </HelpNote>

      {summary && (
        <p className="mt-2 text-xs text-fg-secondary line-clamp-2" title={summary}>
          {summary}
        </p>
      )}

      <div className="mt-2">
        <FixReviewSummary
          review={review}
          loading={reviewLoading}
          error={reviewError}
          rerunning={rerunning}
          onRerun={() => void handleRerun()}
          reusedNote={reusedNote}
          onRerunAnyway={() => void handleRerun(true)}
          late={followed === 'late'}
        />
      </div>

      <div className="mt-2">
        {agent == null || CLOUD_FIX_AGENTS.has(agent) ? (
          <FixGateChecklist fixId={fixId} />
        ) : (
          <HelpNote data-testid="fix-gate-local">
            Merge checks: a fix from your own lane is checked by its AI review above and its CI. The extra gates run on cloud agents&apos; pull requests.
          </HelpNote>
        )}
      </div>

      {diffRead?.required && (
        <div className="mt-2" data-testid="diff-read-gate">
          <div className="flex flex-wrap items-center gap-1.5 text-2xs">
            <StatusWord state={diffBlocks ? 'needs_you' : 'ok'} />
            {diffBlocks ? (
              <Btn kind="open"
                type="button"
                size="sm"
                variant="ghost"
                aria-expanded={diffOpen}
                onClick={() => setDiffOpen((v) => !v)}
              >
                Open the diff to review
              </Btn>
            ) : (
              <span className="text-fg">{diffRead.via === 'github_review' ? 'Reviewed on GitHub.' : 'Diff read.'}</span>
            )}
            <span className="text-fg-muted">It touches {diffAreaWords(diffRead.areas)}.</span>
          </div>
          {diffBlocks && diffOpen && <FixDiffReader fixId={fixId} prUrl={prUrl} onRead={reloadDiffRead} />}
        </div>
      )}

      {reviewPending && (
        <p className={`mt-2 rounded-sm px-2 py-1.5 text-xs ${CHIP_TONE.warn}`}>
          The AI review is still running. Wait a few minutes for it; an owner or admin can merge anyway with a reason.
        </p>
      )}

      {reviewBlocksMerge(review) && !refusal && (
        <div className={`mt-2 rounded-sm px-2 py-1.5 text-2xs ${CHIP_TONE.danger}`}>
          {/* The warning before the merge stays on screen as one line (text walls round 3, regression fix). */}
          <div className="mb-1 flex flex-wrap items-center gap-1">
            <span>The review says hold: no merge until an owner or admin overrides it.</span>
            <HelpNote>
              Mushi Mushi will not merge this until an owner or admin overrides the hold. Fix the findings and re-run the
              review, or merge anyway if you have checked them yourself.
            </HelpNote>
          </div>
          <Checkbox label="Merge anyway (override the hold)" checked={overrideHold} onChange={setOverrideHold} />
          {overrideHold && (
            <div className="mt-1.5">
              <Input
                label="Why (kept in the audit log)"
                value={overrideReason}
                maxLength={500}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Checked the findings by hand"
              />
            </div>
          )}
        </div>
      )}

      {refusal && (
        <div className="mt-2">
          <MergeGateRefusal
            refusal={refusal}
            override={overrideHold}
            reason={overrideReason}
            onOverrideChange={setOverrideHold}
            onReasonChange={setOverrideReason}
          />
        </div>
      )}

      <div className="mt-2">
        <FixCiFeedback
          fixId={fixId}
          prUrl={prUrl}
          prNumber={prNumber}
          ciConclusion={liveCiConclusion}
          ciStatus={ciStatus}
          ciUpdatedAt={ciUpdatedAt}
          ciInfra={ciInfra}
          projectId={projectId}
          onRefresh={({ conclusion }) => setLiveCiConclusion(conclusion)}
          mergeableState={mergeableState}
          baseRef={baseRef}
        />
      </div>

      <ul className="mt-2 space-y-1 text-2xs text-fg-secondary">
        <li className="flex items-start gap-1">
          <span aria-hidden="true" className="text-fg-faint mt-0.5">→</span>
          <span>
            <a
              href={prUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              Review diff on GitHub
            </a>{' '}
            before merging.
          </span>
        </li>
        {ciPassed && (
          <li className="flex items-start gap-1 text-ok">
            <Sign char="✓" className="mt-0.5" />
            <span>CI passed.</span>
          </li>
        )}
        {conflicts && (
          <li className="flex items-start gap-1 text-danger" data-testid="merge-preflight-conflict">
            <span aria-hidden="true" className="mt-0.5">!</span>
            <span>Conflicts with {baseRef?.trim() || 'its base branch'}. GitHub cannot merge it until the branch is updated.</span>
          </li>
        )}
        {ciFailed && (
          <li className="flex items-start gap-1 text-warn">
            <span aria-hidden="true" className="mt-0.5">!</span>
            <span>
              CI is failing. Mushi Mushi will not merge until it passes; an owner or admin can merge
              anyway with a reason.
            </span>
          </li>
        )}
        {error?.includes('draft') && (
          <li className="flex items-start gap-1 text-warn">
            <span aria-hidden="true" className="mt-0.5">→</span>
            <span>
              Draft PRs are auto-marked ready on merge — if this persists, refresh the page
              or use &quot;View GitHub Actions log&quot; to confirm PR state on GitHub.
            </span>
          </li>
        )}
        {!liveCiConclusion && (
          <li className="flex items-start gap-1">
            <span aria-hidden="true" className="text-fg-faint mt-0.5">→</span>
            <span>CI status unknown — refresh above or review checks on the PR before merging.</span>
          </li>
        )}
      </ul>

      {error && !refusal && (
        <p className={`mt-2 rounded-sm px-2 py-1 text-xs ${CHIP_TONE.danger}`}>
          {error}
        </p>
      )}
    </>
  )
  const buttons = (
    <>
      <Btn kind="quiet"
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setOpen(false)}
        disabled={merging}
      >
        Cancel
      </Btn>
      <Btn kind="send" glyph="merge"
        type="button"
        size="sm"
        variant="success"
        onClick={() => void handleMerge('squash')}
        disabled={merging || holdBlocks || diffBlocks}
        loading={merging}
      >
        {merging ? 'Merging…' : overrideHold ? 'Merge anyway →' : 'Squash merge →'}
      </Btn>
    </>
  )

  return (
    <div className={atFoot ? 'flex min-w-0 flex-1 basis-32' : 'relative inline-flex'}>
      {proof.dialog}
      {atFoot ? (
        <Btn kind="send" glyph="merge" variant="primary" size="md" className="min-h-11 flex-1" aria-haspopup="dialog" aria-expanded={open} aria-controls={popoverId} loading={merging} disabled={disabled} onClick={toggle}>
          {merging ? 'Merging…' : 'Merge'}
        </Btn>
      ) : (
        <button
          type="button"
          ref={triggerRef}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={popoverId}
          onClick={toggle}
          disabled={disabled}
          // At least 40 px tall: a phone tap target (live walk 2026-12-01, N4).
          className={
            compact
              ? 'inline-flex min-h-10 items-center text-ok hover:text-ok font-medium underline-offset-2 hover:underline disabled:opacity-50 text-xs'
              : `inline-flex min-h-10 items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-sm hover:bg-ok-muted/40 disabled:opacity-50 disabled:cursor-wait ${CHIP_TONE.ok}`
          }
        >
          {merging ? 'Merging…' : compact ? 'Merge in console' : 'Merge PR in console →'}
        </button>
      )}

      {open && phone ? (
        // A sheet on the bottom edge: the popover would open past the edge of the screen.
        <Modal open onClose={() => setOpen(false)} title={title} dismissible={!merging} footer={buttons}>
          <div id={popoverId} onClick={(e) => e.stopPropagation()}>{checks}</div>
        </Modal>
      ) : open ? (
        <div
          id={popoverId}
          ref={popoverRef}
          role="dialog"
          aria-label="Merge pull request"
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full mt-1 z-30 w-80 sm:w-96 rounded-md border border-edge-subtle bg-surface-raised shadow-xl p-3 text-left"
        >
          <div className="text-xs font-medium text-fg mb-1">{title}</div>
          {checks}
          <div className="mt-3 flex items-center justify-end gap-2">{buttons}</div>
        </div>
      ) : null}
    </div>
  )
}
