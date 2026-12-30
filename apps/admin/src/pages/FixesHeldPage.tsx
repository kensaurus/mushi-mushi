// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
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
 *
 *          Panes (ADR 0153, 2026-12-23): the list fills the window in reading order under three headings
 *          (the bug came back, high or unknown risk, the rest), the fix in hand beside it with its buttons
 *          at the pane's foot; j and k move. The random sample is the line at the foot of the list. Where
 *          one pane fits, a fix opens under its row.
 */

import { mayManageActiveOrg } from '../lib/orgPermissions'
import { useEntitlements } from '../lib/useEntitlements'
import { NoAppState } from '../components/NoAppState'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useWideBody } from '../lib/useWideBody'
import { usePaneList, withParam } from '../lib/usePaneList'
import { usePageData } from '../lib/usePageData'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Btn, InfoHint, SegmentedControl, TargetMeter } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import { withPersonProof } from '../lib/personProof'
import { PaneBody, PaneFoot } from '../components/split/PaneBody'
import { IconUndo } from '../components/icons'
import { FixGroup } from '../components/fixes/FixGroup'
import { StatusGlyph } from '../components/signal/StatusGlyph'
import { StateMarks } from '../components/signal/StateMarks'
import { SignOffDetail, SignOffPaneRow, SignOffQueueRow } from '../components/signoffs/SignOffInbox'
import { HOLD_LABEL, HOLD_MEANS } from '../lib/holdWords'
import { FigureWords } from '../components/signoffs/FigureWords'
import { HelpNote } from '../components/ui/HelpNote'
import { usePageCopy } from '../lib/copy'
import { signOffGroups, signOffGroupWords, signOffOrder, signOffProgress } from '../lib/signOffs'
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
import { SampleReading } from '../components/signoffs/SampleReading'
import { samplePath, type SampleView } from '../lib/heldSample'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Up to this many high-risk fixes get a mark each; more are a bar, so the list below loses no row. */
const MARKS_MAX = 12

/** Rows the queue draws first, and adds per "Show more". */
const QUEUE_FIRST_ROWS = 14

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
  // The queue draws a screenful, riskiest first; the rest on request.
  const [shownRows, setShownRows] = useState(QUEUE_FIRST_ROWS)
  /** The pane shows the random sample instead of a fix. */
  const [sampleShown, setSampleShown] = useState(false)
  const paneRef = useRef<HTMLLIElement>(null)
  const proof = useVerifyItsYou()
  const maySettle = mayManageActiveOrg(useEntitlements().projectRole)
  const copy = usePageCopy('/sign-offs')
  // The sidebar's Sign-offs count follows what this page read (lib/useSignOffCounts.ts).
  const readCounts = data?.counts ?? null
  useEffect(() => {
    if (projectId && readCounts) publishSignOffCounts(projectId, readCounts)
  }, [projectId, readCounts])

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
  const pickable = (r: HeldFixRow) => maySettle && heldPickable(r) && !sampled.has(r.attemptId)
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  // A fix decided under "Not read yet" leaves the list and hands the pane to the next one.
  const inHand = usePaneList({
    rows,
    idOf: (r) => r.attemptId,
    picked: openId,
    scopeKey: `${projectId ?? ''}:${shownFilter}`,
    onPick: (id) => {
      setSampleShown(false)
      setOpenId(id)
    },
    wide,
    noun: 'fix',
  })
  const openRow = inHand.row
  // Where one pane fits the open fix sits under its row. A live update that drops it leaves both where
  // they are, so a half-written note is never lost; it goes when another fix is opened.
  const rowsWithOpen = inHand.gone && openRow ? [...rows.slice(0, inHand.at), openRow, ...rows.slice(inHand.at)] : rows
  const queueRows = wide ? rows : rowsWithOpen
  /** Their decision was saved: the next fix takes its place, if the list drops this one. */
  const decided = (id: string) => {
    inHand.settled(id)
    reloadBoth()
  }
  const openFix = (id: string) => {
    inHand.pick(id)
    // Where one pane fits it opens under its row: bring it into view.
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
    if (!projectId || picked.length === 0 || batchBusy) return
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
    ids.forEach(inHand.settled)
    reloadBoth()
  }
  const sampleRest = sample.data?.population ?? 0
  const pickedBtn =
    picked.length > 0 ? (
      <Btn kind="save" size="sm" loading={batchBusy} onClick={() => void decidePicked()} data-testid="fixes-held-decide-picked">
        {`I read them: fine (${picked.length})`}
      </Btn>
    ) : null
  const highHint = (
    // How a "fine" counts is a step to take: one visible line (text walls round 3, regression fix).
    <span className="flex min-w-0 items-center gap-1 font-normal text-fg-secondary" data-testid="sign-offs-one-at-a-time">
      <span className={wide ? 'truncate' : undefined} title="High and unknown risk: one at a time, diff open a minute or reviewed on GitHub.">{wide ? 'One at a time, with the diff open' : 'One at a time, diff open a minute or reviewed on GitHub.'}</span>
      <InfoHint content="High-risk and unknown-risk fixes are decided one at a time: open the diff in the pane for a minute, or review it on GitHub, so your &quot;fine&quot; counts as read." />
    </span>
  )
  const summary = (
    <div className="flex flex-col gap-1.5 border-b border-rule-subtle px-4 py-2.5">
      {/* The answer first: how many nobody read, as a figure. */}
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-fg">
        <span data-testid="fixes-held-counts">
          {counts ? (
            // Each fact in its own tagged span (lib/facts.ts, review 2026-12-16).
            heldCountsLine(counts).parts.map((p, i) => {
              const saidBelow = counts.high > 0 && p.text === `, ${counts.highUnreviewed} of them high risk`
              const lead = p.fact && !p.repeats
              return p.fact || p.repeats || saidBelow
                ? <span key={i} className={p.repeats || saidBelow ? 'sr-only' : undefined} {...p.fact}>{lead ? <FigureWords text={p.text} /> : p.text}</span>
                : p.text
            })
          ) : (
            'Not checked: the server sent the list without its counts'
          )}
        </span>
        <span className="text-fg-secondary">
          {`This app, last ${data?.days ?? 30} days${counts?.agedOutUnread ? ', and older ones nobody read' : ''}`}
          {/* What this page counts, in the (i) beside the count (text walls round 3). */}
          {counts ? <span className="ml-1 inline-block align-middle" data-testid="fixes-held-scope"><InfoHint content={HELD_SCOPE} /></span> : null}
        </span>
      </p>
      {counts ? <SignOffProgressLine counts={counts} /> : null}
      {queueRows.some((r) => r.verdict === 'hold') ? <HelpNote label={HOLD_LABEL} data-testid="hold-note">{HOLD_MEANS}</HelpNote> : null}
      {batchMessage ? (
        <p className="text-sm text-fg-secondary" role="status" data-testid="fixes-held-batch-message">
          {batchMessage}
        </p>
      ) : null}
    </div>
  )
  const sampleReading = sample.data && projectId ? (
    <SampleReading
      projectId={projectId}
      view={sample.data}
      onShow={() => {
        setFilter('sample')
        setSampleShown(false)
      }}
      onChanged={reloadBoth}
    />
  ) : null

  const list = (
    <>
      {summary}
      {queueRows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-fg-secondary" data-testid="fixes-held-empty">
          {!counts
            ? 'Nothing to show. The counts were not sent, so this list may be incomplete.'
            : shownFilter === 'unread' && counts.shipped > 0
              ? (counts.acceptedUnread ?? 0) + (counts.acceptedSample ?? 0) > 0
                ? 'Nothing is left to read. Some were accepted without reading: see All.'
                : 'A person read every held fix that shipped.'
              : 'No held fix shipped in a batch in this time.'}
        </p>
      ) : wide ? (
        <div data-testid="sign-offs-queue">
          {signOffGroups(rows, focus).map((g) => (
            <FixGroup
              key={g.id}
              tone="plain"
              title={g.title}
              count={g.id === 'first' ? null : g.rows.length}
              words={signOffGroupWords(g.id, g.rows.length)}
              mark={g.id === 'back' ? <IconUndo size={16} className="shrink-0 text-danger" /> : g.id === 'high' ? <StatusGlyph tone="danger" className="mx-0.5" /> : undefined}
              after={
                <span className="ml-auto flex shrink-0 items-center gap-2 text-sm">
                  {g.id === 'high' && anyHighUnread ? highHint : null}
                  {g.id === 'rest' ? pickedBtn : null}
                </span>
              }
            >
              <ul aria-label={g.title}>
                {g.rows.map((r) => (
                  <SignOffPaneRow
                    key={r.attemptId}
                    row={r}
                    current={!sampleShown && r.attemptId === openRow?.attemptId}
                    to={{ search: withParam(params, 'held', r.attemptId).toString() }}
                    onOpen={() => openFix(r.attemptId)}
                    ticked={selected.has(r.attemptId)}
                    onTick={pickable(r) ? (on) => toggle(r.attemptId, on) : undefined}
                    // Every row under "Not read yet" needs you: the word is said once, by the filter.
                    showState={shownFilter !== 'unread'}
                  />
                ))}
              </ul>
            </FixGroup>
          ))}
        </div>
      ) : (
        <>
          <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 border-b border-rule-subtle px-4 py-1 text-sm empty:hidden">
            {anyHighUnread ? highHint : null}
            {pickedBtn}
          </div>
          <ul aria-label="Held fixes to read" className="divide-y divide-rule-subtle border-b border-rule-subtle" data-testid="sign-offs-queue">
            {queueRows.slice(0, Math.max(shownRows, inHand.gone ? inHand.at + 1 : 0)).map((r) => (
              <Fragment key={r.attemptId}>
                <SignOffQueueRow
                  row={r}
                  open={r.attemptId === openRow?.attemptId}
                  onOpen={() => openFix(r.attemptId)}
                  ticked={selected.has(r.attemptId)}
                  onTick={pickable(r) ? (on) => toggle(r.attemptId, on) : undefined}
                  // Every row under "Not read yet" needs you: the word is said once, by the filter.
                  showState={shownFilter !== 'unread'}
                />
                {r.attemptId === openRow?.attemptId && projectId ? (
                  // The open fix, under its row. Keyed by fix: the ticks and a half-written note belong to it only.
                  <li ref={paneRef} className="layout-nested px-4 py-3 [&>.layout-section]:border-t-0 [&>.layout-section]:pt-0">
                    <SignOffDetail row={r} projectId={projectId} onDone={() => decided(r.attemptId)} sampled={sampled.has(r.attemptId)} gone={inHand.gone} quiet={picked.length > 0} />
                  </li>
                ) : null}
              </Fragment>
            ))}
          </ul>
          {rows.length > shownRows ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-subtle px-4 py-2 text-xs text-fg-muted" data-testid="sign-offs-more">
              <span className="tabular-nums">{`1 to ${shownRows} of ${rows.length}, riskiest first`}</span>
              <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setShownRows(shownRows + QUEUE_FIRST_ROWS)}>
                {`Show ${Math.min(QUEUE_FIRST_ROWS, rows.length - shownRows)} more`}
              </Btn>
            </div>
          ) : null}
        </>
      )}
      {wide ? null : <div className={`layout-nested @container ${PANE_PAD}`}>{sampleReading}</div>}
    </>
  )

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-fixes-held">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title={copy?.title ?? 'Changes to read'}
          purpose={copy?.description ?? 'Fixes the AI review held that shipped with nobody deciding. Read the riskiest first.'}
          contextChip={null}
          helpTitle={copy?.help?.title ?? 'About Changes to read'}
          helpWhatIsIt={copy?.help?.whatIsIt ?? 'When the AI review says hold or fix first, a person decides whether the fix ships. These fixes shipped inside a batch before anyone did.'}
          helpUseCases={copy?.help?.useCases ?? ['Read a held fix that already shipped', 'Reopen a bug whose fix needs more work']}
          helpHowToUse={copy?.help?.howToUse ?? 'Open the diff and read it. Then choose I read it: fine, or Needs a fix with a note. Needs a fix reopens the bug.'}
          strip={
            projectId ? (
              <SegmentedControl<HeldFilter>
                size="sm"
                appearance="tabs"
                ariaLabel="Which held fixes"
                value={shownFilter}
                onChange={(f) => {
                  setFilter(f)
                  setShownRows(QUEUE_FIRST_ROWS)
                }}
                options={[
                  { id: 'unread', label: 'Not read yet' },
                  ...(run ? [{ id: 'sample' as const, label: `The sample (${run.sampleSize})` }] : []),
                  { id: 'all', label: 'All' },
                ]}
              />
            ) : null
          }
        />
      </div>
      {proof.dialog}
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={
          !projectId ? (
            <NoAppState purpose="see the held fixes that shipped" />
          ) : loading && !data ? (
            <TableSkeleton rows={5} columns={3} label="Loading held fixes" />
          ) : error ? (
            <PageLoadError error={error} resource="the held fixes" onRetry={reload} />
          ) : null
        }
        id="sign-offs"
        listName="list of held fixes"
        listRef={inHand.listRef}
        list={list}
        listTestId="fixes-held"
        foot={
          sampleReading && (run || (maySettle && sampleRest > 0)) ? (
            <PaneFoot
              title="Read a sample"
              words={run ? `${run.readCount} of ${run.sampleSize} read` : `${sampleRest} low and medium risk wait: read a few picked at random`}
              shown={sampleShown}
              onShow={() => setSampleShown(true)}
              data-testid="sign-offs-sample-line"
            />
          ) : null
        }
        label={sampleShown ? 'Changes to read: a random sample' : 'The selected fix'}
        itemId={sampleShown ? 'sample' : inHand.rowId}
        paneTestId="sign-offs-side-pane"
        pane={
          sampleShown ? (
            <section aria-label="Read a sample">
              <h3 className="mb-2 text-xl leading-7 font-semibold tracking-tight text-fg">Read a sample</h3>
              {sampleReading}
            </section>
          ) : openRow && projectId ? (
            <SignOffDetail
              key={openRow.attemptId}
              row={openRow}
              projectId={projectId}
              onDone={() => decided(openRow.attemptId)}
              sampled={sampled.has(openRow.attemptId)}
              inPane
              gone={inHand.gone}
              quiet={picked.length > 0}
            />
          ) : (
            <p className="text-sm text-fg-secondary">Nothing to read here.</p>
          )
        }
      />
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {p.high <= MARKS_MAX ? (
        <StateMarks
          label="High-risk fixes"
          counts={false}
          marks={Array.from({ length: p.high }, (_, i) => ({ id: String(i), label: `High-risk fix ${i + 1}`, ...(i < p.read ? { status: 'passed' as const, word: 'read' } : { status: 'idle' as const, word: 'not read' }) }))}
        />
      ) : (
        <span className="w-24 shrink-0">
          <TargetMeter value={p.read / p.high} barClass="bg-ok" label={p.line} />
        </span>
      )}
    <p className="text-sm text-fg" data-testid="sign-offs-progress">
      <span className="font-medium tabular-nums">{p.line}</span>
      {p.time ? (
        <span className="text-fg-secondary" {...factAttrs('held.read_least_minutes', heldReadLeast(counts))}>{` · ${p.time} to read the ${p.highUnread} left`}</span>
      ) : null}
    </p>
    </div>
  )
}
