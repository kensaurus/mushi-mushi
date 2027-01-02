/**
 * FILE: apps/admin/src/components/pipeline/WhoPaysSection.tsx
 * PURPOSE: "Who pays" on a worker with several Cursor accounts (ADR 0109), in
 *          its machine's card on Pipeline → Workers: one row per account with
 *          its meters, its reset and its state; one sentence that says who
 *          pays now and who is next; and, for the machine's owner, the order,
 *          where each account stops, "Stop" per account and "Stop all".
 *
 *          The machine sends each new Cursor run to the first account in this
 *          order that still has room; a spent account is skipped until it
 *          resets. Runs already going finish on the account they started on.
 *          Every save is audited (server side, before it applies).
 */

import { useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { Btn, Checkbox, Input } from '../ui'
import { Details } from '../ui/Details'
import { BarCell } from '../signal/BarCell'
import { StatusPill } from '../signal/StatusMark'
import { useToast } from '../../lib/toast'
import { putAccountRouting, type WorkerHost } from '../../lib/workers'
import {
  ACCOUNT_STATE,
  effectiveOrder,
  isAutoOrder,
  meterTone,
  moveAccount,
  payingSentence,
  resetLabel,
  routingDraft,
  sameRouting,
  setAutoOrder,
  usageText,
  workerAccounts,
  type AccountRouting,
  type AccountRoutingEntry,
  type WorkerAccount,
} from '../../lib/whoPays'
import { HelpNote } from '../ui/HelpNote'

function Meter({ label, used, cap, testId }: { label: string; used: number | null; cap: number; testId: string }) {
  if (used === null) return null
  return (
    <span className="inline-flex items-center gap-1" data-testid={testId}>
      <span>{label}</span>
      <BarCell value={Math.min(used, 100)} max={100} tone={meterTone(used, cap)} text={`${Math.round(used)}%`} label={`${label}: ${Math.round(used)}% used, stops at ${cap}%`} />
    </span>
  )
}

function AccountRow({
  account,
  entry,
  index,
  now,
  testId,
}: {
  account: WorkerAccount
  entry: AccountRoutingEntry
  index: number
  now: number
  testId: string
}) {
  const state = entry.enabled ? ACCOUNT_STATE[account.state] : ACCOUNT_STATE.stopped
  const rowId = `${testId}-${account.id}`
  return (
    <li className="space-y-1 py-1.5" data-testid={rowId} data-state={entry.enabled ? account.state : 'stopped'}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="w-4 text-right tabular-nums text-fg-faint" aria-label={`number ${index + 1} in the order`}>
          {index + 1}
        </span>
        <span className="font-medium text-fg">{account.id}</span>
        {account.email && <span className="text-fg-faint">{account.email}</span>}
        <StatusPill status={state.status} label={state.label} />
        {account.running > 0 && <span data-testid={`${rowId}-running`}>{account.running} running</span>}
        <span className="text-fg-faint">{resetLabel(account.resetAt, now)}</span>
        {account.onDemand?.enabled && <span className="text-fg-secondary">on-demand billing is on: stops 1 point early</span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-6">
        {account.first !== null && account.other !== null ? (
          <>
            <Meter label="Cursor's models" used={account.first} cap={entry.capFirst} testId={`${rowId}-first`} />
            <Meter label="Other models" used={account.other} cap={entry.capOther} testId={`${rowId}-other`} />
          </>
        ) : (
          <span data-testid={`${rowId}-usage`}>{usageText(account)}</span>
        )}
      </div>
    </li>
  )
}

/**
 * The owner's controls for one account, inside "Change the order and limits" (2026-12-05): on the
 * read view they put two number fields, a Stop button per account, two options, Save and Stop all
 * beside the meters, and "Stop Cursor's at %" broke over two lines at 1440.
 */
function AccountLimitsRow({
  account,
  entry,
  index,
  count,
  manual,
  testId,
  onChange,
  onMove,
}: {
  account: WorkerAccount
  entry: AccountRoutingEntry
  index: number
  count: number
  /** The owner set their own order: Up and Down move it. */
  manual: boolean
  testId: string
  onChange: (e: AccountRoutingEntry) => void
  onMove: (dir: -1 | 1) => void
}) {
  const rowId = `${testId}-${account.id}`
  return (
    <li className="space-y-1 py-1.5" data-testid={`${rowId}-limits`}>
      <span className="font-medium text-fg">
        {index + 1}. {account.id}
      </span>
      <div className="flex flex-wrap items-end gap-2">
        {manual && (
          <>
            <Btn kind="save" glyph="none" size="sm" variant="ghost" disabled={index === 0} onClick={() => onMove(-1)} aria-label={`Move ${account.id} up`} data-testid={`${rowId}-up`}>
              Up
            </Btn>
            <Btn kind="save" glyph="none" size="sm" variant="ghost" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={`Move ${account.id} down`} data-testid={`${rowId}-down`}>
              Down
            </Btn>
          </>
        )}
        {/* Named like the meters, wide enough for one line. */}
        <div className="w-48">
          <Input id={`${rowId}-cap-first-input`} label="Cursor's models: stop at %" type="number" min={50} max={100} value={entry.capFirst} onChange={(e) => onChange({ ...entry, capFirst: Number(e.target.value) })} data-testid={`${rowId}-cap-first`} />
        </div>
        <div className="w-48">
          <Input id={`${rowId}-cap-other-input`} label="Other models: stop at %" type="number" min={50} max={100} value={entry.capOther} onChange={(e) => onChange({ ...entry, capOther: Number(e.target.value) })} data-testid={`${rowId}-cap-other`} />
        </div>
        {/* A draft change like the fields: Save is the one primary. */}
        <Btn kind={entry.enabled ? 'destructive' : 'save'} size="sm" variant="ghost" onClick={() => onChange({ ...entry, enabled: !entry.enabled })} data-testid={`${rowId}-toggle`}>
          {entry.enabled ? 'Stop this account' : 'Use this account again'}
        </Btn>
      </div>
    </li>
  )
}

/** Who pays on this machine. Renders nothing for a machine with one sign-in (no accounts reported). */
export function WhoPaysSection({ host, now, onChanged }: { host: WorkerHost; now: number; onChanged: () => void }) {
  const accounts = workerAccounts(host.status)
  const saved = routingDraft(accounts, host.accountRouting ?? null)
  // Null until the owner edits: until then the rows follow the machine's latest report.
  const [draft, setDraft] = useState<AccountRouting | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmStopAll, setConfirmStopAll] = useState(false)
  const [reason, setReason] = useState('')
  const toast = useToast()
  if (!accounts.length) return null
  const testId = `worker-host-${host.id}-who-pays`
  const owner = host.mine && !host.revoked
  const current = draft ?? saved
  const shown = owner ? current : saved
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const changed = draft !== null && !sameRouting(draft, saved)
  const auto = isAutoOrder(shown)
  const ordered = effectiveOrder(accounts, shown)
  const waitWhy = typeof host.status.waitWhy === 'string' ? host.status.waitWhy : null

  const save = async (next: AccountRouting, why?: string) => {
    setBusy(true)
    const res = await putAccountRouting(host.id, next, why)
    setBusy(false)
    ;(res.ok ? toast.success : toast.error)(res.message)
    if (res.ok) {
      setDraft(null)
      onChanged()
    }
    return res.ok
  }

  return (
    <section className="space-y-1 text-2xs text-fg-muted" data-testid={testId} aria-label={`Who pays on ${host.hostname}`}>
      <p className="text-fg" data-testid={`${testId}-sentence`}>
        <span className="font-medium">Who pays: </span>
        {payingSentence(accounts, shown, waitWhy)}
      </p>
      <ol className="divide-y divide-edge-subtle">
        {ordered.map((entry, i) => {
          const account = byId.get(entry.id)
          if (!account) return null
          return <AccountRow key={entry.id} account={account} entry={entry} index={i} now={now} testId={testId} />
        })}
      </ol>
      {/* Who pays stays on screen as one line; the terms caveat sits in the (i) (text walls round 3, regression fix). */}
      <HelpNote lead={<>Each account here pays only for this machine owner&apos;s apps.</>} data-testid={`${testId}-terms`}>
          Usage is read with Cursor&apos;s own usage call, which Cursor does not document. We found nothing in Cursor&apos;s terms about one person using several accounts, which does not mean it is allowed: check your plan&apos;s terms.
        </HelpNote>
      {owner ? (
        <div className="flex flex-wrap items-start gap-x-3 gap-y-1 pt-1">
          {/* The order, the limits and Stop per account fold under one line (live walk 2026-12-05); the
              rows above stay the read view. Stop all, the emergency stop, stays in view. */}
          <Details summary={changed ? 'Change the order and limits (not saved yet)' : 'Change the order and limits'} defaultOpen={changed} className="min-w-0 flex-1" testId={`${testId}-edit`}>
            <ol className="divide-y divide-edge-subtle">
              {ordered.map((entry, i) => {
                const account = byId.get(entry.id)
                if (!account) return null
                return (
                  <AccountLimitsRow
                    key={entry.id}
                    account={account}
                    entry={entry}
                    index={i}
                    count={ordered.length}
                    manual={!auto}
                    testId={testId}
                    onChange={(e) => setDraft({ ...current, accounts: current.accounts.map((x) => (x.id === e.id ? e : x)) })}
                    onMove={(dir) => setDraft(moveAccount(current, accounts, entry.id, dir))}
                  />
                )
              })}
            </ol>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <span data-testid={`${testId}-auto`}>
                <Checkbox label="Spend the account that resets first (recommended)" checked={auto} onChange={(v) => setDraft(setAutoOrder(current, accounts, v))} />
              </span>
              <Checkbox label="If no meter can be read, still use the first account (last resort)" checked={current.allowUnmetered} onChange={(v) => setDraft({ ...current, allowUnmetered: v })} />
              <Btn kind="save" size="sm" variant="primary" disabled={!changed} loading={busy && !confirmStopAll} onClick={() => void save(current)} data-testid={`${testId}-save`}>
                Save order and limits
              </Btn>
            </div>
          </Details>
          {saved.paused ? (
            <Btn kind="save" glyph="undo" size="sm" variant="ghost" loading={busy} onClick={() => void save({ ...current, paused: false })} data-testid={`${testId}-resume`}>
              Use the accounts again
            </Btn>
          ) : (
            <Btn kind="destructive" glyph="stop" size="sm" variant="danger" onClick={() => setConfirmStopAll(true)} data-testid={`${testId}-stop-all`}>
              Stop all accounts
            </Btn>
          )}
        </div>
      ) : (
        <p className="text-fg-faint">Only the machine&apos;s owner changes the order and limits.</p>
      )}
      {confirmStopAll && (
        <ConfirmDialog confirmKind="destructive"
          title={`Stop every Cursor account on ${host.hostname}`}
          body="No new Cursor run starts on this machine until you use the accounts again. Runs already going finish. This is recorded in the audit log."
          confirmLabel="Stop all accounts"
          tone="danger"
          loading={busy}
          onConfirm={async () => {
            // Not stopped: the question stays open with what was typed.
            if (!(await save({ ...current, paused: true }, reason.trim() || undefined))) return
            setConfirmStopAll(false)
            setReason('')
          }}
          onCancel={() => setConfirmStopAll(false)}
        >
          <Input id={`${testId}-reason`} label="Why (optional, kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />
        </ConfirmDialog>
      )}
    </section>
  )
}
