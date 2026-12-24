import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as MailFailure from './mailFailure'

const captureMessage = vi.fn()
vi.mock('./sentry', () => ({ Sentry: { captureMessage } }))

const CODE = 'over_email_send_rate_limit'

describe('noteMailFailure', () => {
  let noteMailFailure: typeof MailFailure.noteMailFailure

  // What was noted is kept per page load, so each test loads the module again.
  beforeEach(async () => {
    vi.resetModules()
    captureMessage.mockClear()
    ;({ noteMailFailure } = await import('./mailFailure'))
  })

  it("reports a server fault with its kind and status, without the server's words", () => {
    noteMailFailure('password reset', { status: 500, code: 'unexpected_failure', message: 'Error sending mail to sam@acme.example' })
    expect(captureMessage).toHaveBeenCalledOnce()
    expect(captureMessage.mock.calls[0]).toEqual([
      'Mail not sent: password reset',
      { level: 'error', tags: { surface: 'auth-mail' }, extra: { status: 500, code: 'unexpected_failure' } },
    ])
  })

  it('warns when the whole sign-in server is at its mail limit, without its words', () => {
    noteMailFailure('sign-in link', { status: 429, code: CODE, message: 'email rate limit exceeded' })
    expect(captureMessage.mock.calls).toEqual([[
      'Mail limit reached: sign-in link',
      { level: 'warning', tags: { surface: 'auth-mail' }, extra: { status: 429, code: CODE } },
    ]])
  })

  it('stays quiet about the pause for one address, which has the same code', () => {
    noteMailFailure('sign-in link', { status: 429, code: CODE, message: 'For security purposes, you can only request this after 51 seconds.' })
    expect(captureMessage).not.toHaveBeenCalled()
  })

  it('reports each kind once per page load', () => {
    for (let i = 0; i < 3; i++) {
      noteMailFailure('password reset', { status: 500 })
      noteMailFailure('password reset', { status: 429, code: CODE, message: 'email rate limit exceeded' })
      noteMailFailure('confirmation', { status: 504 })
    }
    expect(captureMessage.mock.calls.map((c) => c[0])).toEqual(['Mail not sent: password reset', 'Mail limit reached: password reset', 'Mail not sent: confirmation'])
  })

  it.each([null, {}, { status: 0 }, { status: 422 }, { status: 429, message: 'Request rate limit reached' }])('stays quiet for %o', (error) => {
    noteMailFailure('sign-in link', error)
    expect(captureMessage).not.toHaveBeenCalled()
  })
})
