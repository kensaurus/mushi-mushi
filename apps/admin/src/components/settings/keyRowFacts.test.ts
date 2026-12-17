import { describe, expect, it } from 'vitest'
import { keyAlert, keyName, keyNote, keyState, orderProviders } from './keyRowFacts'
import { keyStatusView } from './keyStatus'
import type { PoolKey } from './byokPool'

const NOW = Date.now()
const ahead = (days: number) => new Date(NOW + days * 86_400_000).toISOString()

const key = (id: string, over: Partial<PoolKey> = {}): PoolKey => ({
  id,
  provider_slug: 'cursor',
  label: id,
  priority: 0,
  status: 'active',
  key_hint: `…${id}`,
  base_url: null,
  test_status: 'ok',
  last_tested_at: new Date(NOW).toISOString(),
  last_used_at: null,
  cooldown_until: null,
  created_at: '2026-10-01T00:00:00Z',
  ...over,
})
const rowsOf = (pool: PoolKey[]) => pool.map((k) => ({ key: k, view: keyStatusView(k, { pool }) }))

describe('keyName', () => {
  it('reads as the service and the name the person gave it, never the service twice', () => {
    expect(keyName({ provider_slug: 'cursor', label: 'kensaurus' })).toBe('Cursor, kensaurus')
    expect(keyName({ provider_slug: 'openai', label: null } as never)).toBe('OpenAI')
    expect(keyName({ provider_slug: 'supabase', label: 'Supabase read-only (mushi)' })).toBe('Supabase read-only (mushi)')
  })
})

describe('keyAlert: at most one, the worst first (ADR 0147)', () => {
  it('nothing needs the person: working, turned off, untested and replaced keys raise none', () => {
    const pool = [key('a'), key('off', { status: 'disabled' }), key('new', { test_status: null }), key('old', { test_status: 'error_auth' })]
    expect(keyAlert(rowsOf(pool))).toBeNull()
  })

  it('a key with nothing to take over goes before one whose next key does', () => {
    const pool = [
      key('used', { exhausted_until: ahead(2) }),
      key('spare', { priority: 1 }),
      key('claude', { provider_slug: 'anthropic', test_status: 'error_auth' }),
    ]
    const alert = keyAlert(rowsOf(pool))!
    expect(alert).toMatchObject({ keyId: 'claude', tone: 'danger', action: 'replace' })
    expect(alert.body).toBe('No other key can take over. 1 more below.')
  })

  it('an expiring key warns only when nothing is broken', () => {
    const soon = key('soon', { provider_slug: 'supabase', label: null, expires_at: ahead(3) })
    expect(keyAlert(rowsOf([soon]))).toMatchObject({ tone: 'warn', title: 'Supabase: expires in 3 days.', action: 'replace' })
  })
})

describe('keyState and keyNote', () => {
  it('a replaced key is a hollow mark, not a red one, and says to remove it', () => {
    const pool = [key('good'), key('old', { test_status: 'error_auth' })]
    const view = keyStatusView(pool[1]!, { pool })
    expect(keyState(view)).toEqual({ tone: 'off', word: 'Replaced' })
    expect(keyNote(pool[1]!, view)).toEqual({ text: 'Another key works. Remove this one.', tone: 'muted' })
  })

  it('a used-up key leaves its date to the meter when there is one', () => {
    const used = key('used', { exhausted_until: ahead(2) })
    const view = keyStatusView(used, { pool: [used] })
    expect(keyState(view)).toEqual({ tone: 'danger', word: 'Used up' })
    expect(keyNote(used, view, { meterRead: true })).toBeNull()
    expect(keyNote(used, view)?.text).toMatch(/^Until \d/)
  })
})

describe('orderProviders', () => {
  it('a problem first, then the ones in use, then the empty ones; the given order inside each', () => {
    const rank: Record<string, number> = { anthropic: 2, openai: 1, cursor: 0, firecrawl: 2, supabase: 1 }
    expect(orderProviders(['anthropic', 'openai', 'cursor', 'firecrawl', 'supabase'], (p) => rank[p]!)).toEqual(['cursor', 'openai', 'supabase', 'anthropic', 'firecrawl'])
  })
})
