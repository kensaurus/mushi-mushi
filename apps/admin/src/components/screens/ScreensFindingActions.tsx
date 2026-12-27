/**
 * FILE: apps/admin/src/components/screens/ScreensFindingActions.tsx
 * PURPOSE: What you can do with a finding on Screens (owner's re-check
 *          2026-12-01, R5: "the only action is Open the picture in a new
 *          tab"): Confirm, Not a problem (pick a reason, "capture fault"
 *          among them, with an optional note), Make it a bug, and copy its
 *          address. The verdict is kept per cause, so the same cause on a
 *          later check shows it ("Marked not a problem on 1 Dec") and a "not
 *          a problem" is not counted. A viewer sees the verdict and can copy the
 *          address; the server takes no verdict from a viewer (ux-scorecard.ts).
 *
 * `compact` (the "Fix these first" rows, ADR 0081): the three verdicts stay
 * buttons on the row's line, "Copy its address" moves under More, and the
 * parts lay out in the row itself (`display: contents`), so the "why" form
 * takes a full line under the row instead of widening the buttons' column.
 *
 * Data: PUT/DELETE /v1/admin/projects/:pid/ux-scorecard-marks; "Make it a
 *       bug" files the one cause through POST …/ux-scorecard/:runId/file
 *       ({ causes: [cause], cap: 1, chosen: true }), which keeps the verdict.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { MoreActionsMenu } from '../signal/MoreActionsMenu'
import { FindingWhyDrawer } from './FindingWhyDrawer'
import { apiFetchMutate } from '../../lib/supabase'
import { useEntitlements } from '../../lib/useEntitlements'
import { NOT_A_PROBLEM_REASONS, screensDate, type NotAProblemReason, type UxScorecardCause } from '../../lib/uxScorecard'

/**
 * Pure: the line a marked finding shows. A bug whose fix shipped says so, with
 * the PR (owner 2026-12-04: shipped fixes stayed "Made a bug" in red): after
 * the check, "check again to confirm"; before it, the fix did not clear it.
 * `checkedAt`: when the check shown started. `short`: a list row, where the title needs the width.
 */
export function markLine(mark: NonNullable<UxScorecardCause['mark']>, checkedAt?: string | null, short = false): string {
  const on = screensDate(mark.at)
  if (mark.verdict === 'confirmed') return `Marked a real problem${on ? ` on ${on}` : ''}`
  if (mark.verdict === 'bug' && mark.fixed) {
    const pr = mark.fixed.pr ? `Fixed in PR #${mark.fixed.pr}` : 'Marked fixed'
    const when = mark.fixed.at ? screensDate(mark.fixed.at) : ''
    const after = !mark.fixed.at || !checkedAt || Date.parse(mark.fixed.at) > Date.parse(checkedAt)
    if (short) {
      // Shipped is what is known here (ADR 0139). The row links the pull request beside this line;
      // without an address the number is said here.
      const what = !mark.fixed.pr ? pr : mark.fixed.url ? 'Fix shipped' : `PR #${mark.fixed.pr} shipped`
      return `${what}${after ? ', not checked again' : ', but still seen'}`
    }
    return after ? `${pr}${when ? ` on ${when}` : ''}. Check again to confirm` : `${pr} on ${when}, but still seen on this check`
  }
  if (mark.verdict === 'bug') return `Made a bug${on ? ` on ${on}` : ''}`
  const why = NOT_A_PROBLEM_REASONS.find((r) => r.id === mark.reason)?.label.split(':')[0]?.toLowerCase()
  return `Marked not a problem${on ? ` on ${on}` : ''}${why ? ` (${why})` : ''}`
}

/** Pure: the address that opens this finding again: its check, its screen, the finding. @internal Exported for tests. */
export function findingAddress(href: string, at: { check: string; screen?: string | null; finding: string }): string {
  const u = new URL(href)
  for (const k of ['run', 'causes', 'view']) u.searchParams.delete(k)
  u.searchParams.set('check', at.check)
  if (at.screen) u.searchParams.set('screen', at.screen)
  else u.searchParams.delete('screen')
  u.searchParams.set('finding', at.finding)
  return u.toString()
}

/** One part of the compact verdict control: text weight, 32 px tall (40 on a phone), a visible focus ring. */
const SEGMENT =
  'inline-flex min-h-8 items-center px-2.5 text-xs font-medium text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/60 disabled:opacity-50 max-sm:min-h-10'

export function ScreensFindingActions({
  projectId,
  runId,
  cause,
  screenKey,
  onChanged,
  compact = false,
  lead = false,
  checkedAt = null,
}: {
  projectId: string
  /** The check this finding is shown in. */
  runId: string
  cause: UxScorecardCause
  /** The screen it is shown on, when it is opened from one. */
  screenKey?: string | null
  /** A verdict was saved or taken back: read the check again. */
  onChanged: () => void
  /** A list row: copy under More, laid out in the caller's flex row. */
  compact?: boolean
  /** This verdict is the page's one filled button. */
  lead?: boolean
  /** When the check shown started: a fix that shipped after it says "check again to confirm". */
  checkedAt?: string | null
}) {
  const { canEditProject } = useEntitlements()
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState<NotAProblemReason>('capture_fault')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const mark = cause.mark ?? null
  const path = `/v1/admin/projects/${projectId}/ux-scorecard-marks`
  const id = `finding-${cause.patternKey.replace(/[^a-z0-9_-]/gi, '-')}`

  const save = async (verdict: 'confirmed' | 'not_a_problem') => {
    setBusy(verdict)
    setError(null)
    const r = await apiFetchMutate(path, {
      method: 'PUT',
      body: JSON.stringify({
        patternKey: cause.patternKey,
        dimension: cause.dimension,
        title: cause.title.slice(0, 300),
        verdict,
        ...(verdict === 'not_a_problem' ? { reason, ...(note.trim() ? { note: note.trim().slice(0, 500) } : {}) } : {}),
        run: runId,
        ...(screenKey ? { screen: screenKey } : {}),
      }),
    })
    setBusy(null)
    if (!r.ok) {
      setError(r.error?.message ?? 'Your verdict was not saved. Try again.')
      return
    }
    setAsking(false)
    onChanged()
  }

  const undo = async () => {
    setBusy('undo')
    setError(null)
    const r = await apiFetchMutate(path, { method: 'DELETE', body: JSON.stringify({ patternKey: cause.patternKey }) })
    setBusy(null)
    if (!r.ok) setError(r.error?.message ?? 'It was not taken back. Try again.')
    else onChanged()
  }

  const makeBug = async () => {
    setBusy('bug')
    setError(null)
    const r = await apiFetchMutate<{ filed?: Array<{ reportId: string }>; updated?: Array<{ reportId: string }>; skipped?: Array<{ reason: string }> }>(
      `/v1/admin/projects/${projectId}/ux-scorecard/${encodeURIComponent(runId)}/file`,
      { method: 'POST', body: JSON.stringify({ causes: [cause], cap: 1, chosen: true }) },
    )
    setBusy(null)
    const made = r.ok ? (r.data?.filed?.[0] ?? r.data?.updated?.[0]) : null
    if (!made) {
      setError(r.ok ? `No bug was made: ${r.data?.skipped?.[0]?.reason ?? 'Mushi Mushi did not say why'}.` : (r.error?.message ?? 'No bug was made. Try again.'))
      return
    }
    onChanged()
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(findingAddress(window.location.href, { check: runId, screen: screenKey, finding: cause.patternKey }))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('The address could not be copied. Copy it from the address bar.')
    }
  }

  const link = 'inline-flex min-h-8 items-center rounded-md px-2 text-xs font-medium text-brand hover:bg-surface-overlay hover:underline disabled:opacity-50 max-sm:min-h-10'
  return (
    <div className={compact ? 'contents' : 'flex flex-col gap-2'} data-testid="finding-actions">
      {mark ? (
        <p className={`flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary ${compact ? 'min-w-0 max-sm:flex-1 sm:shrink-0' : ''}`} data-testid="finding-mark">
          <span className="font-medium text-fg" title={compact ? markLine(mark, checkedAt) : undefined} data-testid={mark.fixed ? 'finding-fixed' : undefined}>
            {markLine(mark, checkedAt, compact)}
          </span>
          {mark.note ? <span>“{mark.note}”</span> : null}
          {mark.fixed?.url && mark.fixed.pr ? (
            <a className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2" href={mark.fixed.url} target="_blank" rel="noreferrer">
              PR #{mark.fixed.pr}
            </a>
          ) : null}
          {mark.verdict === 'bug' && mark.reportId ? (
            <Link className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2" to={`/reports/${mark.reportId}`}>
              Open the bug
            </Link>
          ) : null}
          {mark.verdict !== 'bug' && canEditProject ? (
            <button type="button" className={link} onClick={() => void undo()} disabled={busy != null}>
              {busy === 'undo' ? 'Taking it back…' : 'Undo'}
            </button>
          ) : null}
        </p>
      ) : (
        // On a phone the verdicts fill one line; the menu then shares the next with the row's toggle.
        <div className={`flex flex-wrap items-center gap-1.5 ${compact ? 'max-sm:contents sm:shrink-0' : 'gap-x-3!'}`}>
          {!canEditProject ? null : compact ? (
            // In a list row the three verdicts are one quiet segmented control (ADR 0081,
            // 2026-12-02): three outlined buttons per row read louder than the problem itself.
            <div role="group" aria-label="Your verdict" className="inline-flex divide-x divide-edge-subtle overflow-hidden rounded-md border border-edge-subtle">
              <button type="button" className={SEGMENT} onClick={() => void save('confirmed')} disabled={busy != null} aria-busy={busy === 'confirmed'} data-testid="finding-confirm" title="Yes, this is a real problem">
                {busy === 'confirmed' ? 'Saving…' : 'Real problem'}
              </button>
              <button type="button" className={SEGMENT} onClick={() => setAsking((v) => !v)} disabled={busy != null} aria-expanded={asking} aria-controls={`${id}-why`} data-testid="finding-not-a-problem">
                Not a problem
              </button>
              <button type="button" className={SEGMENT} onClick={() => void makeBug()} disabled={busy != null} aria-busy={busy === 'bug'} data-testid="finding-make-bug" title="Put it under Bugs, so it can be fixed">
                {busy === 'bug' ? 'Filing…' : 'Make it a bug'}
              </button>
            </div>
          ) : (
            <>
              <Btn kind="triage" glyph="check" size="sm" variant={lead ? 'primary' : 'ghost'} onClick={() => void save('confirmed')} loading={busy === 'confirmed'} disabled={busy != null} data-testid="finding-confirm" title="Yes, this is a real problem">
                Real problem
              </Btn>
              <Btn kind="triage" glyph="cross" size="sm" variant="link" className="text-fg!" onClick={() => setAsking((v) => !v)} disabled={busy != null} aria-expanded={asking} aria-controls={`${id}-why`} data-testid="finding-not-a-problem">
                Not a problem
              </Btn>
              <Btn kind="triage" glyph="flag" size="sm" variant="link" className="text-fg!" onClick={() => void makeBug()} loading={busy === 'bug'} disabled={busy != null} data-testid="finding-make-bug" title="Put it under Bugs, so it can be fixed">
                Make it a bug
              </Btn>
            </>
          )}
          {compact ? (
            <MoreActionsMenu
              label="This problem"
              testId="finding-more"
              actions={[{ key: 'copy', label: copied ? 'Address copied' : 'Copy its address', onSelect: () => void copy(), testId: 'finding-copy-link' }]}
            />
          ) : null}
          {/* The menu closes on a pick, so the copy is confirmed beside it. */}
          {compact && copied ? (
            <span role="status" className="text-xs text-fg-muted">
              Address copied
            </span>
          ) : null}
          {compact ? null : (
            <Btn kind="bring" glyph="copy" size="sm" variant="link" onClick={() => void copy()} title="Copy its address" data-testid="finding-copy-link">
              <span role="status">{copied ? 'Address copied' : 'Copy link'}</span>
            </Btn>
          )}
        </div>
      )}
      <FindingWhyDrawer
        open={asking && !mark}
        onClose={() => setAsking(false)}
        id={id}
        reason={reason}
        note={note}
        busy={busy != null}
        onReason={setReason}
        onNote={setNote}
        onSave={() => void save('not_a_problem')}
        error={asking ? error : null}
      />
      {error && !asking ? (
        <p className={`text-xs text-danger ${compact ? 'basis-full' : ''}`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
