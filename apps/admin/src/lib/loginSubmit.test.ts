/**
 * FILE: apps/admin/src/lib/loginSubmit.test.ts
 * PURPOSE: The login form does what the selected tab says on both tracks
 *          (QA #13: the tester track sent an email link for every submit).
 */

import { describe, expect, it } from 'vitest'
import { CONFIRMATION_EMAIL_FAILED, CONFIRMATION_EMAIL_FAILED_SELF_HOSTED, classifyAuthError, emailFormatProblem, loginActionFor, mailRequestError } from './loginSubmit'

describe('emailFormatProblem', () => {
  it('accepts a full address', () => {
    expect(emailFormatProblem('sakura@gmail.com')).toBeNull()
    expect(emailFormatProblem('a.b+tag@mail.example.co.jp')).toBeNull()
    expect(emailFormatProblem('')).toBeNull()
  })

  it('names what is wrong with an address the mail server would refuse', () => {
    expect(emailFormatProblem('sakura@gmail')).toContain('"gmail" is not a full domain')
    expect(emailFormatProblem('sakura@gmail.')).toContain('not a full domain')
    expect(emailFormatProblem('sakura')).toContain('whole email address')
    expect(emailFormatProblem('@gmail.com')).toContain('whole email address')
    expect(emailFormatProblem('sa kura@gmail.com')).toContain('spaces')
  })
})

describe('classifyAuthError server failures', () => {
  it('never shows a raw empty object', () => {
    const msg = classifyAuthError('{}', { cloud: true })
    expect(msg).not.toContain('{}')
    expect(msg).toContain('nothing was saved')
    expect(classifyAuthError('', { cloud: true })).toContain('nothing was saved')
  })

  it('explains a confirmation email the mail server refused', () => {
    expect(classifyAuthError('Error sending confirmation email', { cloud: true })).toBe(CONFIRMATION_EMAIL_FAILED)
    expect(classifyAuthError('Unable to validate email address: invalid format', { cloud: true })).toBe(CONFIRMATION_EMAIL_FAILED)
  })

  it('does not blame the address on an own server that may not send mail', () => {
    const msg = classifyAuthError('Error sending confirmation email', { cloud: false })
    expect(msg).toBe(CONFIRMATION_EMAIL_FAILED_SELF_HOSTED)
    expect(msg).toContain('may not send mail')
    expect(classifyAuthError('Unable to validate email address: invalid format', { cloud: false })).toBe(CONFIRMATION_EMAIL_FAILED)
  })

  it('names the password rule', () => {
    expect(classifyAuthError('Password should be at least 6 characters.', { cloud: true })).toContain('at least 6')
  })
})

describe('loginActionFor', () => {
  it('honours the Password tab on the tester track', () => {
    expect(loginActionFor('login', 'tester')).toBe('password')
  })

  it('creates a tester account from the sign-up form', () => {
    expect(loginActionFor('signup', 'tester')).toBe('tester-signup')
  })

  it('uses the tester email link, which may create the account, on the tester track', () => {
    expect(loginActionFor('magic', 'tester')).toBe('tester-email-link')
  })

  it('keeps the console email link (existing accounts only) on the console track', () => {
    expect(loginActionFor('magic', 'console')).toBe('email-link')
    expect(loginActionFor('signup', 'console')).toBe('signup')
    expect(loginActionFor('login', 'console')).toBe('password')
  })

  it('sends a reset email from the forgot form on either track', () => {
    expect(loginActionFor('forgot', 'console')).toBe('reset')
    expect(loginActionFor('forgot', 'tester')).toBe('reset')
  })
})

describe('classifyAuthError', () => {
  it('keeps the existing mappings', () => {
    expect(classifyAuthError('Invalid login credentials', { cloud: true })).toMatch(/Invalid email or password/)
    expect(classifyAuthError('User already registered', { cloud: true })).toMatch(/already exists/)
  })
})

describe('mailRequestError', () => {
  it('names a missing connection and too many requests', () => {
    expect(mailRequestError('Failed to fetch')).toContain('Cannot reach the server')
    expect(mailRequestError('Load failed')).toContain('Cannot reach the server')
    expect(mailRequestError('Request rate limit reached')).toContain('Too many attempts')
  })

  it.each([undefined, '', '{}', 'Signups not allowed for otp', 'email rate limit exceeded', 'For security purposes, you can only request this after 51 seconds.', 'Error sending recovery email'])(
    'has nothing to say about %s',
    (raw) => expect(mailRequestError(raw)).toBeNull(),
  )
})
