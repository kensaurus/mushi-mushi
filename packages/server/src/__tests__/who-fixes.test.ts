/**
 * The rules behind the console's "Who fixes your bugs, and who pays"
 * (_shared/who-fixes.ts) and the four-answer Cursor key check behind it
 * (_shared/cursor-key-check.ts). Owner, 2026-12-02: the console said
 * "Connected" while the key that paid was dead, and a key nobody could check
 * must never read as working.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  aiPayer,
  cursorSteps,
  integrationsKeyState,
  poolKeyState,
  type CursorKeyRow,
} from '../../supabase/functions/_shared/who-fixes.ts'
import { checkCursorKey, checkCursorKeyRef } from '../../supabase/functions/_shared/cursor-key-check.ts'

const NOW = new Date('2026-12-04T10:00:00Z')

function row(over: Partial<CursorKeyRow> = {}): CursorKeyRow {
  return {
    id: 'k1',
    label: 'Team key',
    key_hint: 'ab12',
    project_id: null,
    organization_id: 'org-1',
    status: 'active',
    test_status: 'ok',
    last_tested_at: '2026-12-01T00:00:00Z',
    exhausted_until: null,
    spend_down_enabled: false,
    ...over,
  }
}

describe('poolKeyState', () => {
  it('a live answer wins over the last test, and says it was checked just now', () => {
    expect(poolKeyState(row(), 'works', NOW)).toEqual({ state: 'works', checkedAt: NOW.toISOString(), checkedLive: true, until: null })
    expect(poolKeyState(row(), 'refused', NOW).state).toBe('refused')
  })

  it('without a live answer it says the last test, never "checked now"', () => {
    expect(poolKeyState(row(), null, NOW)).toEqual({ state: 'works', checkedAt: '2026-12-01T00:00:00Z', checkedLive: false, until: null })
    // A failed live check (network) falls back to the last test.
    expect(poolKeyState(row(), 'unknown', NOW).checkedLive).toBe(false)
  })

  it('never tested reads not checked; off, refused and used up read so', () => {
    expect(poolKeyState(row({ test_status: null, last_tested_at: null }), null, NOW).state).toBe('not_checked')
    expect(poolKeyState(row({ status: 'disabled' }), 'works', NOW).state).toBe('off')
    expect(poolKeyState(row({ status: 'auth_failed', test_status: 'error_auth' }), null, NOW).state).toBe('refused')
    const usedUp = poolKeyState(row({ exhausted_until: '2026-12-19T00:00:00Z' }), 'works', NOW)
    expect(usedUp).toMatchObject({ state: 'used_up', until: '2026-12-19T00:00:00Z' })
    expect(poolKeyState(row({ exhausted_until: '2026-12-01T00:00:00Z' }), null, NOW).state).toBe('works')
  })
})

describe('integrationsKeyState', () => {
  it('a key Cursor could not be asked about is unknown, not working', () => {
    expect(integrationsKeyState('unknown', NOW)).toEqual({ state: 'unknown', checkedAt: null, checkedLive: false, until: null })
    expect(integrationsKeyState('refused', NOW)).toMatchObject({ state: 'refused', checkedLive: true })
    expect(integrationsKeyState('empty', NOW).state).toBe('empty')
  })
})

describe('cursorSteps', () => {
  const shared = { keyId: 'shared-1', scope: 'organization' as const, source: 'byok' as const }
  const shared2 = { keyId: 'shared-2', scope: 'organization' as const, source: 'byok' as const }
  const own = { keyId: 'own-1', scope: 'project' as const, source: 'byok' as const }
  const base = { projectId: 'p1', usedUp: new Set<string>(), cannotReach: () => false }

  it('a refused Integrations key is skipped and the next key is the one that fixes', () => {
    const steps = cursorSteps({ ...base, candidates: [shared, shared2], integrations: 'refused', fixer: { source: 'pool', keyId: 'shared-1' } })
    expect(steps).toEqual([
      { accountId: 'integrations:p1', skip: 'refused', fixes: false },
      { accountId: 'shared-1', skip: null, fixes: true },
      { accountId: 'shared-2', skip: null, fixes: false },
    ])
  })

  it('a working Integrations key comes before the shared keys and fixes', () => {
    const steps = cursorSteps({ ...base, candidates: [shared], integrations: 'works', fixer: { source: 'legacy', keyId: null } })
    expect(steps.map((s) => [s.accountId, s.fixes])).toEqual([['integrations:p1', true], ['shared-1', false]])
  })

  it("the app's own key comes first, and its Integrations key is never tried", () => {
    const steps = cursorSteps({ ...base, candidates: [own, shared], integrations: 'works', fixer: { source: 'pool', keyId: 'own-1' } })
    expect(steps.map((s) => s.accountId)).toEqual(['own-1', 'shared-1'])
  })

  it('names why a key is passed over: used up, or no access to the repo', () => {
    const steps = cursorSteps({
      ...base,
      candidates: [shared, shared2],
      integrations: null,
      usedUp: new Set(['shared-1']),
      cannotReach: (id) => id === 'shared-2',
      fixer: null,
    })
    expect(steps.map((s) => s.skip)).toEqual(['used_up', 'cannot_reach'])
    expect(steps.some((s) => s.fixes)).toBe(false)
  })

  it('the server key shows only when the app has no key of its own', () => {
    const env = { keyId: undefined, source: 'env' as const }
    expect(cursorSteps({ ...base, candidates: [env], integrations: null, fixer: { source: 'env', keyId: null } })).toEqual([
      { accountId: 'server', skip: null, fixes: true },
    ])
  })
})

describe('aiPayer', () => {
  it("the app's Claude key, then its OpenAI key, then Mushi Mushi's allowance", () => {
    expect(aiPayer(['project', 'organization'])).toEqual({ payer: 'app', provider: 'anthropic' })
    expect(aiPayer([null, 'organization'])).toEqual({ payer: 'shared', provider: 'openai' })
    expect(aiPayer([null, 'env'])).toEqual({ payer: 'mushi', provider: null })
    expect(aiPayer([null, null])).toEqual({ payer: 'mushi', provider: null })
  })
})

describe('checkCursorKey', () => {
  const answering = (status: number) => vi.fn(async () => new Response('{}', { status }))
  const t0 = Date.parse('2026-12-04T00:00:00Z')

  it('four answers: works, refused, empty, unknown', async () => {
    expect(await checkCursorKey('c1', 'crsr_a', { fetchFn: answering(200) as never, nowMs: t0 })).toBe('works')
    expect(await checkCursorKey('c2', 'crsr_b', { fetchFn: answering(401) as never, nowMs: t0 })).toBe('refused')
    expect(await checkCursorKey('c3', 'crsr_c', { fetchFn: answering(403) as never, nowMs: t0 })).toBe('refused')
    expect(await checkCursorKey('c4', null, { fetchFn: answering(200) as never, nowMs: t0 })).toBe('empty')
    expect(await checkCursorKey('c5', 'crsr_d', { fetchFn: answering(500) as never, nowMs: t0 })).toBe('unknown')
    const offline = vi.fn(async () => { throw new Error('network down') })
    expect(await checkCursorKey('c6', 'crsr_e', { fetchFn: offline as never, nowMs: t0 })).toBe('unknown')
  })

  it('an unread vault is unknown and asked again next time', async () => {
    const unread = { rpc: async () => ({ data: null, error: { message: 'vault down' } }) } as never
    const notAsked = answering(200)
    expect(await checkCursorKeyRef(unread, 'vault://r1', { fetchFn: notAsked as never, nowMs: t0 })).toBe('unknown')
    expect(notAsked).not.toHaveBeenCalled()
    const vault = { rpc: async () => ({ data: 'crsr_live', error: null }) } as never
    expect(await checkCursorKeyRef(vault, 'vault://r1', { fetchFn: notAsked as never, nowMs: t0 + 1_000 })).toBe('works')
  })
})
