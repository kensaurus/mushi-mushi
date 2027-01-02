import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_ANSWER, NOT_SENT } from './connection'

const mfa = vi.hoisted(() => ({ listFactors: vi.fn(), enroll: vi.fn(), unenroll: vi.fn(), challengeAndVerify: vi.fn() }))
vi.mock('./supabase', () => ({ supabase: { auth: { mfa } } }))

import { removeFactor, startEnrolment, verifyCode } from './mfa'

const refused = new AuthApiError('Invalid TOTP code entered', 422, 'mfa_verification_failed')
const lost = new AuthRetryableFetchError('Failed to fetch', 0)
const gateway = new AuthRetryableFetchError('Bad Gateway', 502)
const WRONG = /^That code did not work\./

beforeEach(() => {
  for (const fn of Object.values(mfa)) fn.mockReset()
  mfa.listFactors.mockResolvedValue({ data: { all: [], totp: [] }, error: null })
})
afterEach(() => vi.restoreAllMocks())

describe('verifyCode', () => {
  const answers = (...errors: Array<Error | null>) => { for (const error of errors) mfa.challengeAndVerify.mockResolvedValueOnce({ data: null, error }) }

  it('calls a code wrong only when the server refused it', async () => {
    answers(refused)
    expect(await verifyCode('f1', '123456')).toEqual({ ok: false, error: expect.stringMatching(WRONG) })
  })

  it.each([['no answer', lost], ['a gateway in its place', gateway]])('%s: the code is not called wrong', async (_, error) => {
    answers(error)
    expect(await verifyCode('f1', '123456')).toEqual({ ok: false, error: NO_ANSWER })
  })

  it('without a network it says that nothing was sent', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    answers(lost)
    expect(await verifyCode('f1', '123456')).toEqual({ ok: false, error: NOT_SENT })
  })

  it.each([['refused', refused], ['without an answer', lost]])('two apps, the first %s, the second right: signed in', async (_, first) => {
    answers(first, null)
    expect(await verifyCode(['f1', 'f2'], '123 456')).toEqual({ ok: true })
    expect(mfa.challengeAndVerify.mock.calls.map(([c]) => c)).toEqual([{ factorId: 'f1', code: '123456' }, { factorId: 'f2', code: '123456' }])
  })

  it.each([[[lost, refused]], [[refused, lost]]])('two apps, one without an answer and one refused: it may still be right', async (errors) => {
    answers(...errors)
    expect(await verifyCode(['f1', 'f2'], '123456')).toEqual({ ok: false, error: NO_ANSWER })
  })
})

describe('startEnrolment', () => {
  it('says that there was no answer, not "Failed to fetch"', async () => {
    mfa.enroll.mockResolvedValue({ data: null, error: lost })
    expect(await startEnrolment()).toEqual({ ok: false, error: NO_ANSWER })
  })

  it('keeps the reason of a refusal', async () => {
    mfa.enroll.mockResolvedValue({ data: null, error: new AuthApiError('Too many factors', 422, 'too_many_enrolled_mfa_factors') })
    expect(await startEnrolment()).toEqual({ ok: false, error: 'Too many factors' })
  })
})

describe('removeFactor', () => {
  it('says that there was no answer, and keeps the reason of a refusal', async () => {
    mfa.unenroll.mockResolvedValueOnce({ data: null, error: lost }).mockResolvedValueOnce({ data: null, error: new AuthApiError('Factor not found', 404, 'mfa_factor_not_found') })
    expect(await removeFactor('f1')).toEqual({ ok: false, error: NO_ANSWER })
    expect(await removeFactor('f1')).toEqual({ ok: false, error: 'Factor not found' })
  })
})
