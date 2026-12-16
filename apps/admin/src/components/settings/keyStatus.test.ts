import { describe, expect, it } from 'vitest'
import type { PoolKey } from './byokPool'
import {
  keyStatusView,
  providerStatusView,
  isReplacedKeyView,
  duplicateKeyCopies,
  keysNeedingAction,
  summarizeKeys,
  type LegacyKey,
} from './keyStatus'
import { consoleDate } from '../../lib/format'

const NOW = Date.parse('2026-10-04T12:00:00Z')
const H = 60 * 60 * 1000
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString()

function pool(over: Partial<PoolKey> = {}): PoolKey {
  return {
    id: 'k1',
    provider_slug: 'anthropic',
    label: null,
    priority: 100,
    status: 'active',
    key_hint: 'sk-ant-…0001',
    base_url: null,
    test_status: 'ok',
    last_tested_at: iso(-2 * H),
    last_used_at: null,
    cooldown_until: null,
    created_at: iso(-48 * H),
    expires_at: null,
    ...over,
  }
}

function legacy(over: Partial<LegacyKey> = {}): LegacyKey {
  return {
    id: 'legacy:anthropic',
    provider_slug: 'anthropic',
    label: 'Legacy credential',
    status: 'active',
    test_status: 'ok',
    cooldown_until: null,
    key_hint: 'sk-ant-…9999',
    base_url: null,
    last_tested_at: iso(-H),
    last_used_at: null,
    created_at: null,
    legacy: true,
    ...over,
  }
}

const view = (key: PoolKey | LegacyKey, keys: PoolKey[] = []) =>
  keyStatusView(key, { pool: keys, now: NOW, providerName: 'Anthropic' })

describe('keyStatusView', () => {
  it('a tested, active key is working and says when it was verified', () => {
    expect(view(pool())).toEqual({ state: 'working', detail: 'Verified 2 hours ago', action: null })
    expect(view(pool({ last_used_at: iso(-H / 2) })).detail).toBe('Verified 2 hours ago · last used 30 minutes ago')
  })

  it('a rejected key needs attention and offers Replace', () => {
    const v = view(pool({ status: 'auth_failed', test_status: 'error_auth' }))
    expect(v).toMatchObject({ state: 'attention', action: 'replace' })
    expect(v.detail).toBe('The provider rejected this key — replace it.')
  })

  it('a key out of quota says until when, and offers a backup key', () => {
    const v = view(pool({ status: 'quota_exhausted', test_status: 'error_quota', cooldown_until: iso(H) }))
    expect(v.state).toBe('attention')
    expect(v.action).toBe('add_backup')
    expect(v.detail).toMatch(/^Out of quota — add another key or wait until /)
  })

  it('a quota key whose cooldown is over is back in use', () => {
    const v = view(pool({ status: 'quota_exhausted', test_status: 'error_quota', cooldown_until: iso(-H) }))
    expect(v.state).toBe('working')
  })

  it('a used-up key names the next key only when one can take over', () => {
    const used = pool({ provider_slug: 'cursor', exhausted_until: iso(H) })
    const off = pool({ id: 'k2', provider_slug: 'cursor', status: 'disabled' })
    const spare = pool({ id: 'k3', provider_slug: 'cursor' })
    const alone = keyStatusView(used, { pool: [used, off], now: NOW, providerName: 'Cursor' })
    expect(alone).toMatchObject({ state: 'attention', label: 'Used up', action: 'add_backup' })
    expect(alone.detail).toMatch(/no other Cursor key is on, so new agents wait until/)
    const covered = keyStatusView(used, { pool: [used, spare], now: NOW, providerName: 'Cursor' })
    expect(covered.detail).toMatch(/New agents use your next key until/)
    // A spare that is used up too cannot take over.
    const spent = pool({ id: 'k3', provider_slug: 'cursor', exhausted_until: iso(H) })
    expect(keyStatusView(used, { pool: [used, spent], now: NOW, providerName: 'Cursor' }).detail).toMatch(/new agents wait until/)
  })

  it('a key resting until its renewal names the date, not a clock time', () => {
    const resting = pool({ provider_slug: 'cursor', exhausted_until: iso(19 * 24 * H) })
    const detail = keyStatusView(resting, { pool: [resting], now: NOW, providerName: 'Cursor' }).detail
    expect(detail).toContain(consoleDate(NOW + 19 * 24 * H))
  })

  it('a saved but untested key is "not checked yet", never working', () => {
    expect(view(pool({ status: 'pending_validation', test_status: null, last_tested_at: null }))).toMatchObject({
      state: 'checking',
      action: 'test',
    })
  })

  it('an unreachable provider asks for a re-test, naming the provider', () => {
    const v = view(pool({ status: 'pending_validation', test_status: 'error_network' }))
    expect(v).toMatchObject({ state: 'attention', action: 'test' })
    expect(v.detail).toContain('Anthropic')
  })

  it('a turned-off key says so; it can be turned back on only if it tested ok', () => {
    expect(view(pool({ status: 'disabled' }))).toMatchObject({
      state: 'not_connected',
      label: 'Turned off',
      action: 'enable',
    })
    expect(view(pool({ status: 'disabled', test_status: 'error_auth' })).action).toBe('test')
  })

  it('warns 7 days before an expiry date and flags an expired key', () => {
    expect(view(pool({ expires_at: iso(30 * 24 * H) })).state).toBe('working')
    const soon = view(pool({ expires_at: iso(5 * 24 * H) }))
    expect(soon).toMatchObject({ state: 'expiring', action: 'replace' })
    const gone = view(pool({ expires_at: iso(-H) }))
    expect(gone).toMatchObject({ state: 'attention', label: 'Expired', action: 'replace' })
  })

  it('a rejected or expired key beside a working key says remove, not replace again', () => {
    const working = pool({ id: 'k-new' })
    const rejected = pool({ id: 'k-old', status: 'auth_failed', test_status: 'error_auth' })
    expect(view(rejected, [working, rejected])).toMatchObject({ state: 'attention', action: 'remove' })
    expect(view(rejected, [working, rejected]).detail).toMatch(/Another key is working, so remove this one/)
    const expired = pool({ id: 'k-exp', expires_at: iso(-H) })
    expect(view(expired, [working, expired])).toMatchObject({ state: 'attention', action: 'remove' })
    // Alone, the same keys still ask to be replaced.
    expect(view(rejected, [rejected]).action).toBe('replace')
    expect(view(expired, [expired]).action).toBe('replace')
  })

  it('an expiring key carries its date so the chip can count the days', () => {
    expect(view(pool({ expires_at: iso(5 * 24 * H) })).expiresAt).toBe(iso(5 * 24 * H))
  })

  it('an old single key next to a working pooled key must be removed', () => {
    const working = pool()
    expect(view(legacy(), [working])).toEqual({
      state: 'attention',
      label: 'Old key',
      detail: 'Old key, replaced by your newer one — remove it.',
      action: 'remove',
    })
    // With no working pooled key the old key is the one in use.
    expect(view(legacy(), [pool({ status: 'auth_failed', test_status: 'error_auth' })]).state).toBe('working')
  })
})

describe('summarizeKeys', () => {
  it('counts every key once, by the same rules as the rows', () => {
    const keys = [
      pool(),
      pool({ id: 'k2', status: 'auth_failed', test_status: 'error_auth' }),
      pool({ id: 'k3', provider_slug: 'openai', status: 'pending_validation', test_status: null }),
      pool({ id: 'k4', provider_slug: 'cursor', expires_at: iso(2 * 24 * H) }),
      pool({ id: 'k5', provider_slug: 'firecrawl', status: 'disabled' }),
    ]
    expect(summarizeKeys(keys, [legacy()], NOW)).toEqual({
      working: 1,
      attention: 0,
      replaced: 2, // rejected key + superseded legacy key, both replaced by the working key
      expiring: 1,
      checking: 1,
      off: 1,
      duplicate: 0,
      total: 6,
    })
  })

  it('counts a working second copy, so the badge matches every row that asks for something', () => {
    // The round-3 page: a replaced Anthropic key, a used-up Cursor key and the
    // same Firecrawl key saved twice. Three rows carry an action; the badge said 1.
    const keys = [
      pool({ id: 'a1' }),
      pool({ id: 'a2', key_hint: 'sk-ant-…0002', status: 'auth_failed', test_status: 'error_auth' }),
      pool({ id: 'c1', provider_slug: 'cursor', key_hint: 'crsr…01' }),
      pool({ id: 'c2', provider_slug: 'cursor', key_hint: 'crsr…02', exhausted_until: iso(24 * H) }),
      pool({ id: 'f1', provider_slug: 'firecrawl', key_hint: 'fc-e1…7270', created_at: iso(-72 * H) }),
      pool({ id: 'f2', provider_slug: 'firecrawl', key_hint: 'fc-e1…7270', created_at: iso(-24 * H) }),
    ]
    const s = summarizeKeys(keys, [], NOW)
    expect(s).toMatchObject({ attention: 1, replaced: 1, duplicate: 1, working: 3 })
    expect(keysNeedingAction(s)).toBe(3)
  })

  it('a rejected key with nothing to replace it still needs attention', () => {
    const keys = [pool({ id: 'k2', status: 'auth_failed', test_status: 'error_auth' })]
    expect(summarizeKeys(keys, [], NOW)).toMatchObject({ attention: 1, replaced: 0 })
  })

  it('a key turned off by hand never needs attention, even once it has expired', () => {
    const off = pool({ id: 'k9', status: 'disabled', expires_at: iso(-24 * H) })
    expect(summarizeKeys([pool(), off], [], NOW)).toMatchObject({ attention: 0, replaced: 0, off: 1 })
  })
})

describe('providerStatusView', () => {
  const opts = { now: NOW, providerName: 'Anthropic', emptyDetail: 'Using Mushi’s shared key.' }

  it('no keys reads "not connected" with the provider-specific note', () => {
    expect(providerStatusView('anthropic', [], [], opts)).toEqual({
      state: 'not_connected',
      detail: 'Using Mushi’s shared key.',
      action: null,
    })
  })

  it('a working provider with a rejected key it already replaced reads Working, with the key to remove', () => {
    // The rejected key's row says "Another key is working, so remove this one";
    // the banner and badge no longer count it, so the provider row agrees.
    const v = providerStatusView(
      'anthropic',
      [pool(), pool({ id: 'k2', status: 'auth_failed', test_status: 'error_auth' })],
      [],
      opts,
    )
    expect(v.state).toBe('working')
    expect(v.detail).toMatch(/· 1 old key to remove below$/)
  })

  it('a working provider with a spare key out of quota still asks for attention, as a warning', () => {
    const v = providerStatusView(
      'anthropic',
      [pool(), pool({ id: 'k2', status: 'quota_exhausted', test_status: 'error_quota', cooldown_until: iso(H) })],
      [],
      opts,
    )
    // Round-2 review (2026-11-18): red "Needs attention" on a provider that
    // works. Amber with the count; the broken key's own row stays red.
    expect(v.state).toBe('expiring')
    expect(v.label).toBe('1 key to fix')
    expect(v.action).toBe('add_backup')
    expect(v.detail).toMatch(/^Working, but one key needs your attention/)
  })

  it('a replaced key is tidy-up, so it never draws red', () => {
    const replaced = keyStatusView(pool({ id: 'k2', status: 'auth_failed', test_status: 'error_auth' }), { pool: [pool(), pool({ id: 'k2', status: 'auth_failed', test_status: 'error_auth' })], now: NOW })
    expect(isReplacedKeyView(replaced)).toBe(true)
    const broken = keyStatusView(pool({ status: 'auth_failed', test_status: 'error_auth' }), { pool: [pool({ status: 'auth_failed', test_status: 'error_auth' })], now: NOW })
    expect(isReplacedKeyView(broken)).toBe(false)
  })

  it('the only key failing makes the provider need attention with that key’s reason', () => {
    const v = providerStatusView('anthropic', [pool({ status: 'auth_failed', test_status: 'error_auth' })], [], opts)
    expect(v).toMatchObject({ state: 'attention', detail: 'The provider rejected this key — replace it.' })
  })
})

describe('usedHere', () => {
  it('scopes "last used" to another app when this app made no call on the key', () => {
    const k = pool({ last_used_at: iso(-12 * H) })
    expect(keyStatusView(k, { pool: [k], now: NOW, usedHere: false }).detail).toBe(
      'Verified 2 hours ago · last used 12 hours ago by another app',
    )
    expect(keyStatusView(k, { pool: [k], now: NOW, usedHere: true }).detail).toBe('Verified 2 hours ago · last used 12 hours ago')
    expect(keyStatusView(k, { pool: [k], now: NOW }).detail).toBe('Verified 2 hours ago · last used 12 hours ago')
  })
})

describe('duplicateKeyCopies', () => {
  it('marks the later copy of the same key, by provider and hint', () => {
    const a = pool({ id: 'a', provider_slug: 'firecrawl', key_hint: 'fc-e1f5…7270', created_at: iso(-48 * H) })
    const b = pool({ id: 'b', provider_slug: 'firecrawl', key_hint: 'fc-e1f5…7270', created_at: iso(-24 * H) })
    const c = pool({ id: 'c', provider_slug: 'firecrawl', key_hint: 'fc-9999…0000' })
    const other = pool({ id: 'd', provider_slug: 'openai', key_hint: 'fc-e1f5…7270' })
    const copies = duplicateKeyCopies([b, c, a, other])
    expect([...copies.keys()]).toEqual(['b'])
    expect(copies.get('b')?.id).toBe('a')
  })

  it('never matches keys without a hint', () => {
    expect(duplicateKeyCopies([pool({ id: 'a', key_hint: null }), pool({ id: 'b', key_hint: null })]).size).toBe(0)
  })
})
