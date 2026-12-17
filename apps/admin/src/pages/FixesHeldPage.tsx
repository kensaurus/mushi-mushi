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
 *
 *          P2 of the spec (§3.4): the list is a queue and the selected fix opens beside it
 *          (components/signoffs/SignOffInbox.tsx): why the review held it, up to 3 things to look
 *          at in the diff, its reading time and the same decisions. The first fix in reading order
 *          (or the one a link opened) is selected; picking another changes no URL, so the list is
 *          not read again.
 *
 *          Review r4 (2026-12-15): only low-risk rows can be picked for "I read them: fine"; a high-risk or
 *          unknown-risk fix is decided on its own after its diff was opened, or its "fine" is recorded as
 *          acknowledged, not read (P0-1). The reading time adds up each unread high-risk fix's own
 *          reading time instead of one floor times the count (P1-4).
 */

import { NoAppState } from '../components/NoAppState'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePageData } from '../lib/usePageData'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Btn, InfoHint, SegmentedControl } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import { withPersonProof } from '../lib/personProof'
import { SignOffDetail, SignOffQueueRow } from '../components/signoffs/SignOffInbox'
import { usePageCopy } from '../lib/copy'
import { signOffOrder, signOffProgress } from '../lib/signOffs'
import { factAttrs, heldReadLeast } from '../lib/facts'
import { publishSignOffCounts } from '../lib/signOffCountsStore'
import {
  batchOutcomeWords,
  decideHeldBatchRequest,
  HELD_BATCH_MAX,
  HELD_SCOPE,
  heldCountsLine,
  heldItemWords,
  heldPickable,
  heldRowsShown,
  type HeldFilter,
  type HeldFixesData,
  type HeldFixRow,
} from '../lib/heldFixes'
import { HelpNote } from '../components/ui/HelpNote'
import { SampleReading } from '../components/signoffs/SampleReading'
import { samplePath, type SampleView } from '../lib/heldSample'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function FixesHeldPage() {
  const projectId = useActiveProjectId()
  const [params] = useSearchParams()
  const heldParam = params.get('held') ?? ''
  const focus = UUID_RE.test(heldParam) ? heldParam : null
  const { data, loading, error, reload } = usePageData<HeldFixesData>(
    projectId ? `/v1/admin/projects/${projectId}/held-fixes${focus ? `?held=${focus}` : ''}` : null,
  )
  const sample = usePageData<SampleView>(projectId ? samplePath(projectId) : null)
  const [filter, setFilter] = useState<HeldFilter>('unread')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchMessage, setBatchMessage] = useState<string | null>(null)
  // The fix the pane shows (null: the first in reading order). Local state, not `?held=`, which reads the list again.
  const [openId, setOpenId] = useState<string | null>(null)
  const paneRef = useRef<HTMLDivElement>(null)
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
  const run = sample.data?.run ?? null
  const sampled: ReadonlySet<string> = new Set(run?.attemptIds ?? [])
  // Once the sample is accepted its filter falls back to the unread ones.
  const shownFilter: HeldFilter = filter === 'sample' && !run ? 'unread' : filter
  const rows = data ? signOffOrder(heldRowsShown(data.rows, shownFilter, focus, sampled), focus) : []
  const reloadBoth = () => {
    reload()
    sample.reload()
  }
  // A sampled fix is read one at a time with its diff open, or the sample proves nothing.
  const pickable = (r: HeldFixRow) => heldPickable(r) && !sampled.has(r.attemptId)
  // A fix that left the list (decided under "Not read yet") hands the pane to the first one.
  const openRow = rows.find((r) => r.attemptId === openId) ?? rows[0] ?? null
  const openFix = (id: string) => {
    setOpenId(id)
    // On a phone the pane sits under the queue: bring it into view.
    requestAnimationFrame(() => paneRef.current?.scrollIntoView?.({ block: 'nearest' }))
  }
  // An answer without counts (an older server) is not "0 shipped" (review r7 S1): it says so.
  const counts = data?.counts ?? null
  // Only undecided low-risk rows still on screen can be ticked (r4 P0-1).
  const picked = rows.filter((r) => pickable(r) && selected.has(r.attemptId)).slice(0, HELD_BATCH_MAX)
  const anyHighUnread = rows.some((r) => r.high && r.person === null)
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
    reloadBoth()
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
            Last {data?.days ?? 30} days{counts?.agedOutUnread ? ', and older ones nobody read' : ''}
          </h2>
          <span className="text-xs tabular-nums text-fg-secondary" data-testid="fixes-held-counts">
            {counts ? (
              // Each fact in its own tagged span (lib/facts.ts, review 2026-12-16).
              heldCountsLine(counts).parts.map((p, i) => (p.fact ? <span key={i} {...p.fact}>{p.text}</span> : p.text))
            ) : (
              'Not checked: the server sent the list without its counts'
            )}
          </span>
          <SegmentedControl<HeldFilter>
            size="sm"
            ariaLabel="Which held fixes"
            value={shownFilter}
            onChange={setFilter}
            options={[
              { id: 'unread', label: 'Not read yet' },
              ...(run ? [{ id: 'sample' as const, label: `The sample (${run.sampleSize})` }] : []),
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
        {sample.data ? <SampleReading projectId={projectId} view={sample.data} onShow={() => setFilter('sample')} onChanged={reloadBoth} /> : null}
        {anyHighUnread ? (
          // How a "fine" counts is a step to take: one visible line (text walls round 3, regression fix).
          <div className="mb-1 flex flex-wrap items-center gap-1 text-2xs text-fg-secondary" data-testid="sign-offs-one-at-a-time">
            <span>High and unknown risk: one at a time, diff open a minute or reviewed on GitHub.</span>
            <HelpNote>
              High-risk and unknown-risk fixes are decided one at a time: open the diff in the pane for a minute, or review it on GitHub, so your &quot;fine&quot; counts as read.
            </HelpNote>
          </div>
        ) : null}
        {counts ? (
          // What this page counts, as a chip with the full scope in the (i) (text walls round 3).
          <p className="mb-1 flex items-center gap-1 text-2xs text-fg-muted" data-testid="fixes-held-scope">
            <span className="rounded-sm border border-edge-subtle px-1">part of the fixes shipped</span>
            <InfoHint content={HELD_SCOPE} />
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
              : shownFilter === 'unread' && counts.shipped > 0
                ? (counts.acceptedUnread ?? 0) + (counts.acceptedSample ?? 0) > 0
                  ? 'Nothing is left to read. Some were accepted without reading: see All.'
                  : 'A person read every held fix that shipped.'
                : 'No held fix shipped in a batch in this time.'}
          </p>
        ) : (
          <div
            // mushi-mushi-allowlist: on wide screens the queue and the selected fix share the row 2:3
            className="grid items-start gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
          >
            <ul aria-label="Held fixes to read" className="divide-y divide-rule-subtle" data-testid="sign-offs-queue">
              {rows.map((r) => (
                <SignOffQueueRow
                  key={r.attemptId}
                  row={r}
                  open={r.attemptId === openRow?.attemptId}
                  onOpen={() => openFix(r.attemptId)}
                  ticked={selected.has(r.attemptId)}
                  onTick={pickable(r) ? (on) => toggle(r.attemptId, on) : undefined}
                />
              ))}
            </ul>
            <div ref={paneRef} className="min-w-0 lg:sticky lg:top-2">
              {/* Keyed by fix: the reading-aid ticks and a half-written note belong to that fix only. */}
              {openRow ? <SignOffDetail key={openRow.attemptId} row={openRow} projectId={projectId} onDone={reloadBoth} sampled={sampled.has(openRow.attemptId)} /> : null}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

/**
 * "0 of 17 high risk read · at least 8½ hours to read the 17 left" (spec §3.4, G9). The time is the
 * one reading-time fact Home shows too (lib/facts.ts held.read_least_minutes, review 2026-12-16).
 */
function SignOffProgressLine({ counts }: { counts: HeldFixesData['counts'] }) {
  const p = signOffProgress(counts)
  if (p.high === 0) return null
  return (
    <p className="mb-1 text-xs text-fg" data-testid="sign-offs-progress">
      <span className="font-medium tabular-nums">{p.line}</span>
      {p.time ? (
        <span className="text-fg-secondary" {...factAttrs('held.read_least_minutes', heldReadLeast(counts))}>{` · ${p.time} to read the ${p.highUnread} left`}</span>
      ) : null}
    </p>
  )
}
