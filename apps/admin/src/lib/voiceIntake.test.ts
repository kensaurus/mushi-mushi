/**
 * Voice intake client (suspected-bugs entries 5, 114 and 258): the upload-url call
 * carries the audio type the server requires, waiting requests past their
 * window read as expired, and intake is off unless turned on.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetchMutate = vi.fn()
const apiFetch = vi.fn()
const uploadToSignedUrl = vi.fn()

const open = vi.hoisted(() => ({ app: 'p' }))
vi.mock('./supabase', () => ({
  activeTenantHeaders: () => ({ 'X-Mushi-Project-Id': open.app, 'X-Mushi-Org-Id': `team-of-${open.app}` }),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  apiFetchMutate: (...args: unknown[]) => apiFetchMutate(...args),
  supabase: { storage: { from: () => ({ uploadToSignedUrl: (...args: unknown[]) => uploadToSignedUrl(...args) }) } },
}))

import { setOnline } from './__fixtures__/fakeCaches'
import { NOT_SENT } from './connection'
import {
  canConfirmVoiceSession,
  effectiveVoiceStatus,
  isVoiceIntakeEnabled,
  uploadAndSubmitVoice,
} from './voiceIntake'

beforeEach(() => {
  apiFetchMutate.mockReset()
  apiFetch.mockReset()
  uploadToSignedUrl.mockReset()
})

/** The mime the upload-url request asked for, or null when none was sent. */
async function mimeAskedFor(name: string, type: string): Promise<string | null> {
  apiFetchMutate.mockReset()
  apiFetchMutate.mockResolvedValue({ ok: false, error: { code: 'X', message: 'stop here' } })
  await uploadAndSubmitVoice(new File([new Uint8Array([1])], name, { type }), 'p')
  const call = apiFetchMutate.mock.calls[0]
  return call ? (JSON.parse(call[1].body) as { mime: string }).mime : null
}

describe('the audio type sent for upload', () => {
  it('maps every alias the server accepts to the canonical bucket type', async () => {
    expect(await mimeAskedFor('a', 'audio/webm;codecs=opus')).toBe('audio/webm')
    expect(await mimeAskedFor('a', 'audio/x-m4a')).toBe('audio/mp4')
    expect(await mimeAskedFor('a', 'audio/mp3')).toBe('audio/mpeg')
    expect(await mimeAskedFor('a', 'audio/x-wav')).toBe('audio/wav')
    expect(await mimeAskedFor('a', 'application/ogg')).toBe('audio/ogg')
  })

  it('falls back to the file extension when the browser gives no type or an alias the server refuses', async () => {
    expect(await mimeAskedFor('Recording 12.m4a', '')).toBe('audio/mp4')
    expect(await mimeAskedFor('memo.M4A', 'audio/mp4a-latm')).toBe('audio/mp4')
    expect(await mimeAskedFor('clip.opus', '')).toBe('audio/ogg')
  })

  it('sends nothing for formats the server cannot transcribe', async () => {
    expect(await mimeAskedFor('memo.caf', '')).toBeNull()
    expect(await mimeAskedFor('noext', 'video/mp4')).toBeNull()
  })
})

describe('uploadAndSubmitVoice', () => {
  it('asks for the upload URL with the mime the server requires and uploads under its type', async () => {
    apiFetchMutate.mockResolvedValue({
      ok: true,
      data: { bucket: 'voice-intake', path: 'p/x.m4a', signedUrl: 'https://s/u', token: 't', mime: 'audio/mp4' },
    })
    uploadToSignedUrl.mockResolvedValue({ error: null })
    apiFetch.mockResolvedValue({ ok: true, data: { session: { id: 's1', status: 'created' } } })

    const file = new File([new Uint8Array([1, 2, 3])], 'memo.m4a', { type: '' })
    const res = await uploadAndSubmitVoice(file, 'p')

    expect(res.ok).toBe(true)
    expect(apiFetchMutate).toHaveBeenCalledWith('/v1/intake/voice/upload-url', { headers: expect.objectContaining({ 'X-Mushi-Project-Id': 'p' }), body: JSON.stringify({ mime: 'audio/mp4' }) })
    expect(uploadToSignedUrl.mock.calls[0]?.[3]).toMatchObject({ contentType: 'audio/mp4' })
  })

  it('refuses an unreadable format in plain words without calling the server', async () => {
    const file = new File([new Uint8Array([1])], 'memo.caf', { type: '' })
    const res = await uploadAndSubmitVoice(file, 'p')
    expect(res).toEqual({ ok: false, message: expect.stringContaining('.m4a, .mp3, .ogg, .webm or .wav') })
    expect(apiFetchMutate).not.toHaveBeenCalled()
  })
})

describe('a recording without a network', () => {
  const file = () => new File([new Uint8Array([1])], 'memo.m4a', { type: 'audio/mp4' })
  beforeEach(() => {
    apiFetchMutate.mockResolvedValue({ ok: true, data: { bucket: 'voice-intake', path: 'p/x.m4a', signedUrl: 'https://storage.example/u', token: 't', mime: 'audio/mp4' } })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
  })
  afterEach(() => {
    setOnline(true)
    vi.unstubAllGlobals()
  })

  it('says it in our words, with and without a network', async () => {
    uploadToSignedUrl.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await uploadAndSubmitVoice(file(), 'p')).toEqual({ ok: false, message: 'The upload stopped before it finished. Try again.' })
    setOnline(false)
    expect(await uploadAndSubmitVoice(file(), 'p')).toEqual({ ok: false, message: NOT_SENT })
  })

  it('goes to one app from start to end, also when another is opened during the upload', async () => {
    uploadToSignedUrl.mockImplementation(async () => { open.app = 'q'; return { error: null } })
    apiFetch.mockResolvedValue({ ok: true, data: { session: { id: 's1', status: 'created' } } })
    await uploadAndSubmitVoice(file(), 'p')
    open.app = 'p'
    const own = { 'X-Mushi-Project-Id': 'p', 'X-Mushi-Org-Id': 'team-of-p' }
    expect([apiFetchMutate.mock.calls[0]![1].headers, apiFetch.mock.calls[0]![1].headers]).toEqual([own, own])
  })

  it('is not taken twice when only the answer got lost, and starts anew after a refusal', async () => {
    uploadToSignedUrl.mockResolvedValue({ error: null })
    const memo = file()
    apiFetch.mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK_ERROR', message: NOT_SENT } })
    await uploadAndSubmitVoice(memo, 'p')
    apiFetch.mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED', message: 'Slow down.' } })
    await uploadAndSubmitVoice(memo, 'p')
    apiFetch.mockResolvedValueOnce({ ok: true, data: { session: { id: 's1', status: 'created' } } })
    expect((await uploadAndSubmitVoice(memo, 'p')).ok).toBe(true)
    const [first, second, third] = apiFetch.mock.calls.map((c) => c[1])
    expect(second).toEqual(first)
    expect(third.idempotencyKey).not.toBe(first.idempotencyKey)
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(2)
  })
})

describe('effectiveVoiceStatus / canConfirmVoiceSession', () => {
  const now = Date.parse('2026-10-04T10:00:00Z')

  it('reads a waiting request past its window as expired', () => {
    const s = { status: 'awaiting_confirm', expires_at: '2026-10-04T09:59:00+00:00', confirm_token: 'vc_x' }
    expect(effectiveVoiceStatus(s, now)).toBe('expired')
    expect(canConfirmVoiceSession(s, now)).toBe(false)
  })

  it('lets a waiting request with a token be confirmed', () => {
    const s = { status: 'awaiting_confirm', expires_at: '2026-10-04T10:05:00+00:00', confirm_token: 'vc_x' }
    expect(effectiveVoiceStatus(s, now)).toBe('awaiting_confirm')
    expect(canConfirmVoiceSession(s, now)).toBe(true)
    expect(canConfirmVoiceSession({ ...s, confirm_token: null }, now)).toBe(false)
  })

  it('calls a filed report a filed report, and no fix ready that has no link', () => {
    expect(effectiveVoiceStatus({ status: 'confirmed', action: 'create_report', report_id: 'r1' }, now)).toBe('created')
    expect(effectiveVoiceStatus({ status: 'confirmed', action: 'open_draft_pr', report_id: 'r1' }, now)).toBe('confirmed')
    expect(effectiveVoiceStatus({ status: 'notified', pr_url: null }, now)).toBe('ended')
    expect(effectiveVoiceStatus({ status: 'notified', pr_url: 'https://github.test/pr/1' }, now)).toBe('notified')
  })

  it('leaves other statuses alone', () => {
    expect(effectiveVoiceStatus({ status: 'dispatched', expires_at: '2020-01-01T00:00:00Z' }, now)).toBe('dispatched')
  })
})

describe('isVoiceIntakeEnabled', () => {
  it('is off unless the project turned it on', () => {
    expect(isVoiceIntakeEnabled({})).toBe(false)
    expect(isVoiceIntakeEnabled(null)).toBe(false)
    expect(isVoiceIntakeEnabled({ voice_intake_enabled: false })).toBe(false)
    expect(isVoiceIntakeEnabled({ voice_intake_enabled: true })).toBe(true)
  })
})
