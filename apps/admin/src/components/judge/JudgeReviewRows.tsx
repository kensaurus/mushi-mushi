/**
 * FILE: apps/admin/src/components/judge/JudgeReviewRows.tsx
 * PURPOSE: Disagreements as a review queue (console UX overhaul, 2026-11-19): one compact row per
 *          report, its grade labeled ("Grade 49%"), the diagnosis and the grader named on the
 *          fields they differ on, the grader's reason in one line, and the decision in the
 *          same row: "Accept grader's view" / "Keep diagnosis" (lib/judgeReview.ts), or
 *          "Open report" when the server can't offer them. A reviewed row turns into a ✓ pill.
 *          R4-2: both go through "Verify it's you" first; one saved without it shows
 *          "Kept (not verified)" and keeps its buttons (lib/judgeReview.ts).
 *          Used by Overview ("Worst disagreements") and Evaluations → Disagreements only.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { BarCell } from '../signal/BarCell'
import { StatusPill } from '../signal/StatusMark'
import { apiFetch } from '../../lib/supabase'
import { apiErrorText } from '../../lib/apiErrorText'
import { useToast } from '../../lib/toast'
import { LINK_ACCENT } from '../../lib/chipTone'
import { disagreementPositions, firstSentence, patchWords, reviewBody, type ReviewChoice, type ReviewRowFields } from '../../lib/judgeReview'
import { withPersonProof } from '../../lib/personProof'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'

export interface ReviewRow extends ReviewRowFields {
  id: string
  report_id: string
  judge_score: number | null
  report_summary: string | null
}

const CONFIRMS =
  'Confirms the category as a person: a reporter feature request may then go to auto-fix.'

/** @internal Exported for tests. Rows the server has not seen reviewed first, in their order. */
export function unreviewedFirst<T extends { reviewed?: boolean }>(rows: readonly T[]): T[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => Number(Boolean(a.r.reviewed)) - Number(Boolean(b.r.reviewed)) || a.i - b.i)
    .map((x) => x.r)
}

export function JudgeReviewRows({
  rows,
  canEdit,
  onChanged,
  'data-testid': testId = 'judge-review-rows',
}: {
  rows: readonly ReviewRow[]
  canEdit: boolean
  /** Reload the list and the counts after a decision. */
  onChanged: () => void
  'data-testid'?: string
}) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  // Rows decided this visit show their ✓ at once, before the reload lands.
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set())
  // Saved this visit without the check: shown as not verified, never as reviewed.
  const [unverified, setUnverified] = useState<ReadonlySet<string>>(() => new Set())
  const proof = useVerifyItsYou()

  async function decide(row: ReviewRow, choice: ReviewChoice) {
    const body = reviewBody(row, choice)
    if (!body) return
    setBusy(`${row.id}:${choice}`)
    try {
      // Whether the last send carried the proof (set inside the send, read after it).
      const sent = { proof: false }
      const res = await withPersonProof(
        proof.ask,
        {
          title: choice === 'accept' ? "Verify it's you: accept the grader's view" : "Verify it's you: keep the diagnosis",
          action: 'review the grader',
          items: [row.report_summary?.trim() || 'Untitled report'],
          gate: false,
        },
        (withProof) => {
          sent.proof = withProof
          return apiFetch(`/v1/admin/reports/${row.report_id}`, { method: 'PATCH', body: JSON.stringify({ ...body, ...(withProof ? { personProof: true } : {}) }) })
        },
      )
      if (!res) return
      if (!res.ok) {
        toast.error(choice === 'accept' ? "Could not apply the grader's view" : 'Could not keep the diagnosis', apiErrorText(res.error, 'Try again in a moment.'))
        return
      }
      if (sent.proof) {
        setDone((prev) => new Set(prev).add(row.id))
        toast.success(choice === 'accept' ? "Applied the grader's view" : 'Kept the diagnosis')
      } else {
        setUnverified((prev) => new Set(prev).add(row.id))
        toast.info(choice === 'accept' ? "Applied the grader's view, not counted as reviewed" : 'Kept the diagnosis, not counted as reviewed', 'You did not verify it was you.')
      }
      onChanged()
    } catch {
      toast.error('Could not save', 'Check your connection and try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <ol className="list-none divide-y divide-edge-subtle p-0" data-testid={testId}>
      {proof.dialog}
      {/* Rows still waiting for a decision first; a row decided this visit stays put until the reload. */}
      {unreviewedFirst(rows).map((r) => {
        const reviewed = r.reviewed || done.has(r.id)
        const notVerified = !reviewed && (r.reviewed_unverified === true || unverified.has(r.id))
        const accept = reviewed ? null : reviewBody(r, 'accept')
        const keep = reviewed ? null : reviewBody(r, 'keep')
        // Whoever accepts or keeps a grade reads the whole reason: never a sentence cut at 280 characters.
        const first = firstSentence(r.judge_reasoning)
        const reason = first?.endsWith('…') ? (r.judge_reasoning?.trim() ?? first) : first
        const grade = r.judge_score != null ? Math.round(r.judge_score * 100) : null
        const changes = patchWords(r.grader_patch)
        const positions = disagreementPositions(r)
        return (
          <li key={r.id} className="flex min-w-0 flex-col gap-1 py-1.5 sm:flex-row sm:items-center sm:gap-3" data-testid="judge-review-row" data-reviewed={reviewed || undefined}>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2 max-sm:items-start">
                <Link to={`/reports/${r.report_id}`} className={`min-w-0 text-sm font-semibold max-sm:py-3 max-sm:break-words sm:truncate ${LINK_ACCENT}`} title={r.report_summary ?? undefined}>
                  {r.report_summary?.trim() || 'Untitled report'}
                </Link>
                {grade != null ? (
                  // A disagreement can still earn a high grade, so the bar is neutral, not red.
                  // The number is a grade: a bare "49%" does not say so.
                  <BarCell value={grade} max={100} text={`Grade ${grade}%`} widthClass="w-12" className="shrink-0 max-sm:py-3" />
                ) : null}
              </div>
              {positions ? (
                <p className="text-sm text-fg" data-testid="judge-review-positions">
                  {positions}
                </p>
              ) : null}
              {reason ? (
                <p className="text-sm text-fg-secondary max-sm:break-words sm:line-clamp-2" title={r.judge_reasoning ?? undefined} data-testid="judge-review-reason">
                  {reason}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1">
              {reviewed ? (
                <StatusPill status="passed" label="Reviewed" />
              ) : (
                <>
                  {notVerified ? (
                    <span className="text-2xs font-medium text-fg-secondary" data-testid="judge-review-unverified">
                      Kept (not verified)
                    </span>
                  ) : null}
                  {accept ? (
                    <Btn kind="save"
                      size="sm"
                      variant="ghost"
                      loading={busy === `${r.id}:accept`}
                      disabled={!canEdit || busy !== null}
                      title={canEdit ? `${changes}. ${CONFIRMS}` : 'Viewers can read grades but cannot change reports.'}
                      onClick={() => void decide(r, 'accept')}
                    >
                      Accept grader&apos;s view
                    </Btn>
                  ) : null}
                  {keep ? (
                    <Btn kind="save"
                      size="sm"
                      variant="ghost"
                      loading={busy === `${r.id}:keep`}
                      disabled={!canEdit || busy !== null}
                      title={canEdit ? `Keep the current diagnosis. ${CONFIRMS}` : 'Viewers can read grades but cannot change reports.'}
                      onClick={() => void decide(r, 'keep')}
                    >
                      Keep diagnosis
                    </Btn>
                  ) : null}
                  {!accept && !keep ? (
                    <Btn kind="open" size="sm" variant="ghost" to={`/reports/${r.report_id}`}>
                      Open report
                    </Btn>
                  ) : null}
                </>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
