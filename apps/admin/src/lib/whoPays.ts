/**
 * FILE: apps/admin/src/lib/whoPays.ts
 * PURPOSE: "Who pays" on a worker with several Cursor accounts (ADR 0109):
 *          what each account's meter says, the order the machine spends them
 *          in, and one sentence that says which account pays now and which is
 *          next. Pure, so the words are tested without rendering.
 *
 *          The meters come from the machine's heartbeat (status.accounts); the
 *          order, caps and stops from its owner (GET /v1/admin/work/lanes →
 *          host.accountRouting, saved with PUT /v1/admin/work/hosts/:id/accounts).
 */

import type { RunStatus } from '../components/signal/StatusMark'

const ACCOUNT_STATES = ['ready', 'spent', 'stopped', 'signed_out', 'cooling', 'on_demand', 'unknown', 'no_key'] as const
export type AccountState = (typeof ACCOUNT_STATES)[number]

/** One Cursor account as the machine last reported it. Percent values are used percent; null = not read. */
export interface WorkerAccount {
  id: string
  email: string | null
  state: AccountState
  first: number | null
  other: number | null
  total: number | null
  resetAt: string | null
  onDemand: { enabled: boolean; spentCents: number } | null
  plan: string | null
  readAgeSec: number | null
  readError: string | null
  running: number
}

export interface AccountRoutingEntry {
  id: string
  priority: number
  enabled: boolean
  capFirst: number
  capOther: number
}

export interface AccountRouting {
  paused: boolean
  allowUnmetered: boolean
  accounts: AccountRoutingEntry[]
}

const DEFAULT_CAP = 98

/** Each state in a few words, with its mark. */
export const ACCOUNT_STATE: Record<AccountState, { status: RunStatus; label: string }> = {
  ready: { status: 'passed', label: 'has room' },
  spent: { status: 'failed', label: 'spent until it resets' },
  stopped: { status: 'idle', label: 'stopped by you' },
  signed_out: { status: 'failed', label: 'Cursor refused its key' },
  cooling: { status: 'waiting', label: 'rate limited, back in a minute' },
  on_demand: { status: 'failed', label: 'started billing on-demand: stopped' },
  unknown: { status: 'idle', label: 'usage not read' },
  no_key: { status: 'failed', label: 'no key on the machine' },
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The accounts from a host's status, read defensively (an older server or CLI sends none). */
export function workerAccounts(status: Record<string, unknown> | null | undefined): WorkerAccount[] {
  const raw = status?.accounts
  if (!Array.isArray(raw)) return []
  const out: WorkerAccount[] = []
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue
    const a = x as Record<string, unknown>
    if (typeof a.id !== 'string' || !(ACCOUNT_STATES as readonly string[]).includes(String(a.state))) continue
    const od = a.onDemand as { enabled?: unknown; spentCents?: unknown } | null | undefined
    out.push({
      id: a.id,
      email: typeof a.email === 'string' ? a.email : null,
      state: a.state as AccountState,
      first: num(a.first),
      other: num(a.other),
      total: num(a.total),
      resetAt: typeof a.resetAt === 'string' ? a.resetAt : null,
      onDemand: od && typeof od.enabled === 'boolean' ? { enabled: od.enabled, spentCents: num(od.spentCents) ?? 0 } : null,
      plan: typeof a.plan === 'string' ? a.plan : null,
      readAgeSec: num(a.readAgeSec),
      readError: typeof a.readError === 'string' ? a.readError : null,
      running: num(a.running) ?? 0,
    })
  }
  return out
}

/** Every account at the same place: the machine spends the one that resets first (the default). */
export function isAutoOrder(r: AccountRouting): boolean {
  return new Set(r.accounts.map((e) => e.priority)).size <= 1
}

/**
 * The settings to show and edit: what the owner saved, with defaults for any
 * account the machine reports that they never set (all at one place when the
 * order is automatic; after the saved ones when the owner set an order).
 */
export function routingDraft(accounts: readonly WorkerAccount[], saved: AccountRouting | null | undefined): AccountRouting {
  const known = accounts.map((a) => a.id)
  const kept = (saved?.accounts ?? []).filter((e) => known.includes(e.id))
  const auto = new Set(kept.map((e) => e.priority)).size <= 1
  let next = auto ? (kept[0]?.priority ?? 1) : Math.max(...kept.map((e) => e.priority)) + 1
  const rest = known.filter((id) => !kept.some((e) => e.id === id)).map((id) => ({ id, priority: auto ? next : next++, enabled: true, capFirst: DEFAULT_CAP, capOther: DEFAULT_CAP }))
  return { paused: saved?.paused ?? false, allowUnmetered: saved?.allowUnmetered ?? false, accounts: [...kept, ...rest] }
}

/**
 * The order the machine spends the accounts in (cursor-accounts.ts R6): the
 * owner's place first, then the account that resets first, then the most
 * room left in Cursor's own models.
 */
export function effectiveOrder(accounts: readonly WorkerAccount[], r: AccountRouting): AccountRoutingEntry[] {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const reset = (id: string) => {
    const at = Date.parse(byId.get(id)?.resetAt ?? '')
    return Number.isFinite(at) ? at : Infinity
  }
  const room = (e: AccountRoutingEntry) => {
    const a = byId.get(e.id)
    const used = a?.first ?? a?.total
    return used == null ? -Infinity : e.capFirst - used
  }
  return [...r.accounts].sort((a, b) => a.priority - b.priority || reset(a.id) - reset(b.id) || room(b) - room(a) || a.id.localeCompare(b.id))
}

/** Turn the automatic order on (every account at one place) or off (the order shown now becomes the owner's). */
export function setAutoOrder(r: AccountRouting, accounts: readonly WorkerAccount[], on: boolean): AccountRouting {
  if (on) return { ...r, accounts: r.accounts.map((e) => ({ ...e, priority: 1 })) }
  return { ...r, accounts: effectiveOrder(accounts, r).map((e, i) => ({ ...e, priority: i + 1 })) }
}

/** Move one account up or down the owner's order (the order shown is the order spent). */
export function moveAccount(r: AccountRouting, accounts: readonly WorkerAccount[], id: string, dir: -1 | 1): AccountRouting {
  const list = effectiveOrder(accounts, r)
  const i = list.findIndex((e) => e.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= list.length) return r
  ;[list[i], list[j]] = [list[j]!, list[i]!]
  return { ...r, accounts: list.map((e, k) => ({ ...e, priority: k + 1 })) }
}

export function sameRouting(a: AccountRouting, b: AccountRouting): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** "resets in 3 days (Dec 31)", "resets in 5 h", "reset date not read". */
export function resetLabel(resetAt: string | null, now: number): string {
  if (!resetAt) return 'reset date not read'
  const at = Date.parse(resetAt)
  if (!Number.isFinite(at)) return 'reset date not read'
  const ms = at - now
  if (ms <= 0) return 'resetting now'
  const day = new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  if (ms < 36 * 3_600_000) return `resets in ${Math.max(1, Math.round(ms / 3_600_000))} h`
  return `resets in ${Math.round(ms / 86_400_000)} days (${day})`
}

/** The meter in words: both pools, the one combined meter of a unified plan, or "not read". */
export function usageText(a: WorkerAccount): string {
  const p = (n: number) => `${Math.round(n)}%`
  if (a.first !== null && a.other !== null) return `Cursor's models ${p(a.first)} used · Other models ${p(a.other)} used`
  if (a.first !== null || a.total !== null) return `${p((a.total ?? a.first)!)} of the plan used`
  if (a.readError === 'meter_off') return 'usage meter off: set "meter": true for this account in worker.json to route by remaining credit'
  return a.readError === 'refused' ? 'usage not read: Cursor refused the key' : a.readError === 'no_key' ? 'usage not read: no key on the machine' : 'usage not read yet'
}

/**
 * One sentence for the top of the section: who pays now, who is next, and
 * why nothing can run when that is the case (the machine's own reason).
 */
export function payingSentence(accounts: readonly WorkerAccount[], r: AccountRouting, waitWhy: string | null | undefined): string {
  if (!accounts.length) return ''
  if (r.paused) return 'Every Cursor account on this machine is stopped: no new Cursor run starts. Runs already going finish.'
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const paying = accounts.filter((a) => a.running > 0).map((a) => `${a.id} (${a.running} run${a.running === 1 ? '' : 's'})`)
  const order = effectiveOrder(accounts, r).filter((e) => e.enabled && byId.get(e.id)?.state === 'ready').map((e) => e.id)
  const spent = accounts.filter((a) => a.state === 'spent' || a.state === 'on_demand').map((a) => a.id)
  const parts: string[] = []
  if (paying.length) parts.push(`Paying now: ${paying.join(', ')}.`)
  if (order.length) parts.push(`Next run goes to ${order[0]}${order.length > 1 ? `, then ${order.slice(1).join(', ')}` : ''}.`)
  else parts.push(waitWhy && /Cursor account/.test(waitWhy) ? waitWhy : 'No account can take a new run right now.')
  if (spent.length) parts.push(`Spent: ${spent.join(', ')}.`)
  return parts.join(' ')
}

/** The bar's colour for a used percent against its cap. */
export function meterTone(used: number | null, cap: number): 'ok' | 'warn' | 'danger' | 'neutral' {
  if (used === null) return 'neutral'
  if (used >= cap) return 'danger'
  if (used >= cap - 10) return 'warn'
  return 'ok'
}
