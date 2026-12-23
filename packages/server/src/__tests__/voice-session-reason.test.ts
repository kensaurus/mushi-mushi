/**
 * FILE: voice-session-reason.test.ts
 * PURPOSE: The voice list says why a recording was refused or failed (_shared/voice-session-reason.ts),
 *          in a sentence of ours. What is stored can be the speaker's own words, a storage error or a
 *          dispatch code: none of that leaves the server.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { voiceSessionForClient } from '../../supabase/functions/_shared/voice-session-reason.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const read = (rel: string) => readFileSync(resolve(FUNCTIONS, rel), 'utf8')
const reasonOf = (status: string, refusal_reason: string | null) => voiceSessionForClient({ id: 's', status, refusal_reason }).reason
const GENERAL = reasonOf('failed', 'some_new_code')

describe('voiceSessionForClient', () => {
  it('has its own sentence for every code the voice pipeline stores', () => {
    const src = read('_shared/voice-intake.ts')
    const stored = [...src.matchAll(/refusal_reason: ['`]([a-z_]+)/g)].map((m) => m[1])
    expect(stored).toEqual(expect.arrayContaining(['storage', 'no_input', 'daily_minutes_cap', 'autofix_disabled', 'dispatch']))
    // `refusal_reason: code` stores one of the transcription codes.
    const codes = [...new Set([...stored, 'audio_too_large', 'audio_too_long', 'unsupported_mime', 'empty_transcript', 'stt_failed'])]
    for (const code of codes) {
      const said = reasonOf('failed', code === 'storage' ? 'storage: x' : code === 'dispatch' ? 'dispatch:X' : code)
      expect(said, code).toMatch(/^[A-Z].*\.$/)
      expect(said, code).not.toBe(GENERAL)
      expect(said, code).not.toContain('_')
    }
  })

  it('has its own sentence for every reason a confirmed voice request can be refused a fix', () => {
    const dispatch = read('_shared/dispatch.ts')
    const resolved = read('_shared/fix-report-truth.ts')
    const block = resolved.slice(resolved.indexOf('export function fixDispatchResolvedBlock('))
    const inCode = (src: string) => [...src.matchAll(/code: '([A-Z_]+)'/g)].map((m) => m[1]!)
    const safety = [.../type SafetyCode = (.+)/.exec(read('_shared/safety-stops.ts'))![1]!.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]!)
    // Voice skips the membership check (its own gate ran) and is a person's dispatch, so the first
    // three never come back; the last two are handled before the reason is stored.
    const never = new Set(['FORBIDDEN', 'READY_TO_DRAFT', 'WAITING_FOR_TIME', 'ALREADY_DISPATCHED', 'AUTOFIX_DISABLED'])
    const codes = [...new Set([...inCode(dispatch), ...inCode(block.slice(0, block.indexOf('\n}\n'))), ...safety])].filter((c) => !never.has(c))
    expect(codes).toEqual(expect.arrayContaining(['FEATURE_REQUEST', 'ALREADY_FIXED', 'REPORT_DISMISSED', 'PROJECT_PAUSED', 'DISPATCH_FAILED']))
    const general = reasonOf('failed', 'dispatch:unknown')
    for (const code of codes) {
      const said = reasonOf('failed', `dispatch:${code}`)
      expect(said, code).toMatch(/^[A-Z].*\.$/)
      expect(said, code).not.toContain(code)
      if (code !== 'DISPATCH_FAILED') expect(said, code).not.toBe(general)
    }
  })

  it('a refused request gets one general sentence, whatever words matched', () => {
    const said = reasonOf('refused', 'rotate,トークン')
    expect(said).toBe(reasonOf('refused', 'rollback'))
    expect(said).toBe(reasonOf('refused', null))
    expect(said).not.toMatch(/rotate|トークン/)
  })

  it('never passes on what is stored: no raw text, no storage error, no dispatch code', () => {
    for (const [status, raw] of [['refused', 'secret'], ['failed', 'storage: Object p1/abc.ogg not found'], ['failed', 'dispatch:NEW_CODE'], ['failed', 'anything at all'], ['failed', 'constructor']]) {
      const out = voiceSessionForClient({ id: 's', status: status!, refusal_reason: raw! })
      expect(Object.keys(out)).not.toContain('refusal_reason')
      expect(typeof out.reason).toBe('string')
      expect(out.reason).not.toMatch(/abc\.ogg|NEW_CODE|anything at all|function/)
    }
  })

  it('is null for a request that was neither refused nor failed', () => {
    for (const status of ['received', 'awaiting_confirm', 'confirmed', 'dispatched', 'cancelled', 'expired']) expect(reasonOf(status, null)).toBeNull()
  })
})

describe('the two voice reads', () => {
  const src = read('api/routes/intake-voice.ts')
  const part = (from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to))

  it('read the stored reason and answer through voiceSessionForClient only', () => {
    for (const body of [part("app.get('/v1/intake/voice/sessions'", "app.get('/v1/intake/voice/:id'"), part("app.get('/v1/intake/voice/:id'", "app.post('/v1/intake/voice/:id/confirm'")]) {
      expect(body).toContain('.select(SESSION_SELECT)')
      expect(body).toContain('voiceSessionForClient')
      expect(body).not.toContain('refusal_reason')
    }
  })
})
