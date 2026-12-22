/**
 * FILE: apps/admin/src/components/settings/keyRowFacts.ts
 * PURPOSE: What the keys table says about one key in a few words (ADR 0147): its name, its state as a
 *          shape and a word, the one 12 px reason under it, and the single alert above the table.
 *          The state itself is keyStatus.ts's, the rules the tab badge and the server count with;
 *          this only shortens it. Pure, so the words are tested without rendering.
 */

import { creditsEnd } from '../../lib/creditPlan'
import { consoleDate } from '../../lib/format'
import type { SignalTone } from '../signal/StatusGlyph'
import { EXPIRY_WARNING_DAYS } from '../ui/ConnectionStatus'
import type { PoolKey } from './byokPool'
import { isLegacyKey, isReplacedKeyView, type KeyStatusView, type ManagedKey } from './keyStatus'
import { spendDownOutOfWork, spendDownPauses, type SpendDownKeyStatus } from './spendDown'

const DAY_MS = 24 * 60 * 60 * 1000

/** The service in one word; the long name ("Cursor cloud agent") is for dialogs and the add form. */
const SHORT_NAME: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  cursor: 'Cursor',
  firecrawl: 'Firecrawl',
  browserbase: 'Browserbase',
  supabase: 'Supabase',
}

export function providerShortName(provider: string): string {
  return SHORT_NAME[provider] ?? provider
}

/** "Cursor, kensaurus": the service, then the name the person gave the key. Never the service twice. */
export function keyName(key: Pick<ManagedKey, 'provider_slug' | 'label'>): string {
  const service = providerShortName(key.provider_slug)
  const label = key.label?.trim()
  if (!label) return service
  return label.toLowerCase().startsWith(service.toLowerCase()) ? label : `${service}, ${label}`
}

/** The state's shape and word. */
export function keyState(view: KeyStatusView, now = Date.now()): { tone: SignalTone; word: string } {
  if (isReplacedKeyView(view)) return { tone: 'off', word: view.label ?? 'Replaced' }
  switch (view.state) {
    case 'working':
      return { tone: 'ok', word: 'Working' }
    case 'expiring': {
      const at = view.expiresAt ? Date.parse(view.expiresAt) : NaN
      if (!Number.isFinite(at)) return { tone: 'warn', word: view.label ?? 'Expires soon' }
      const days = Math.max(1, Math.min(EXPIRY_WARNING_DAYS, Math.ceil((at - now) / DAY_MS)))
      return { tone: 'warn', word: `Expires in ${days} day${days === 1 ? '' : 's'}` }
    }
    case 'attention':
      return { tone: 'danger', word: view.label ?? 'Needs attention' }
    case 'checking':
      return { tone: 'off', word: view.label ?? 'Not checked yet' }
    default:
      return { tone: 'off', word: view.label ?? 'Not connected' }
  }
}

export interface KeyNote {
  text: string
  tone: 'warn' | 'muted'
  /** What opens when the note is pressed; none when there is nothing more to read. */
  opens?: 'details' | 'spend'
}

/**
 * The one line under a key's state: the most useful thing the state word leaves out, at most one, so
 * a row never grows past two lines. The whole sentence is in the key's details.
 */
export function keyNote(
  key: ManagedKey,
  view: KeyStatusView,
  context: { duplicate?: boolean; spendDown?: SpendDownKeyStatus; meterRead?: boolean } = {},
): KeyNote | null {
  const pool = isLegacyKey(key) ? null : (key as PoolKey)
  if (isReplacedKeyView(view)) return { text: 'Another key works. Remove this one.', tone: 'muted' }
  if (view.state === 'attention') {
    if (view.label === 'Expired' && pool?.expires_at) return { text: `On ${consoleDate(pool.expires_at)}`, tone: 'warn' }
    if (view.label === 'Out of quota') {
      return pool?.cooldown_until && Date.parse(pool.cooldown_until) > Date.now()
        ? { text: `Until ${consoleDate(pool.cooldown_until, { time: true })}`, tone: 'warn' }
        : { text: 'Until the provider resets it', tone: 'warn' }
    }
    if (view.label === 'Used up') {
      // The meter beside it already says when it resets.
      if (context.meterRead || !pool?.exhausted_until) return null
      return { text: `Until ${consoleDate(pool.exhausted_until)}`, tone: 'warn' }
    }
    return view.action === 'test'
      ? { text: 'The provider did not answer', tone: 'warn' }
      : { text: 'The provider rejected it', tone: 'warn' }
  }
  if (view.state === 'checking') return { text: 'Not used until a test passes', tone: 'muted' }
  if (view.state === 'not_connected') return null
  if (pool?.scope === 'universal' && pool.ownedByMe && pool.servesThisApp === false) return { text: 'Not used in this app', tone: 'muted', opens: 'details' }
  if (context.duplicate) return { text: 'Same key twice. Remove one.', tone: 'warn' }
  const unreachable = pool?.repoReach && !pool.repoReach.error ? pool.repoReach.unreachable.length : 0
  if (unreachable > 0) return { text: `Can't reach ${unreachable} repo${unreachable === 1 ? '' : 's'}`, tone: 'warn', opens: 'details' }
  const spend = context.spendDown
  if (spend) {
    const paused = spendDownPauses(spend).length
    if (paused > 0) return { text: `${paused} app${paused === 1 ? '' : 's'} paused`, tone: 'warn', opens: 'spend' }
    if (spendDownOutOfWork(spend)) return { text: 'No bugs left to spend credits on', tone: 'muted', opens: 'spend' }
    if (spend.state === 'active') {
      return { text: `Spending credits until ${consoleDate(creditsEnd(spend), { timeZone: 'UTC' })}`, tone: 'muted', opens: 'spend' }
    }
  }
  return null
}

type KeyAlertAction = 'add_backup' | 'replace' | 'test'

interface KeyAlert {
  keyId: string
  provider: string
  tone: 'danger' | 'warn'
  title: string
  body: string
  action: KeyAlertAction
}

/** A Cursor, OpenAI or other key of the same service that can take over. */
function hasBackup(key: ManagedKey, rows: ReadonlyArray<{ key: ManagedKey; view: KeyStatusView }>): boolean {
  return rows.some((r) => r.key.id !== key.id && r.key.provider_slug === key.provider_slug && (r.view.state === 'working' || r.view.state === 'expiring'))
}

/**
 * The one alert over the table: the key that stopped, worst first. A key that another one already
 * replaced, a copy or an untested key says so in its own row and never here.
 */
export function keyAlert(rows: ReadonlyArray<{ key: ManagedKey; view: KeyStatusView }>, now = Date.now()): KeyAlert | null {
  const broken = rows.filter((r) => r.view.state === 'attention' && !isReplacedKeyView(r.view))
  // A service with nothing left to run on stops more than one whose next key takes over.
  const hit = broken.find((r) => !hasBackup(r.key, rows)) ?? broken[0] ?? rows.find((r) => r.view.state === 'expiring')
  if (!hit) return null
  const { key, view } = hit
  const name = keyName(key)
  const rest = broken.length > 1 ? ` ${broken.length - 1} more below.` : ''
  const backup = hasBackup(key, rows)
  const meanwhile = backup ? 'Another key takes over meanwhile.' : 'No other key can take over.'
  const base = { keyId: key.id, provider: key.provider_slug }
  if (view.state === 'expiring') {
    return { ...base, tone: 'warn', title: `${name}: ${keyState(view, now).word.toLowerCase()}`, body: 'Add its new key before then.', action: 'replace' }
  }
  const pool = isLegacyKey(key) ? null : (key as PoolKey)
  if (view.label === 'Used up') {
    const until = consoleDate(pool?.exhausted_until)
    return { ...base, tone: 'danger', title: `${name} is used up${until ? ` until ${until}` : ''}`, body: `${meanwhile}${rest}`, action: 'add_backup' }
  }
  if (view.label === 'Out of quota') return { ...base, tone: 'danger', title: `${name} is out of quota`, body: `${meanwhile}${rest}`, action: 'add_backup' }
  if (view.label === 'Expired') return { ...base, tone: 'danger', title: `${name} has expired`, body: `${meanwhile}${rest}`, action: 'replace' }
  if (view.action === 'test') return { ...base, tone: 'danger', title: `${name} could not be checked`, body: `The provider did not answer.${rest}`, action: 'test' }
  return { ...base, tone: 'danger', title: `${name} was rejected by the provider`, body: `${meanwhile}${rest}`, action: 'replace' }
}

/** Rows that share a service stay together; a service with a problem comes first, one with no key last. */
export function orderProviders(providers: readonly string[], rank: (provider: string) => number): string[] {
  return [...providers].map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p)
}
