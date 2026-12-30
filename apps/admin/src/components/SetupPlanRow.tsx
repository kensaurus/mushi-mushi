/**
 * FILE: apps/admin/src/components/SetupPlanRow.tsx
 * PURPOSE: One prompt setup on "Waiting for your OK" and in Set up (ADR 0170): the plan an
 *          AI agent made from what the person asked for, or their own answers in Set up. Every setting with its
 *          value before and after and the reason, a tick box to leave one out,
 *          one button that sets them, and one undo afterwards. Nothing is set
 *          until the press; the server takes it only from an owner or admin.
 *          Ask Mushi shows the same row in its answer (AskMushiSetup.tsx).
 */

import { useEffect, useRef, useState } from 'react'
import { Badge, Btn, Callout } from './ui'
import { formatRelative } from './ui/metrics'
import { useEntitlements } from '../lib/useEntitlements'
import { useActiveProjectId } from './ProjectSwitcher'
import { useToast } from '../lib/toast'
import { approvalOutcomeText, decideApproval, setupAskedBy, type Approval } from '../lib/approvals'
import { canUndoSetup, setupColour, setupNotes, setupRows, setupStateText, setupValueText, setupWish, undoSetup, type SetupRow, type SetupValue } from '../lib/setupPlan'

function Value({ set, value }: { set: string; value: SetupValue }) {
  const colour = setupColour(set, value)
  return (
    <span className="wrap-break-word">
      {colour && <span aria-hidden="true" className="mr-1.5 inline-block size-3 rounded-sm border border-edge align-[-1px] forced-color-adjust-none" style={{ backgroundColor: colour }} />}
      {setupValueText(set, value)}
    </span>
  )
}

function Change({ row, ticked, onTick }: { row: SetupRow; ticked: boolean | null; onTick: (on: boolean) => void }) {
  const state = setupStateText(row)
  // The darker value is the one in force: the new one while it waits and once it is set, the old one when it was left out or put back.
  const inForce = row.state === 'out' || row.state === 'back' ? 'was' : row.state === 'changed' || row.state === 'kept' ? null : 'to'
  const ink = (side: 'was' | 'to') => (inForce === side ? 'font-medium' : 'text-fg-secondary')
  const words = (
    <>
      <span className="min-w-0 text-sm font-medium text-fg">{row.what}</span>
      <span className="min-w-0 text-sm text-fg">
        <span className={ink('was')}><span className="sr-only">{state ? 'Before: ' : 'Now: '}</span><Value set={row.set} value={row.was} /></span>
        <span aria-hidden="true" className="px-1.5 text-fg-secondary">→</span>
        <span className={ink('to')}><span className="sr-only">New: </span><Value set={row.set} value={row.to} /></span>
      </span>
      <span className="min-w-0 text-xs text-fg-secondary wrap-break-word">{state ?? row.why}</span>
    </>
  )
  // By the list's own width: in the Ask Mushi drawer the screen is wide and the list is not.
  const grid = 'grid min-w-0 flex-1 gap-x-4 gap-y-0.5 @xl:grid-cols-[12rem_minmax(0,1fr)_minmax(0,1fr)] @xl:items-baseline'
  return (
    <li className="py-1.5" data-testid={`setup-row-${row.set}`}>
      {ticked === null ? (
        <div className={grid}>{words}</div>
      ) : (
        <label className="flex min-h-10 cursor-pointer items-start gap-2.5 sm:min-h-0">
          <input
            type="checkbox"
            checked={ticked}
            onChange={(e) => onTick(e.target.checked)}
            className="mt-0.5 size-4 shrink-0 accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          />
          <span className={`${grid} ${ticked ? '' : 'opacity-60'}`}>{words}</span>
        </label>
      )}
    </li>
  )
}

export function SetupPlanRow({ approval, wishAbove = false, focused, onPressed, onDecided }: { approval: Approval; /** Their own words stand right above: not said twice. */ wishAbove?: boolean; focused: boolean; /** The list this row is in keeps it after the press. */ onPressed?: () => void; onDecided: (after: Approval | null) => void }) {
  const activeProjectId = useActiveProjectId()
  const { projectRole } = useEntitlements()
  // The role is known only for the app that is open; for another one the server decides (lib/fixGate).
  const mayPress = approval.projectId !== activeProjectId || projectRole === null || projectRole === 'owner' || projectRole === 'admin'
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<'set' | 'decline' | 'undo' | null>(null)
  const [answer, setAnswer] = useState<Approval | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const ref = useRef<HTMLLIElement | null>(null)
  const toast = useToast()
  const shown = answer ?? approval
  const waiting = shown.status === 'pending'
  const rows = setupRows(shown)
  const chosen = rows.filter((r) => !left.has(r.set)).map((r) => r.set)

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focused])

  async function decide(decision: 'approve' | 'decline') {
    setBusy(decision === 'approve' ? 'set' : 'decline')
    setFailure(null)
    const res = await decideApproval(approval.id, decision, '', false, chosen.length < rows.length ? chosen : undefined)
    setBusy(null)
    // The server answers a decline without the request.
    const after = res.approval ?? (res.ok && decision === 'decline' ? { ...approval, status: 'declined' as const } : null)
    if (after) setAnswer(after)
    if (res.ok) toast.success(decision === 'approve' ? 'Settings changed' : 'Nothing changed')
    else if (!res.approval || res.approval.status === 'pending') setFailure(res.message)
    // The undo stays in reach: a pressed plan leaves the list of what waits.
    if (res.ok && decision === 'approve') onPressed?.()
    onDecided(after)
  }

  async function undo() {
    setBusy('undo')
    setFailure(null)
    const res = await undoSetup(approval.id)
    setBusy(null)
    if (res.approval) setAnswer(res.approval)
    if (res.ok) toast.success('Undone')
    else setFailure(res.message)
    onDecided(res.approval)
  }

  return (
    <li
      ref={ref}
      data-testid={`approval-${approval.id}`}
      data-focused={focused ? 'true' : undefined}
      // A long plan starts at its wish, clear of the page's top bar.
      className={`flex scroll-mt-16 flex-col gap-1.5 py-2.5 ${focused ? 'row-chosen px-3' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={wishAbove ? 'sr-only' : 'min-w-0 text-sm font-medium text-fg wrap-break-word'}>{setupWish(shown)}</p>
        <Badge tone={waiting ? 'warn' : shown.status === 'failed' ? 'danger' : shown.status === 'approved' && !shown.result?.undoneAt ? 'ok' : 'neutral'}>
          {waiting ? 'Waiting' : shown.status === 'failed' ? 'Not done' : shown.status === 'approved' ? (shown.result?.undoneAt ? 'Undone' : 'Set') : shown.status === 'declined' ? 'Declined' : 'Expired'}
        </Badge>
      </div>
      <p className="text-xs text-fg-secondary">
        {setupAskedBy(shown)} · {formatRelative(shown.createdAt)}
        {waiting ? ` · expires ${formatRelative(shown.expiresAt)}` : ''}
      </p>
      {!waiting && (
        // Above the rows: on a long plan the result and its undo would sit below the screen.
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-fg" data-testid="approval-outcome">{approvalOutcomeText(shown)}</p>
          {mayPress && canUndoSetup(shown) && (
            <Btn kind="quiet" glyph="undo" size="sm" variant="ghost" loading={busy === 'undo'} disabled={busy != null} onClick={() => void undo()}>
              Undo
            </Btn>
          )}
        </div>
      )}
      <ul className="@container flex flex-col divide-y divide-rule-subtle" aria-label="Changes in this plan">
        {rows.map((r) => (
          <Change
            key={r.set}
            row={r}
            ticked={waiting && mayPress ? !left.has(r.set) : null}
            onTick={(on) =>
              setLeft((prev) => {
                const next = new Set(prev)
                if (on) next.delete(r.set)
                else next.add(r.set)
                return next
              })
            }
          />
        ))}
      </ul>
      {(waiting || canUndoSetup(shown)) && setupNotes(shown).map((n) => <p key={n} className="text-xs text-fg-secondary">{n}</p>)}
      {waiting ? (
        mayPress ? (
          <div className="flex flex-wrap items-center gap-2">
            <Btn kind="send" glyph="check" size="sm" variant="primary" loading={busy === 'set'} disabled={busy != null || chosen.length === 0} onClick={() => void decide('approve')}>
              {chosen.length === 0 ? 'Tick at least one' : `Change ${chosen.length} ${chosen.length === 1 ? 'setting' : 'settings'}`}
            </Btn>
            <Btn kind="quiet" size="sm" variant="ghost" loading={busy === 'decline'} disabled={busy != null} onClick={() => void decide('decline')}>
              Change nothing
            </Btn>
          </div>
        ) : (
          <p className="text-xs text-fg-secondary">Only an owner or admin of this app can change these.</p>
        )
      ) : null}
      {failure && <Callout tone="danger">{failure}</Callout>}
    </li>
  )
}
