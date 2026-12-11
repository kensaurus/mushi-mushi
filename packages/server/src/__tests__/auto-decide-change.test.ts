/**
 * FILE: packages/server/src/__tests__/auto-decide-change.test.ts
 * PURPOSE: "Decide for me" (auto-merge) asks why: a reason is required to turn it on
 *          and optional to turn it off; the panel reads back who changed it last,
 *          when and why, with the address masked.
 */

import { describe, expect, it } from 'vitest'
import { autoDecideReason, latestAutoDecideChanges } from '../../supabase/functions/_shared/auto-decide-change.ts'

describe('autoDecideReason', () => {
  it('needs a reason to turn it on, and takes one or none to turn it off', () => {
    expect(autoDecideReason(undefined, true)).toMatchObject({ ok: false })
    expect(autoDecideReason('ok', true)).toMatchObject({ ok: false })
    expect(autoDecideReason('  reviews are trusted  ', true)).toEqual({ ok: true, reason: 'reviews are trusted' })
    expect(autoDecideReason(undefined, false)).toEqual({ ok: true, reason: null })
    expect(autoDecideReason('owner: pause during the audit', false)).toEqual({ ok: true, reason: 'owner: pause during the audit' })
    expect(autoDecideReason(42, false)).toMatchObject({ ok: false })
  })

  it('keeps one line of at most 300 characters', () => {
    const r = autoDecideReason(`a${String.fromCharCode(10)}b${'x'.repeat(400)}`, true)
    expect(r.ok && r.reason!.length).toBe(300)
    expect(r.ok && r.reason!.includes(String.fromCharCode(10))).toBe(false)
  })
})

describe('latestAutoDecideChanges', () => {
  it('keeps the newest change per app, masks who, and skips rows about other settings', () => {
    const m = latestAutoDecideChanges([
      { project_id: 'p1', actor_email: 'kensa@example.com', created_at: '2026-12-05T01:40:00Z', metadata: { auto_decide_enabled: true } },
      { project_id: 'p1', actor_email: 'kensa@example.com', created_at: '2026-12-05T05:43:00Z', metadata: { auto_decide_enabled: false, reason: 'pause during the audit' } },
      { project_id: 'p1', actor_email: 'x@example.com', created_at: '2026-12-05T06:00:00Z', metadata: { lane: 'a', drain: false } },
      { project_id: 'p2', actor_email: null, created_at: '2026-12-05T02:00:00Z', metadata: { auto_decide_enabled: true } },
    ])
    expect(m.get('p1')).toEqual({ on: false, by: 'ke***@example.com', at: '2026-12-05T05:43:00Z', reason: 'pause during the audit' })
    expect(m.get('p2')).toEqual({ on: true, by: null, at: '2026-12-05T02:00:00Z', reason: null })
  })

  // Walk r8 #41: a console change logs the user id, no email, so the panel read "Turned on by someone".
  it('names the person from their id when the row has no email', () => {
    const m = latestAutoDecideChanges(
      [{ project_id: 'p1', actor_email: null, actor_id: 'u1', created_at: '2026-12-09T13:53:00Z', metadata: { auto_decide_enabled: true, reason: 'back on' } }],
      new Map([['u1', { name: 'Kenji Sakuramoto' }]]),
    )
    expect(m.get('p1')?.by).toBe('Kenji Sakuramoto')
  })
})
