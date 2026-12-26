/**
 * FILE: voice-return.test.ts
 * PURPOSE: Follow-ups to a voice request (fix PR open, failed, merged) say an
 *          AI answers on the first reply of a session (EU AI Act Art. 50(1),
 *          AG-F5), mark the intent model's summary (Art. 50(2)), and do not
 *          repeat the opening line once the session was notified.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const sent = vi.hoisted(() => ({ slack: [] as Array<Record<string, unknown>>, telegram: [] as string[], push: [] as Array<Record<string, unknown>> }))

vi.mock('../../supabase/functions/_shared/slack.ts', () => ({
  sendBotMessage: async (opts: Record<string, unknown>) => {
    sent.slack.push(opts)
    return { ok: true, ts: '1.1' }
  },
}))
vi.mock('../../supabase/functions/_shared/telegram.ts', () => ({
  sendTelegramMessage: async (_db: unknown, _p: string, _c: string, text: string) => {
    sent.telegram.push(text)
    return { ok: true }
  },
}))
vi.mock('../../supabase/functions/_shared/web-push.ts', () => ({
  sendWebPushToUser: async (_db: unknown, _u: string, payload: Record<string, unknown>) => {
    sent.push.push(payload)
    return { sent: 1 }
  },
}))

type Mod = typeof import('../../supabase/functions/_shared/voice-return.ts')
let mod: Mod

const LINE = "You're talking to Mushi Mushi's AI, not a person."
const NOTICE = "AI-generated: Mushi Mushi's AI wrote the report summary."
const P = '11111111-2222-4333-8444-555555555555'
const R = 'rep-1'

function session(status: string, summary: string | null) {
  return {
    id: `s-${status}`,
    project_id: P,
    report_id: R,
    status,
    summary,
    transcript: 'fix the login button',
    pr_url: null,
    channel: { slackChannelId: 'C1', telegramChatId: '42', userId: 'u1' },
  }
}

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  mod = await import('../../supabase/functions/_shared/voice-return.ts')
})

beforeEach(() => {
  sent.slack = []
  sent.telegram = []
  sent.push = []
})

describe('voice follow-ups (EU AI Act Art. 50)', () => {
  it('the first reply on a session opens with the AI line on every channel and marks the summary', async () => {
    const db = makeFakeDb({ voice_intake_sessions: [session('dispatched', 'Login button does nothing')] })
    await mod.notifyVoiceSessionsForReport(db as never, P, R, 'fix_pr_opened', { prUrl: 'https://github.com/o/r/pull/1' })
    expect(String(sent.slack[0].text).startsWith(`${LINE}\n\n`)).toBe(true)
    expect(sent.slack[0].ai).toBe('the report summary')
    expect(sent.telegram[0].startsWith(`${LINE}\n\n`)).toBe(true)
    expect(sent.telegram[0]).toContain(NOTICE)
    expect(String(sent.push[0].body).startsWith(LINE)).toBe(true)
    expect(sent.push[0].aiGenerated).toBe(true)
    expect(db.tables.voice_intake_sessions[0].status).toBe('notified')
  })

  it('a later reply does not repeat the line; a bare transcript is not marked as AI-written', async () => {
    const db = makeFakeDb({ voice_intake_sessions: [session('notified', null)] })
    await mod.notifyVoiceSessionsForReport(db as never, P, R, 'fix_merged')
    expect(String(sent.slack[0].text)).not.toContain(LINE)
    expect(sent.slack[0].ai).toBeUndefined()
    expect(sent.telegram[0]).not.toContain(LINE)
    expect(sent.telegram[0]).not.toContain('AI-generated:')
    expect(sent.push[0].aiGenerated).toBe(false)
  })
})

describe('a device hears of a fix once', () => {
  const run = async (settings: Record<string, unknown>[], event: 'fix_pr_opened' | 'fix_failed' | 'fix_merged') => {
    sent.push = []
    sent.slack = []
    const db = makeFakeDb({ voice_intake_sessions: [session('dispatched', 'Login')], user_notice_settings: settings })
    await mod.notifyVoiceSessionsForReport(db as never, P, R, event)
    return { push: sent.push.length, slack: sent.slack.length }
  }

  it('the notices tell a ready or failed fix when their switch is on; the other channels and a merge stay', async () => {
    const mine = { user_id: 'u1', ready: true, stuck: false }
    expect(await run([mine], 'fix_pr_opened')).toEqual({ push: 0, slack: 1 })
    expect(await run([mine], 'fix_failed')).toEqual({ push: 1, slack: 1 })
    expect(await run([mine], 'fix_merged')).toEqual({ push: 1, slack: 1 })
    expect(await run([], 'fix_pr_opened')).toEqual({ push: 1, slack: 1 })
  })
})
