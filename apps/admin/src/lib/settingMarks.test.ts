/**
 * Settings that bind agents (ADR 0144, owner's review r5): each says who set it and whether that was
 * verified, and a change that lets agents do more asks "Verify it's you" only when the server refuses it.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabase', () => ({ apiFetch: vi.fn(), supabase: {}, syncAccessToken: vi.fn(async () => undefined) }))

import { saveSetting, settingMarkWords } from './settingMarks'
import type { AskForProof } from './personProof'

const at = '2026-12-17T03:00:00Z'

describe('settingMarkWords', () => {
  it('says who set it and whether that was verified', () => {
    expect(settingMarkWords({ decide_for_me: { setAt: at, setBy: 'owner', verified: true } }, ['decide_for_me'])).toMatchObject({ text: 'Set by the owner, verified', verified: true })
    expect(settingMarkWords({ decide_for_me: { setAt: at, setBy: 'member', verified: false } }, ['decide_for_me'])).toMatchObject({ text: 'Set by a member, not verified', verified: false })
    expect(settingMarkWords({ decide_for_me: { setAt: at, setBy: 'agent', verified: false } }, ['decide_for_me'])!.text).toBe('Set by an agent, not verified')
  })

  it('a setting with no mark is not verified; marks not read say nothing', () => {
    expect(settingMarkWords({}, ['attention_budget'])).toMatchObject({ text: 'Not verified', verified: false })
    expect(settingMarkWords(null, ['attention_budget'])).toBeNull()
  })

  it('a setting of several parts is verified only when every marked part is', () => {
    const marks = {
      attention_budget: { setAt: at, setBy: 'owner' as const, verified: true },
      backlog_share: { setAt: '2026-12-17T04:00:00Z', setBy: 'owner' as const, verified: false },
    }
    expect(settingMarkWords(marks, ['attention_budget', 'backlog_share'])).toMatchObject({ text: 'Set by the owner, not verified', verified: false })
  })
})

describe('saveSetting', () => {
  it('a tightening change saves at once, with no check', async () => {
    const ask = vi.fn(async () => 'verified' as const)
    const run = vi.fn(async () => ({ ok: true, data: {} }))
    expect(await saveSetting(ask, 'Decide for me: off', run)).toEqual({ ok: true, data: {} })
    expect(ask).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a loosening change asks only after the refusal, names the change, and sends it again', async () => {
    const ask = vi.fn<AskForProof>(async () => 'verified')
    const run = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { code: 'PERSON_PROOF_REQUIRED', message: 'Verify it is you', reason: 'not_fresh' } })
      .mockResolvedValueOnce({ ok: true, data: {} })
    expect(await saveSetting(ask, 'Decide for me: on', run)).toEqual({ ok: true, data: {} })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[0]![0]).toMatchObject({ items: ['Decide for me: on'], gate: true })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('an agent account is refused without a check', async () => {
    const ask = vi.fn(async () => 'verified' as const)
    const run = vi.fn(async () => ({ ok: false, error: { code: 'AGENT_ACCOUNT', message: 'An agent account cannot do this' } }))
    const res = await saveSetting(ask, 'Decide for me: on', run)
    expect(res?.ok).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })
})
