/**
 * FILE: apps/admin/src/components/signoffs/SignOffInbox.tsx
 * PURPOSE: The Sign-offs inbox (owner's North Star UI spec, 2026-12-14, §3.4, P2): a queue of held
 *          fixes on the left and the selected one on the right, with
 *            1. why the AI review held it, in one paragraph (the review's own words, labelled);
 *            2. up to 3 things to look at in the diff, as checkboxes (lib/signOffs.ts
 *               signOffLookFor: the review's findings, then the high-risk files; never padded);
 *            3. what each decision does, then the decisions, of equal weight: the filled button is the
 *               one that opens the diff, never an answer (ADR 0163): "I read it: fine" and "Needs a fix" (R4-2), and "Revert it" (review
 *               r4 §6.3, 2026-12-15): a fix that came back needs a way out other than reading. It
 *               opens a revert pull request through the console's one revert path (POST
 *               /v1/admin/fixes/:id/revert, owner or admin, with a reason), after "Verify it's you";
 *               nothing is pushed or merged here.
 *          Review r4 P0-1: a high-risk fix's diff can be read in the pane (FixDiffReader); open for a
 *          minute, it is recorded as a read of that head, and only then does "fine" count as read.
 *          and how long the diff takes to read (G9, ADR 0124's buckets).
 *
 *          The checkboxes are a reading aid kept in this component's state: never sent, and they
 *          never enable or disable a decision. Who may decide, the person proof and the server's
 *          refusals stay where they are (lib/personProof.ts, held-fixes.ts).
 *
 *          The review's text is model output written from untrusted input: shown as text after
 *          "AI reviewer:", inline code as code, never as a link or as instructions.
 */

import { ReadOnlyLine } from '../ReadOnlyLine'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useState } from 'react'
import { Link, type To } from 'react-router-dom'
import { Btn, CopyButton, InfoHint, Textarea } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { IconClock, IconEye, IconPause, IconReleases } from '../icons'
import { PANE_FOOT } from '../../lib/pageLayout'
import { usePhone } from '../../lib/phone'
import { PaneRow } from '../split/PaneList'
import { reportDetailPath } from '../../lib/reportUrl'
import { relativeTime } from '../../lib/setupGuideSteps'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { withPersonProof } from '../../lib/personProof'
import { renderInlineCode } from '../qa-coverage/QaProviderGuideCard'
import { signOffLookFor, signOffReadTime, signOffWhy } from '../../lib/signOffs'
import { FixDiffReader } from '../fixes/FixDiffReader'
import { revertFix, type RollbackResult } from '../../lib/qualityGate'
import {
  decideHeldFixRequest,
  decideResultOf,
  heldItemWords,
  heldPersonWords,
  heldRowState,
  heldShipLine,
  heldUndoneWords,
  heldUnread,
  riskLine,
  riskTag,
  verdictWords,
  type HeldFixRow,
} from '../../lib/heldFixes'

/**
 * A mark that something is wrong (ADR 0077: a state is a dot and a word, not tinted words; console
 * review 2026-12-18, G5): the colour and the shape are on the glyph, the words stay in body ink.
 * Tier 3 (only a check's own baseline) is a caution, not red.
 */
function riskTone(r: Pick<HeldFixRow, 'riskTier'>): SignalTone {
  return r.riskTier === 3 ? 'warn' : 'danger'
}

function Marked({ tone, children, testId }: { tone: SignalTone; children: string; testId?: string }) {
  return (
    <span className="inline-flex items-center gap-1 font-medium text-fg" data-mark={tone} data-testid={testId}>
      <StatusGlyph tone={tone} />
      {children}
    </span>
  )
}

/** What the AI review said, as a sign and its words: two bars for "hold", a filled diamond for "fix first". */
function VerdictMark({ verdict, words }: { verdict: HeldFixRow['verdict']; words: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 text-sm font-medium text-fg" title={verdictWords(verdict)} data-verdict={verdict ?? 'hold'}>
      {verdict === 'fix_first' ? <StatusGlyph tone="warn" /> : <IconPause size={12} className="shrink-0 text-fg-secondary" />}
      <span className="truncate">{words}</span>
    </span>
  )
}

/**
 * The first sentence of what the review found stands out, the rest reads on after it. Never cut inside
 * inline code. The words and their order stay the review's own.
 */
function firstSentence(text: string): [string, string] {
  for (const m of text.matchAll(/[.!?]\s+(?=[A-Z`])/g)) {
    const end = m.index + 1
    if ((text.slice(0, end).split('`').length - 1) % 2 === 0) return [text.slice(0, end), text.slice(end)]
  }
  return [text, '']
}

/** One fix in the queue: pick it for "I read them: fine", or open it in the pane. */
export function SignOffQueueRow({
  row,
  open,
  onOpen,
  ticked = false,
  onTick,
  showState = true,
}: {
  row: HeldFixRow
  /** This fix is the one the pane shows. */
  open: boolean
  onOpen: () => void
  /** Ticked for "I read them: fine" (the page's one check for many). */
  ticked?: boolean
  onTick?: (on: boolean) => void
  /** False under a filter whose rows all share one state. */
  showState?: boolean
}) {
  const title = row.reportTitle ?? 'Untitled bug'
  const undone = heldUndoneWords(row)
  return (
    <li
      className={`flex items-center gap-2 px-4 py-2 ${open ? 'row-chosen' : 'hover:bg-surface-hover'}`}
      data-testid="fixes-held-row"
      data-high={row.high ? 'yes' : 'no'}
      data-person={row.person ?? 'none'}
      data-open={open ? 'yes' : 'no'}
    >
      {/* The box has its own column on every row, so every title starts at the same x (ADR 0147). */}
      <span className="flex w-5 shrink-0 items-center max-sm:min-h-10">
        {onTick ? (
          <input
            type="checkbox"
            checked={ticked}
            onChange={(e) => onTick(e.target.checked)}
            aria-label={`Pick: ${title}`}
            className="size-4 rounded-sm border-edge accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          />
        ) : null}
      </span>
      <button
        type="button"
        onClick={onOpen}
        aria-pressed={open}
        className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-10"
        data-testid="fixes-held-select"
      >
        <span className="block truncate text-sm font-medium text-fg max-sm:line-clamp-2 max-sm:whitespace-normal" title={title} data-testid="fixes-held-title">{title}</span>
        {/* The open fix says all of this right under its row. Why it comes first leads the line: what came back, then its risk, then the fix it is. */}
        {open ? null : <span className="block truncate text-xs text-fg-secondary max-sm:whitespace-normal">
          {showState ? <StatusWord state={heldRowState(row)} className="mr-2" /> : null}
          {undone ? <><Marked tone="danger" testId="fixes-held-row-undone">{undone}</Marked>{' · '}</> : null}
          {row.high ? <><Marked tone={riskTone(row)} testId="fixes-held-row-risk">{riskTag(row) ?? ''}</Marked>{' · '}</> : undone ? null : <><VerdictMark verdict={row.verdict} words={row.verdict === 'fix_first' ? 'AI: fix first' : 'AI: hold'} />{' · '}</>}
          {row.agedOut ? <><Marked tone="warn" testId="fixes-held-row-aged">Over 30 days, never read</Marked>{' · '}</> : null}
          {heldShipLine(row)}
          {/* The time only when known: the pane says why it is not, once, instead of on every row. */}
          {row.readBucket ? ` · ${signOffReadTime(row)}` : null}
        </span>}
      </button>
    </li>
  )
}

/** The same fix as one line of a pane's list: what comes first is the group's heading, so the line says why. */
export function SignOffPaneRow({ row, current, to, onOpen, ticked = false, onTick, showState = true }: {
  row: HeldFixRow
  current: boolean
  /** Its own address, for a new tab. */
  to: To
  onOpen: () => void
  ticked?: boolean
  onTick?: (on: boolean) => void
  showState?: boolean
}) {
  const title = row.reportTitle ?? 'Untitled bug'
  const undone = row.bugBack ? null : heldUndoneWords(row)
  const area = row.riskUnknown ? 'Risk unknown' : row.riskTier === 3 ? "A check's baseline" : (row.areas[0] ?? 'High risk')
  return (
    <PaneRow
      id={row.attemptId}
      data-testid="fixes-held-row"
      current={current}
      lead={
        onTick ? (
          <input
            type="checkbox"
            checked={ticked}
            onChange={(e) => onTick(e.target.checked)}
            aria-label={`Pick: ${title}`}
            className="size-4 rounded-sm border-edge accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          />
        ) : null
      }
      mark={
        showState ? (
          <StatusWord state={heldRowState(row)} />
        ) : row.high ? (
          <span className="inline-flex max-w-full items-center gap-1.5 text-sm font-medium text-fg" title={riskTag(row) ?? undefined} data-mark={riskTone(row)}>
            <StatusGlyph tone={riskTone(row)} />
            <span className="truncate first-letter:uppercase">{area}</span>
          </span>
        ) : (
          <VerdictMark verdict={row.verdict} words={row.verdict === 'fix_first' ? 'AI: fix first' : 'AI: hold'} />
        )
      }
      title={title}
      fullTitle={title}
      note={
        undone ? <Marked tone="danger" testId="fixes-held-row-undone">{undone}</Marked>
        : row.agedOut ? <Marked tone="warn" testId="fixes-held-row-aged">Over 30 days old</Marked>
        : undefined
      }
      to={to}
      end={row.readBucket ? <span className="block w-24 text-right text-fg" title={signOffReadTime(row)}><span aria-hidden="true">{SHORT_READ[row.readBucket]}</span><span className="sr-only">{signOffReadTime(row)}</span></span> : <span />}
      onPick={onOpen}
    />
  )
}

const SHORT_READ = { le2: '2 min read', le10: '10 min read', le30: '30 min read', gt30: '30+ min read' } as const

/** The selected fix: why it was held, what to look at, and the decisions (spec §3.4). */
export function SignOffDetail({
  row,
  projectId,
  onDone,
  sampled = false,
  inPane = false,
  gone = false,
  quiet = false,
}: {
  row: HeldFixRow
  projectId: string
  onDone: () => void
  /** In the open sample: its read counts only with the diff opened, whatever its risk. */
  sampled?: boolean
  /** Drawn in the pane beside the list, whose edges and foot it then uses. */
  inPane?: boolean
  /** It left the list while it was being read: its words stay, its buttons do not. */
  gone?: boolean
  /** Another button on the page is the filled one (several fixes are ticked). */
  quiet?: boolean
}) {
  const phone = usePhone()
  // As the server has it (held-fixes.ts refuseCaller): a viewer decides nothing, a member says "Needs a fix",
  // and only an owner or admin says a fix is fine or reverts it.
  const { canEditProject, projectRole } = useEntitlements()
  const maySettle = mayManageActiveOrg(projectRole)
  const [step, setStep] = useState<'idle' | 'note' | 'saving'>('idle')
  const proof = useVerifyItsYou()
  const [note, setNote] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  // r4 P0-1: the diff read in the pane (a minute open is recorded as a read of this head).
  const [showDiff, setShowDiff] = useState(false)
  const [diffRead, setDiffRead] = useState(false)
  // The reading aid: which "look for" items the person ticked. Local only; reset per fix (the page keys this by fix).
  const [looked, setLooked] = useState<ReadonlySet<string>>(() => new Set())
  const risk = riskLine(row)
  const when = relativeTime(row.shippedAt)
  const why = signOffWhy(row)
  const bugPath = reportDetailPath(row.reportId, projectId, { from: 'fixes' })
  const lookFor = signOffLookFor(row)
  const deciding = canEditProject && heldUnread(row) && !gone
  const readHere = row.prUrl != null && (sampled || (row.high && heldUnread(row)))
  const readVariant = deciding && !quiet ? 'primary' : 'ghost'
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
    const ack = out.read === false ? ' Saved as acknowledged, not read: the diff was not open for a minute and has no GitHub review. Open it, then decide again.' : ''
    setMessage(outcome === 'needs_fix' ? (out.reopened ? `Saved. The bug is open again.${counted}` : `Saved.${counted}`) : `Saved.${ack}`)
    onDone()
  }
  const toggleLooked = (key: string, on: boolean) =>
    setLooked((prev) => {
      const next = new Set(prev)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  return (
    <section aria-label="Selected fix" className="layout-section min-w-0 space-y-3" data-testid="sign-off-detail">
      {proof.dialog}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <StatusWord state={heldRowState(row)} className="shrink-0" />
          {/* Under its own row the title already stands right above: only the way to the bug is left to say. */}
          {inPane ? null : <Link to={bugPath} className="tap ml-auto text-sm font-medium text-link hover:underline"><span className="sr-only">{`${row.reportTitle ?? 'Untitled bug'}: `}</span>Open the bug</Link>}
          {row.diffUrl && (readHere || !deciding) ? (
            <Btn kind="open" size="sm" variant="link" href={row.diffUrl}>
              Open the diff
            </Btn>
          ) : null}
        </div>
        {inPane ? <Link to={bugPath} className="ground-word block text-xl leading-7 text-pretty text-fg hover:underline">{row.reportTitle ?? 'Untitled bug'}</Link> : null}
        {heldUndoneWords(row) ? <p className="text-sm"><Marked tone="danger" testId="fixes-held-undone">{`${heldUndoneWords(row)}.`}</Marked></p> : null}
        {risk ? (
          <p className="flex items-start gap-1.5 text-sm font-medium text-fg" data-mark={riskTone(row)}>
            <StatusGlyph tone={riskTone(row)} className="mt-1" />
            <span className="min-w-0 wrap-anywhere" data-testid="fixes-held-risk">{risk}</span>
          </p>
        ) : null}
        <ul className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-fg" data-testid="sign-off-facts">
          <li><VerdictMark verdict={row.verdict} words={verdictWords(row.verdict)} /></li>
          <li className="flex items-start gap-1.5"><IconEye size={12} className="mt-1 shrink-0 text-fg-secondary" /><span>{heldPersonWords(row)}</span></li>
          <li className="flex items-start gap-1.5"><IconClock size={12} className="mt-1 shrink-0 text-fg-secondary" /><span data-testid="sign-off-read-time">{signOffReadTime(row)}</span></li>
          <li className="flex items-start gap-1.5"><IconReleases size={12} className="mt-1 shrink-0 text-fg-secondary" /><span>{heldShipLine(row)}{when ? `, ${when}` : ''}</span></li>
        </ul>
        {readHere && row.prUrl ? (
          <div data-testid="sign-off-diff">
            {showDiff ? (
              <>
                <FixDiffReader fixId={row.attemptId} prUrl={row.prUrl} onRead={() => setDiffRead(true)} />
                <p className="mt-1 text-xs text-fg-secondary" role="status">
                  {diffRead ? 'Recorded as read. "I read it: fine" now counts as read.' : 'Keep it open for a minute: then it is recorded as read, and your "fine" counts.'}
                </p>
              </>
            ) : (
              <Btn kind="open" size="sm" variant={readVariant} onClick={() => setShowDiff(true)} data-testid="sign-off-open-diff">
                Read the diff here
              </Btn>
            )}
          </div>
        ) : row.diffUrl && deciding ? (
          <Btn kind="open" size="sm" variant={readVariant} href={row.diffUrl} data-testid="sign-off-open-diff">
            Open the diff
          </Btn>
        ) : null}
      </div>

      <div className="space-y-1" data-testid="sign-off-why">
        <h3 className="ground-word text-fg">Why the AI review held it</h3>
        {why ? (
          // The AI review's own words, labelled as such (walk r9 #38); code in <code>, nothing else rendered.
          // First line on screen, the whole review one click away (text walls round 2, owner 2026-12-15).
          <details className="group text-sm text-fg" data-testid="fixes-held-review-box">
            <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              <span className="line-clamp-2 group-open:line-clamp-none" data-testid="fixes-held-review">
                <span className="text-fg-secondary">AI reviewer: </span>
                {renderInlineCode(why)}
              </span>
              <span className="text-sm font-medium text-link group-open:hidden">Show the review</span>
            </summary>
          </details>
        ) : (
          <p className="text-sm text-fg-secondary">The review stored no reason for this fix. Read the diff.</p>
        )}
      </div>

      <div className="space-y-1" data-testid="sign-off-look-for">
        {!lookFor.known ? (
          <p className="text-xs text-fg-secondary">Not shown: this server did not send the review's findings. Read the whole diff.</p>
        ) : lookFor.items.length === 0 ? (
          <p className="text-xs text-fg-secondary">The review named nothing to look at in particular. Read the whole diff.</p>
        ) : (
          <fieldset>
            <legend className="ground-word text-fg">
              <span className="inline-flex items-center gap-1.5">
                {lookFor.items.length === 1 ? 'Look for this in the diff' : `Look for these ${lookFor.items.length} things in the diff`}
                <InfoHint content="Tick them off as you read. The ticks are only for you: they save nothing and approve nothing." />
              </span>
            </legend>
            {lookFor.items.some((i) => i.source === 'finding') ? <p className="text-sm text-fg-secondary">In the AI reviewer's own words.</p> : null}
            {lookFor.items.map((item) => {
              const [first, rest] = firstSentence(item.text)
              return (
              <label key={item.key} className="flex cursor-pointer items-start gap-2 border-b border-rule-subtle py-2 text-sm text-fg last:border-b-0 max-sm:min-h-10" data-testid="sign-off-look-item" data-source={item.source}>
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0 accent-brand"
                  checked={looked.has(item.key)}
                  onChange={(e) => toggleLooked(item.key, e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="font-semibold">{renderInlineCode(first)}</span>
                  {renderInlineCode(rest)}
                  {item.where ? <code className="mt-0.5 block font-mono text-2xs break-all text-fg-secondary">{item.where}</code> : null}
                </span>
              </label>
              )
            })}
          </fieldset>
        )}
      </div>

      {row.note ? <p className="text-xs text-fg-secondary">Note: {row.note}</p> : null}
      {deciding ? (
        <p className="text-sm text-fg-secondary" data-testid="sign-off-what-happens">
          {maySettle ? (row.pending ? 'Fine lets it ship. ' : 'Fine keeps it as it shipped. ') : null}Needs a fix opens the bug again with your note.
        </p>
      ) : null}
      {/* The decisions stay in view while the pane is read; Revert it sits apart, at the far end (ADR 0147). */}
      {/* mushi-mushi-allowlist: a sticky decision bar, not a card: opaque so the pane scrolls under it, its bottom corners the panel's own */}
      <div className={`flex flex-wrap items-center gap-2 border-t bg-surface-raised ${inPane ? PANE_FOOT : 'panel-bleed -mb-3 rounded-b-md border-rule-subtle px-4 py-2 lg:sticky lg:bottom-0'}`} data-launcher-clear={phone && inPane ? 'foot' : undefined} data-testid="sign-off-decide">
      {gone ? <p className="text-sm text-fg-secondary" role="status" data-testid="sign-off-gone">This fix is no longer in this list. Open the bug to see where it stands now.</p> : null}
      {/* A note being written stays when the fix leaves the list: it can still be copied into the bug. */}
      {(gone ? note.trim() !== '' : canEditProject && heldUnread(row)) ? (
        <>
          {gone || step === 'note' || (step === 'saving' && note) ? (
            <div className="flex w-full max-w-xl flex-col gap-1.5">
              <Textarea
                label="What needs fixing"
                rows={2}
                maxLength={2000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                data-testid="fixes-held-note"
              />
              {gone ? <span className="inline-flex items-center gap-1.5 text-sm text-fg-secondary"><CopyButton value={note} label="Copy your note" /><span aria-hidden="true">Copy your note</span></span> : (
              <div className="flex flex-wrap gap-2">
                <Btn kind="fix" size="sm" loading={step === 'saving'} disabled={note.trim().length < 3} onClick={() => void decide('needs_fix')}>
                  Reopen the bug
                </Btn>
                <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setStep('idle')}>
                  Cancel
                </Btn>
              </div>
              )}
            </div>
          ) : (
            <>
              <Btn kind="fix" size="sm" variant="ghost" disabled={step === 'saving'} onClick={() => setStep('note')} data-testid="fixes-held-needs-fix">
                Needs a fix
              </Btn>
              {maySettle ? (
                <Btn kind="save" size="sm" variant="ghost" loading={step === 'saving'} onClick={() => void decide('fine')} data-testid="fixes-held-fine">
                  I read it: fine
                </Btn>
              ) : (
                <span className="text-sm text-fg-secondary" data-testid="sign-off-who-settles">Only an owner or admin can say it is fine.</span>
              )}
            </>
          )}
        </>
      ) : null}
      {message ? (
        <p className="text-xs text-fg-secondary" role="status">
          {message}
        </p>
      ) : null}
      {!gone && !row.pending && maySettle ? <RevertIt row={row} /> : null}
      {!gone && !canEditProject ? <ReadOnlyLine /> : null}
      </div>
    </section>
  )
}

/**
 * "Revert it" (review r4 §6.3): a reason, "Verify it's you", then the console's one revert path opens a
 * revert pull request. A fix that shipped in a batch with others that changed the same files names
 * them first; reverting them too is a second, explicit choice. Nothing merges here.
 */
function RevertIt({ row }: { row: HeldFixRow }) {
  const proof = useVerifyItsYou()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<RollbackResult | null>(null)
  const go = async (alsoUndo: string[] = []) => {
    setBusy(true)
    const res = await withPersonProof(
      proof.ask,
      { title: "Verify it's you: revert this fix", action: 'revert a fix', items: [heldItemWords(row)], gate: true },
      (withProof) => revertFix(row.attemptId, reason.trim(), alsoUndo, { personProof: withProof }),
    )
    setBusy(false)
    if (!res) return
    setResult(res.ok && res.data ? res.data : { ok: false, headline: res.error?.message ?? 'The revert could not start.', steps: [], revertPrUrl: null, deployRunUrl: null })
  }
  const reasonOk = reason.trim().length >= 3 && reason.trim().length <= 300
  return (
    <div className={open || result ? 'w-full border-t border-rule-subtle pt-2' : 'ml-auto'} data-testid="sign-off-revert">
      {proof.dialog}
      {result?.revertPrUrl ? (
        <p className="text-xs text-fg" role="status">
          {result.headline}{' '}
          <a href={result.revertPrUrl} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
            Open the revert pull request
          </a>
        </p>
      ) : !open ? (
        <Btn kind="destructive" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid="sign-off-revert-open">
          Revert it
        </Btn>
      ) : (
        <div className="flex w-full max-w-xl flex-col gap-1.5">
          <Textarea label="Why revert it (kept in the audit log)" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="sign-off-revert-reason" />
          {result?.needsConfirm && result.alsoUndoes?.length ? (
            <p className="text-xs text-warn-foreground" data-testid="sign-off-revert-also">
              {`It shipped in a batch with ${result.alsoUndoes.length === 1 ? '1 other fix' : `${result.alsoUndoes.length} other fixes`} that changed the same files: ${result.alsoUndoes.map((o) => o.title).slice(0, 3).join('; ')}. Reverting it reverts ${result.alsoUndoes.length === 1 ? 'that one' : 'those'} too.`}
            </p>
          ) : result && !result.ok ? (
            <p className="text-xs text-danger" role="status">{result.headline}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {result?.needsConfirm && result.alsoUndoes?.length ? (
              <Btn kind="destructive" size="sm" loading={busy} disabled={!reasonOk} onClick={() => void go(result.alsoUndoes!.map((o) => o.id))}>
                Revert all of them
              </Btn>
            ) : (
              <Btn kind="destructive" size="sm" loading={busy} disabled={!reasonOk} onClick={() => void go()} data-testid="sign-off-revert-go">
                Open a revert pull request
              </Btn>
            )}
            <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Btn>
          </div>
        </div>
      )}
    </div>
  )
}
