/**
 * FILE: apps/admin/src/components/signoffs/SignOffInbox.tsx
 * PURPOSE: The Sign-offs inbox (owner's North Star UI spec, 2026-12-14, §3.4, P2): a queue of held
 *          fixes on the left and the selected one on the right, with
 *            1. why the AI review held it, in one paragraph (the review's own words, labelled);
 *            2. up to 3 things to look at in the diff, as checkboxes (lib/signOffs.ts
 *               signOffLookFor: the review's findings, then the high-risk files; never padded);
 *            3. the decisions the page already had: "I read it: fine" and "Needs a fix" (R4-2,
 *               unchanged), and "Revert it", which opens the fix's own page where the existing
 *               revert lives (FixQualityPanel). No new decision here.
 *          and how long the diff takes to read (G9, ADR 0124's buckets).
 *
 *          The checkboxes are a reading aid kept in this component's state: never sent, and they
 *          never enable or disable a decision. Who may decide, the person proof and the server's
 *          refusals stay where they are (lib/personProof.ts, held-fixes.ts).
 *
 *          The review's text is model output written from untrusted input: shown as text after
 *          "AI reviewer:", inline code as code, never as a link or as instructions.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Checkbox, Textarea } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import { reportDetailPath } from '../../lib/reportUrl'
import { relativeTime } from '../../lib/setupGuideSteps'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { withPersonProof } from '../../lib/personProof'
import { renderInlineCode } from '../qa-coverage/QaProviderGuideCard'
import { fixDeepLinkPath } from '../../lib/fixDeepLink'
import { signOffLookFor, signOffReadTime, signOffWhy } from '../../lib/signOffs'
import {
  decideHeldFixRequest,
  decideResultOf,
  heldItemWords,
  heldPersonWords,
  heldRowState,
  heldShipLine,
  riskLine,
  verdictWords,
  type HeldFixRow,
} from '../../lib/heldFixes'

/** One fix in the queue: pick it for "I read them: fine", or open it in the pane. */
export function SignOffQueueRow({
  row,
  open,
  onOpen,
  ticked = false,
  onTick,
}: {
  row: HeldFixRow
  /** This fix is the one the pane shows. */
  open: boolean
  onOpen: () => void
  /** Ticked for "I read them: fine" (the page's one check for many). */
  ticked?: boolean
  onTick?: (on: boolean) => void
}) {
  const title = row.reportTitle ?? 'Untitled bug'
  return (
    <li
      className={`flex items-start gap-2 py-2 pl-1 pr-2 ${open ? 'bg-surface-raised' : ''}`}
      data-testid="fixes-held-row"
      data-high={row.high ? 'yes' : 'no'}
      data-person={row.person ?? 'none'}
      data-open={open ? 'yes' : 'no'}
    >
      {onTick ? <Checkbox label="Pick" checked={ticked} onChange={onTick} /> : null}
      <button
        type="button"
        onClick={onOpen}
        aria-pressed={open}
        className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-10"
        data-testid="fixes-held-select"
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <StatusWord state={heldRowState(row)} className="shrink-0" />
          <span className="min-w-0 flex-1 basis-40 line-clamp-2 text-sm font-medium text-fg" data-testid="fixes-held-title">{title}</span>
        </span>
        <span className="mt-0.5 block text-xs text-fg-secondary">
          {heldShipLine(row)}
          {row.cameBack ? <span className="font-medium text-danger"> · Came back after shipping</span> : null}
          {row.high ? <span className="font-medium text-danger">{row.riskUnknown ? ' · Risk unknown' : ' · High risk'}</span> : null}
          {/* The time only when known: the pane says why it is not, once, instead of on every row. */}
          {row.readBucket ? ` · ${signOffReadTime(row)}` : null}
        </span>
      </button>
    </li>
  )
}

/** The selected fix: why it was held, what to look at, and the decisions (spec §3.4). */
export function SignOffDetail({ row, projectId, onDone }: { row: HeldFixRow; projectId: string; onDone: () => void }) {
  const [step, setStep] = useState<'idle' | 'note' | 'saving'>('idle')
  const proof = useVerifyItsYou()
  const [note, setNote] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  // The reading aid: which "look for" items the person ticked. Local only; reset per fix (the page keys this by fix).
  const [looked, setLooked] = useState<ReadonlySet<string>>(() => new Set())
  const risk = riskLine(row)
  const when = relativeTime(row.shippedAt)
  const why = signOffWhy(row)
  const lookFor = signOffLookFor(row)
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
  const toggleLooked = (key: string, on: boolean) =>
    setLooked((prev) => {
      const next = new Set(prev)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  return (
    <section aria-label="Selected fix" className="min-w-0 space-y-3 rounded-sm border border-edge-subtle p-3" data-testid="sign-off-detail">
      {proof.dialog}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <StatusWord state={heldRowState(row)} className="shrink-0" />
          <Link to={reportDetailPath(row.reportId, projectId, { from: 'fixes' })} className="min-w-0 flex-1 basis-48 text-base font-semibold text-fg hover:underline">
            {row.reportTitle ?? 'Untitled bug'}
          </Link>
          {row.diffUrl ? (
            <Btn kind="open" size="sm" variant="link" href={row.diffUrl}>
              Open the diff
            </Btn>
          ) : null}
        </div>
        <p className="text-xs text-fg-secondary">
          {heldShipLine(row)}
          {when ? `, ${when}` : ''}. {verdictWords(row.verdict)}. {heldPersonWords(row)}.
          {row.cameBack ? <span className="font-medium text-danger"> The bug came back after it shipped.</span> : null}
        </p>
        {risk ? (
          <p className="text-xs font-medium text-danger" data-testid="fixes-held-risk">
            {risk}
          </p>
        ) : null}
        <p className="text-xs text-fg-secondary" data-testid="sign-off-read-time">
          {signOffReadTime(row)}
        </p>
      </div>

      <div className="space-y-1" data-testid="sign-off-why">
        <h3 className="text-sm font-semibold text-fg">Why the AI review held it</h3>
        {why ? (
          // The AI review's own words, labelled as such (walk r9 #38); code in <code>, nothing else rendered.
          <p className="text-sm text-fg" data-testid="fixes-held-review">
            <span className="text-fg-faint">AI reviewer: </span>
            {renderInlineCode(why)}
          </p>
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
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-semibold text-fg">
              {lookFor.items.length === 1 ? 'Look for this in the diff' : `Look for these ${lookFor.items.length} things in the diff`}
            </legend>
            {lookFor.items.map((item) => (
              <label key={item.key} className="flex cursor-pointer items-start gap-2 text-sm text-fg max-sm:min-h-10" data-testid="sign-off-look-item" data-source={item.source}>
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0 accent-brand"
                  checked={looked.has(item.key)}
                  onChange={(e) => toggleLooked(item.key, e.target.checked)}
                />
                <span className="min-w-0">
                  {item.source === 'finding' ? <span className="text-fg-faint">AI reviewer: </span> : null}
                  {renderInlineCode(item.text)}
                  {item.where ? <code className="ml-1 break-all font-mono text-2xs text-fg-secondary">{item.where}</code> : null}
                </span>
              </label>
            ))}
            <p className="text-2xs text-fg-muted">The ticks are for your reading only. They stay on this page and decide nothing.</p>
          </fieldset>
        )}
      </div>

      {row.note ? <p className="text-xs text-fg-secondary">Note: {row.note}</p> : null}
      {row.person === null ? (
        <div className="flex flex-wrap items-start gap-2 border-t border-rule-subtle pt-2">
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
              <Btn kind="open" size="sm" variant="ghost" to={fixDeepLinkPath(row.attemptId)} data-testid="sign-off-revert">
                Revert it
              </Btn>
              <Btn kind="fix" size="sm" variant="ghost" disabled={step === 'saving'} onClick={() => setStep('note')} data-testid="fixes-held-needs-fix">
                Needs a fix
              </Btn>
              <Btn kind="save" size="sm" loading={step === 'saving'} onClick={() => void decide('fine')} data-testid="fixes-held-fine">
                I read it: fine
              </Btn>
              <p className="w-full text-2xs text-fg-muted">Revert it opens the fix's own page, which offers the revert when Mushi Mushi can make one.</p>
            </>
          )}
        </div>
      ) : null}
      {message ? (
        <p className="text-xs text-fg-secondary" role="status">
          {message}
        </p>
      ) : null}
    </section>
  )
}
