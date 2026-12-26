/**
 * TesterSubmissionCard — reviewer UI for Mushi Bounties tester submissions.
 * Displayed on ReportDetailPage when report.tester_submission_id is set.
 * Lets the reviewer accept / mark informative / duplicate / spam a submission.
 */
import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useMayChangeReport } from '../../lib/reportWrite'
import { useToast } from '../../lib/toast'
import { plainApiError } from '../../lib/humanizeApiError'
import { Btn } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { ContainedBlock, SignalChip, InlineProof } from './ReportSurface'
import { IconRewards } from '../icons'

interface TesterSub {
  id: string
  /** Every value the tester_submissions CHECK allows (migration
   *  20260523002000); `triaged` and `withdrawn` crashed the card. */
  status: TesterSubStatus
  points_awarded: number
  tester_handle: string | null
  app_name: string | null
  reviewer_note: string | null
}

interface Props {
  submission: TesterSub
  onReviewed: () => void
  /** In the review queue: the row names the submission, its state and its tester, and the page says the rules once. */
  inQueue?: boolean
  /** In the queue only the first one's Accept is filled. */
  first?: boolean
}

/** What each grade gives, said once per page. */
export const GRADE_RULES = 'Accept: full bounty, +7 rep · Informative: half, +0 rep · Duplicate: none, +2 rep · Spam: none, −10 rep'

/** The state of a submission, coloured and named. */
export function TesterStatusChip({ status }: { status: string }) {
  const config = testerStatusConfig(status)
  return <SignalChip tone={config.tone}>{config.label}</SignalChip>
}

type TesterSubStatus = 'pending' | 'triaged' | 'accepted' | 'informative' | 'duplicate' | 'spam' | 'withdrawn'

const STATUS_CONFIG: Record<TesterSubStatus, { label: string; tone: 'neutral' | 'ok' | 'info' | 'danger' }> = {
  pending:     { label: 'Pending review', tone: 'neutral' },
  triaged:     { label: 'Triaged',        tone: 'info' },
  accepted:    { label: 'Accepted',     tone: 'ok' },
  informative: { label: 'Informative',   tone: 'info' },
  duplicate:   { label: 'Duplicate',     tone: 'neutral' },
  spam:        { label: 'Spam',           tone: 'danger' },
  withdrawn:   { label: 'Withdrawn',      tone: 'neutral' },
}

/** A status the card does not know still renders, by name. */
function testerStatusConfig(status: string): { label: string; tone: 'neutral' | 'ok' | 'info' | 'danger' } {
  return STATUS_CONFIG[status as TesterSubStatus] ?? { label: status, tone: 'neutral' }
}

type ReviewAction = 'accept' | 'informative' | 'duplicate' | 'spam'

const ACTIONS: Array<{ action: ReviewAction; label: string; description: string }> = [
  { action: 'accept',      label: 'Accept',        description: 'Full bounty awarded, +7 rep' },
  { action: 'informative', label: 'Informative',   description: '50% bounty, +0 rep' },
  { action: 'duplicate',   label: 'Duplicate',     description: 'No points, +2 rep' },
  { action: 'spam',        label: 'Spam',           description: 'No points, −10 rep' },
]

/** Accept is the page's one filled button, and in a queue only on the submission that comes first. */
const gradeVariant = (action: ReviewAction, first: boolean) => (action === 'accept' && first ? 'primary' : 'ghost')

const REVIEW_SUCCESS_LABEL: Record<ReviewAction, string> = {
  accept: 'accepted',
  informative: 'marked informative',
  duplicate: 'marked duplicate',
  spam: 'marked as spam',
}

/**
 * Pending submissions get every grade. A submission marked spam can still be
 * overridden (reports held by the old velocity cap were stored as spam with
 * no way to review them), so it offers every grade except spam again.
 */
function reviewActionsFor(status: TesterSub['status']): ReviewAction[] {
  if (status === 'pending') return ACTIONS.map((a) => a.action)
  if (status === 'spam') return ACTIONS.map((a) => a.action).filter((a) => a !== 'spam')
  return []
}

export function TesterSubmissionCard({ submission, onReviewed, inQueue = false, first = !inQueue }: Props) {
  const toast = useToast()
  const mayChange = useMayChangeReport()
  const [reviewing, setReviewing] = useState<ReviewAction | null>(null)
  const [note, setNote] = useState(submission.reviewer_note ?? '')
  const [showNoteInput, setShowNoteInput] = useState(false)
  const [confirmSpam, setConfirmSpam] = useState(false)
  const available = reviewActionsFor(submission.status)
  const canReview = mayChange && available.length > 0

  const handleReview = async (action: ReviewAction) => {
    setReviewing(action)
    try {
      const res = await apiFetch(`/v1/admin/tester-submissions/${submission.id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: note || undefined }),
      })
      if (!res.ok) {
        if (res.error?.code === 'forbidden') {
          toast.error('You do not have permission to review this submission.')
        } else {
          toast.error(plainApiError(res.error, 'Could not save this grade. Try again.'))
        }
        return
      }
      toast.success(`Submission ${REVIEW_SUCCESS_LABEL[action]}`)
      onReviewed()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Review action failed')
    } finally {
      setReviewing(null)
    }
  }

  return (
    <section className={inQueue ? 'contents' : 'space-y-3'}>
      {!inQueue && (
      <>
      <div className="flex items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-fg">
          <IconRewards className="size-3.5 shrink-0" />
          Mushi Mushi Bounties Submission
        </h3>
        <TesterStatusChip status={submission.status} />
      </div>

      <ContainedBlock tone="muted" className="space-y-2">
        {submission.tester_handle && (
          <div className="flex items-center gap-2">
            <InlineProof>Tester</InlineProof>
            <span className="text-xs font-medium">{submission.tester_handle}</span>
          </div>
        )}
        {submission.app_name && (
          <div className="flex items-center gap-2">
            <InlineProof>App</InlineProof>
            <span className="text-xs font-medium">{submission.app_name}</span>
          </div>
        )}
        {submission.status !== 'pending' && (
          <div className="flex items-center gap-2">
            <InlineProof>Points</InlineProof>
            <span className="text-xs font-medium">
              {submission.points_awarded.toLocaleString()} mushi-points
            </span>
          </div>
        )}
        {submission.reviewer_note && (
          <div>
            <InlineProof>Reviewer note</InlineProof>
            <p className="text-xs text-fg-secondary mt-0.5">{submission.reviewer_note}</p>
          </div>
        )}
      </ContainedBlock>
      </>
      )}

      {canReview && (
        <div className="space-y-2">
          {(!inQueue || submission.status === 'spam') && (
          <p className="text-xs text-fg-secondary">
            {submission.status === 'spam'
              ? 'Marked as spam. If that was wrong, grade it again: points and reputation are credited immediately.'
              : 'Grade this submission. Points and reputation are credited immediately.'}
          </p>
          )}

          {showNoteInput && (
            <textarea
              placeholder="Optional note to the tester…"
              rows={2}
              value={note}
              onChange={e => setNote(e.target.value)}
              className="w-full rounded-md border border-edge bg-surface-root px-3 py-2 text-xs placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 resize-none"
            />
          )}

          <div className="flex flex-wrap gap-2">
            {ACTIONS.filter(({ action }) => available.includes(action)).map(({ action, label, description }) => (
              <Btn kind={action === 'spam' ? 'destructive' : action === 'duplicate' ? 'save' : 'send'} glyph={action === 'accept' || action === 'informative' ? 'pay' : undefined}
                key={action}
                size="sm"
                variant={gradeVariant(action, first)}
                disabled={!!reviewing}
                // Spam takes 10 reputation from the tester: confirm first.
                onClick={() => (action === 'spam' ? setConfirmSpam(true) : handleReview(action))}
                title={description}
              >
                {reviewing === action ? '…' : label}
              </Btn>
            ))}
            <button
              type="button"
              className="px-1 text-xs text-fg-secondary underline-offset-2 hover:text-fg hover:underline motion-safe:transition-opacity"
              onClick={() => setShowNoteInput(v => !v)}
            >
              {showNoteInput ? 'Hide note' : 'Add note'}
            </button>
          </div>

          {!inQueue && <p className="text-xs text-fg-secondary">{GRADE_RULES}</p>}
        </div>
      )}

      {confirmSpam && (
        <ConfirmDialog confirmKind="destructive"
          title="Mark this submission as spam?"
          body={`${submission.tester_handle ?? 'The tester'} gets no points and loses 10 reputation. Use Duplicate or Informative if the report was made in good faith.`}
          confirmLabel="Mark as spam"
          tone="danger"
          loading={reviewing === 'spam'}
          onCancel={() => setConfirmSpam(false)}
          onConfirm={async () => {
            await handleReview('spam')
            setConfirmSpam(false)
          }}
        />
      )}
    </section>
  )
}
