// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { isSignInControlText, pickIdentifierField } from './sign-in.js'

const input = (type: string, extra: Partial<{ autocomplete: string; name: string; id: string }> = {}) => ({ type, autocomplete: '', name: '', id: '', ...extra })

describe('isSignInControlText', () => {
  it('matches short sign-in labels in English and Japanese', () => {
    for (const t of ['Sign in', 'Log in', 'Login', 'sign-in', 'SIGN IN →', 'ログイン', 'サインイン']) expect(isSignInControlText(t)).toBe(true)
  })

  it('never matches sign-up, a sentence, or a word that only contains "login"', () => {
    for (const t of ['Sign up', 'Create account and sign in', 'Register', 'Already have an account? You can sign in from the page on the left of this panel', 'Blogin', '']) {
      expect(isSignInControlText(t)).toBe(false)
    }
  })
})

describe('pickIdentifierField', () => {
  it('prefers an email field', () => {
    expect(pickIdentifierField([input('text', { name: 'company' }), input('email')])).toBe(1)
  })

  it('then an autocomplete hint', () => {
    expect(pickIdentifierField([input('text', { name: 'company' }), input('text', { autocomplete: 'username' })])).toBe(1)
  })

  it('then a name or id that says so', () => {
    expect(pickIdentifierField([input('text', { name: 'company' }), input('text', { id: 'login-id' })])).toBe(1)
  })

  it('then the only plain text field', () => {
    expect(pickIdentifierField([input('text')])).toBe(0)
  })

  it('gives up when it cannot tell several plain fields apart', () => {
    expect(pickIdentifierField([input('text'), input('text')])).toBe(-1)
    expect(pickIdentifierField([])).toBe(-1)
  })
})
