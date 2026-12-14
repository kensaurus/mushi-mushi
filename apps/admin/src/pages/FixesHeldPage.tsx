/**
 * FILE: apps/admin/src/pages/FixesHeldPage.tsx
 * PURPOSE: Fixes, "Shipped past a hold" (review r3 P0-2; D22 as changed by the lead, on the
 *          owner's delegation, 2026-12-10). In 31 days 202 fixes the AI review held shipped
 *          inside batch pull requests with no person deciding; 49 touched a high-risk path.
 *          This view lists the last 30 days of them, high-risk first, each with its diff, the AI
 *          review's summary and two decisions: "I read it: fine" or "Needs a fix" (reopens the
 *          bug with the note). The Mushi check's "Decide it here" link opens one fix first
 *          (`?held=<attemptId>`), even before its batch merges.
 *
 *          One list split by hairlines (ADR 0099), no card per row; plain words (ADR 0084).
 *
 *          Since the owner's North Star UI spec (2026-12-14, §3.4) this is the top-level Sign-offs
 *          page (/sign-offs; `/fixes?view=holds` opens it): the fixes that came back after
 *          shipping first, then the high-risk ones, then the rest (lib/signOffs.ts signOffOrder),
 *          with "N of M high risk read" and how long the rest take to read (G9).
 *
 *          R4-2 (the lead's decision, on the owner's delegation, 2026-12-10): "fine" goes through
 *          "Verify it's you" (a fresh check) with no way past it; "needs a fix" offers
 *          "Save without verifying" (saved, not counted as the person's). Ticking rows and
 *          "I read them: fine" decides many with one check; the dialog lists each fix first.
 */

import { NoAppState } from '../components/NoAppState'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePageData } from '../lib/usePageData'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Btn, Checkbox, SegmentedControl, Textarea } from '../components/ui'
import { StatusWord } from '../components/ui/StatusWord'
import { PageLoadError } from '../components/PageLoadError'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { reportDetailPath } from '../lib/reportUrl'
import { relativeTime } from '../lib/setupGuideSteps'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import { withPersonProof } from '../lib/personProof'
import { renderInlineCode } from '../components/qa-coverage/QaProviderGuideCard'
import { usePageCopy } from '../lib/copy'
import { signOffOrder, signOffProgress } from '../lib/signOffs'
import { publishSignOffCounts } from '../lib/useSignOffCounts'
import {
  batchOutcomeWords,
  decideHeldBatchRequest,
  decideHeldFixRequest,
  decideResultOf,
  HELD_BATCH_MAX,
  HELD_SCOPE,
  heldCountsLine,
  heldItemWords,
  heldPersonWords,
  heldRowState,
  heldRowsShown,
  heldShipLine,
  riskLine,
  verdictWords,
  type HeldFilter,
  type HeldFixesData,
  type HeldFixRow,
} from '../lib/heldFixes'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function FixesHeldPage() {
  const projectId = useActiveProjectId()
  const [params] = useSearchParams()
  const heldParam = params.get('held') ?? ''
  const focus = UUID_RE.test(heldParam) ? heldParam : null
  const { data, loading, error, reload } = usePageData<HeldFixesData>(
    projectId ? `/v1/admin/projects/${projectId}/held-fixes${focus ? `?held=${focus}` : ''}` : null,
  )
  const [filter, setFilter] = useState<HeldFilter>('unread')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchMessage, setBatchMessage] = useState<string | null>(null)
  const proof = useVerifyItsYou()
  const copy = usePageCopy('/sign-offs')
  // The sidebar's Sign-offs count follows what this page read (lib/useSignOffCounts.ts).
  const readCounts = data?.counts ?? null
  useEffect(() => {
    if (projectId && readCounts) publishSignOffCounts(projectId, readCounts)
  }, [projectId, readCounts])

  if (!projectId) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        <PageHeaderBar title={copy?.title ?? 'Sign-offs'} />
        <NoAppState purpose="see the held fixes that shipped" />
      </div>
    )
  }
  if (loading && !data) return <TableSkeleton rows={5} columns={3} label="Loading held fixes" />
  if (error) return <PageLoadError error={error} resource="the held fixes" onRetry={reload} />

  // Came back first, then high risk, then the rest (spec §3.4); the fix a link opened stays first.
  const rows = data ? signOffOrder(heldRowsShown(data.rows, filter, focus), focus) : []
  // An answer without counts (an older server) is not "0 shipped" (review r7 S1): it says so.
  const counts = data?.counts ?? null
  // Only undecided rows still on screen can be ticked.
  const picked = rows.filter((r) => r.person === null && selected.has(r.attemptId)).slice(0, HELD_BATCH_MAX)
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const decidePicked = async () => {
    if (picked.length === 0 || batchBusy) return
    setBatchBusy(true)
    setBatchMessage(null)
    const ids = picked.map((r) => r.attemptId)
    const res = await withPersonProof(
      proof.ask,
      {
        title: picked.length === 1 ? "Verify it's you: 1 held fix is fine" : `Verify it's you: ${picked.length} held fixes are fine`,
        action: 'decide held fixes',
        items: picked.map(heldItemWords),
        gate: true,
      },
      (withProof) => decideHeldBatchRequest(projectId, ids, withProof),
    )
    setBatchBusy(false)
    if (!res) return
    if (!res.ok) {
      setBatchMessage(res.error?.message ?? 'The decisions were not saved.')
      return
    }
    setBatchMessage(batchOutcomeWords(res.data?.results ?? []))
    setSelected(new Set())
    reload()
  }
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-fixes-held">
      <PageHeaderBar
        title={copy?.title ?? 'Sign-offs'}
        purpose={copy?.description ?? 'Fixes the AI review held that shipped with nobody deciding. Read the riskiest first.'}
        contextChip={null}
        helpTitle={copy?.help?.title ?? 'About Sign-offs'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'When the AI review says hold or fix first, a person decides whether the fix ships. These fixes shipped inside a batch before anyone did.'}
        helpUseCases={copy?.help?.useCases ?? ['Read a held fix that already shipped', 'Reopen a bug whose fix needs more work']}
        helpHowToUse={copy?.help?.howToUse ?? 'Open the diff and read it. Then choose I read it: fine, or Needs a fix with a note. Needs a fix reopens the bug.'}
      />
      <section aria-label="Held fixes" className="layout-section" data-testid="fixes-held">
        <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold text-fg">
            Last {data?.days ?? 30} days
          </h2>
          <span className="text-xs tabular-nums text-fg-secondary" data-testid="fixes-held-counts">
            {counts
              ? heldCountsLine(counts)
              : 'Not checked: the server sent the list without its counts'}
          </span>
          <SegmentedControl<HeldFilter>
            size="sm"
            ariaLabel="Which held fixes"
            value={filter}
            onChange={setFilter}
            options={[
              { id: 'unread', label: 'Not read yet' },
              { id: 'all', label: 'All' },
            ]}
          />
          {picked.length > 0 ? (
            <Btn kind="save" size="sm" loading={batchBusy} onClick={() => void decidePicked()} data-testid="fixes-held-decide-picked">
              {`I read them: fine (${picked.length})`}
            </Btn>
          ) : null}
        </div>
        {counts ? <SignOffProgressLine counts={counts} /> : null}
        {counts ? (
          <p className="mb-1 text-2xs text-fg-muted" data-testid="fixes-held-scope">
            {HELD_SCOPE}
          </p>
        ) : null}
        {batchMessage ? (
          <p className="mb-1 text-xs text-fg-secondary" role="status" data-testid="fixes-held-batch-message">
            {batchMessage}
          </p>
        ) : null}
        {proof.dialog}
        {rows.length === 0 ? (
          <p className="py-2 text-sm text-fg-secondary" data-testid="fixes-held-empty">
            {!counts
              ? 'Nothing to show. The counts were not sent, so this list may be incomplete.'
              : filter === 'unread' && counts.shipped > 0
                ? 'A person read every held fix that shipped.'
                : 'No held fix shipped in a batch in this time.'}
          </p>
        ) : (
          <ul className="divide-y divide-rule-subtle">
            {rows.map((r) => (
              <HeldRow
                key={r.attemptId}
                row={r}
                projectId={projectId}
                focused={r.attemptId === focus}
                onDone={reload}
                selected={selected.has(r.attemptId)}
                onSelect={r.person === null ? (on) => toggle(r.attemptId, on) : undefined}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/** "0 of 17 high risk read · about 3 hours at 10 minutes or more each" (spec §3.4, G9). */
function SignOffProgressLine({ counts }: { counts: HeldFixesData['counts'] }) {
  const p = signOffProgress(counts)
  if (p.high === 0) return null
  return (
    <p className="mb-1 text-xs text-fg" data-testid="sign-offs-progress">
      <span className="font-medium tabular-nums">{p.line}</span>
      {p.time ? <span className="text-fg-secondary">{` · ${p.time} for the ${p.highUnread} left`}</span> : null}
    </p>
  )
}

/** @internal Exported for tests. */
export function HeldRow({
  row,
  projectId,
  focused,
  onDone,
  selected = false,
  onSelect,
}: {
  row: HeldFixRow
  projectId: string
  focused: boolean
  onDone: () => void
  /** Ticked for "I read them: fine" (the page's one check for many). */
  selected?: boolean
  onSelect?: (on: boolean) => void
}) {
  const [step, setStep] = useState<'idle' | 'note' | 'saving'>('idle')
  const proof = useVerifyItsYou()
  const [note, setNote] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const risk = riskLine(row)
  const when = relativeTime(row.shippedAt)
  const decide = async (outcome: 'fine' | 'needs_fix') => {
    setStep('saving')
    setMessage(null)
    const noteText = outcome === 'needs_fix' ? note.trim() : null
    // "Fine" is a gate: no way past the check. "Needs a fix" may be saved without it, not counted as the person's.
    const res = await withPersonProof(
      proof.ask,
      {
        title: outcome === 'fine' ? "Verify it's you: fine to ship" : "Verify it's you: needs a fix",
        action: 'decide held fixes',
        items: [heldItemWords(row)],
        gate: outcome === 'fine',
      },
      (withProof) => decideHeldFixRequest(projectId, row.attemptId, outcome, noteText, withProof),
    )
    if (!res) {
      setStep(outcome === 'needs_fix' ? 'note' : 'idle')
      return
    }
    const out = decideResultOf(res)
    if (!out.ok) {
      setStep(outcome === 'needs_fix' ? 'note' : 'idle')
      setMessage(out.error ?? 'The decision was not saved.')
      return
    }
    setStep('idle')
    setNote('')
    const counted = out.verified ? '' : ' Not counted as yours: you did not verify.'
    setMessage(outcome === 'needs_fix' ? (out.reopened ? `Saved. The bug is open again.${counted}` : `Saved.${counted}`) : 'Saved.')
    onDone()
  }
  return (
    <li className={`py-2 ${focused ? 'bg-surface-raised' : ''}`} data-testid="fixes-held-row" data-high={row.high ? 'yes' : 'no'} data-person={row.person ?? 'none'}>
      {proof.dialog}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {onSelect ? <Checkbox label="Pick" checked={selected} onChange={onSelect} /> : null}
        <StatusWord state={heldRowState(row)} className="shrink-0" />
        <Link to={reportDetailPath(row.reportId, projectId, { from: 'fixes' })} className="min-w-0 flex-1 basis-48 line-clamp-2 text-sm font-medium text-fg hover:underline">
          {row.reportTitle ?? 'Untitled bug'}
        </Link>
        {row.diffUrl ? (
          <Btn kind="open" size="sm" variant="link" href={row.diffUrl}>
            Open the diff
          </Btn>
        ) : null}
      </div>
      <p className="mt-0.5 text-xs text-fg-secondary">
        {heldShipLine(row)}
        {when ? `, ${when}` : ''}. {verdictWords(row.verdict)}. {heldPersonWords(row)}.
        {row.cameBack ? <span className="font-medium text-danger"> The bug came back after it shipped.</span> : null}
      </p>
      {risk ? (
        <p className="mt-0.5 text-xs font-medium text-danger" data-testid="fixes-held-risk">
          {risk}
        </p>
      ) : null}
      {row.reviewSummary ? (
        // The AI review's own words, labelled as such (walk r9 #38: "Passing the `fix_events` HTTP
        // status…" read as Mushi Mushi's sentence). Same label as FixReviewSummary; code in <code>.
        <p className="mt-0.5 line-clamp-3 text-xs text-fg" data-testid="fixes-held-review">
          <span className="text-fg-faint">AI reviewer: </span>
          {renderInlineCode(row.reviewSummary)}
        </p>
      ) : null}
      {row.note ? <p className="mt-0.5 text-xs text-fg-secondary">Note: {row.note}</p> : null}
      {row.person === null ? (
        <div className="mt-1 flex flex-wrap items-start gap-2">
          {step === 'note' || (step === 'saving' && note) ? (
            <div className="flex w-full max-w-xl flex-col gap-1.5">
              <Textarea
                label="What needs fixing"
                rows={2}
                maxLength={2000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                data-testid="fixes-held-note"
              />
              <div className="flex flex-wrap gap-2">
                <Btn kind="fix" size="sm" loading={step === 'saving'} disabled={note.trim().length < 3} onClick={() => void decide('needs_fix')}>
                  Reopen the bug
                </Btn>
                <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setStep('idle')}>
                  Cancel
                </Btn>
              </div>
            </div>
          ) : (
            <>
              <Btn kind="save" size="sm" loading={step === 'saving'} onClick={() => void decide('fine')} data-testid="fixes-held-fine">
                I read it: fine
              </Btn>
              <Btn kind="fix" size="sm" variant="ghost" disabled={step === 'saving'} onClick={() => setStep('note')} data-testid="fixes-held-needs-fix">
                Needs a fix
              </Btn>
            </>
          )}
        </div>
      ) : null}
      {message ? (
        <p className="mt-1 text-xs text-fg-secondary" role="status">
          {message}
        </p>
      ) : null}
    </li>
  )
}
