/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/mailLinkProblem.test.tsx
 * PURPOSE: A link from a mail that no longer works says so, with the whole console and the
 *          installed Supabase library. The addresses are what the sign-in server answers with for
 *          a link it does not accept (asked on 2026-12-24).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/mushi-self', () => ({ getMushiSelf: () => null, initMushiSelf: async () => {} }))

const EXPIRED = 'error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb='
const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let host: HTMLDivElement
let root: Root
let recover: () => Response | Promise<Response>
let recovered: string[]

const text = () => host.textContent ?? ''
const path = () => window.location.pathname
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!

async function settle(until: () => boolean) {
  await act(async () => {
    await vi.waitFor(() => expect(until()).toBe(true), { timeout: 20_000 })
  })
}

/** A page load at this address: fresh modules, as in a browser. */
async function open(address: string) {
  window.history.replaceState({}, '', address)
  vi.resetModules()
  const { App } = await import('../App')
  await act(async () => root.render(createElement(BrowserRouter, null, createElement(App))))
  await settle(() => host.querySelector('form') !== null)
}

async function fill(id: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(`#${id}`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  recovered = []
  recover = () => json(200, {})
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('/auth/v1/recover')) {
      recovered.push(String(init?.body))
      return recover()
    }
    return json(200, {})
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  window.history.replaceState({}, '', '/')
})

describe('a password reset link that no longer works', () => {
  it.each([
    ['as the server sends it', `/reset-password#${EXPIRED}`],
    ['with the error in the query', `/reset-password?${EXPIRED}`],
  ])('stays on its page and says so, %s', async (_name, address) => {
    await open(address)
    expect(path()).toBe('/reset-password')
    expect(text()).toContain('This reset link has expired or was already used.')
    expect(host.querySelector('#new-password')).toBeNull()
  })

  it('never shows words from the address, and has a general sentence for a code it does not know', async () => {
    await open('/reset-password#error=access_denied&error_code=made_up&error_description=Call+this+number')
    expect(path()).toBe('/reset-password')
    expect(text()).toContain('This reset link did not work.')
    expect(text()).not.toMatch(/Call this number|made_up|access_denied/)
  })

  it.each([
    ['a link was sent', () => json(200, {})],
    ['one was asked for a moment ago', () => json(429, { code: 429, error_code: 'over_email_send_rate_limit', msg: 'For security purposes, you can only request this after 51 seconds.' })],
    ['the mail could not be sent', () => json(500, { code: 500, error_code: 'unexpected_failure', msg: 'Error sending recovery email' })],
  ])('asks for a new link once, and says the same when %s', async (_name, answer) => {
    recover = answer
    await open(`/reset-password#${EXPIRED}`)
    await fill('reset-email', 'me@example.com')
    await act(async () => button('Send a new link').click())
    await settle(() => text().includes('If an account uses'))
    expect(text()).toContain('If an account uses me@example.com, look in its inbox for a new reset link.')
    expect(recovered).toHaveLength(1)
    expect(JSON.parse(recovered[0]!)).toMatchObject({ email: 'me@example.com' })
    expect(button('Send a new link')).toBeUndefined()
  })

  it('says when the server cannot be reached, and lets the person try again', async () => {
    recover = () => Promise.reject(new TypeError('Failed to fetch'))
    await open(`/reset-password#${EXPIRED}`)
    await fill('reset-email', 'me@example.com')
    await act(async () => button('Send a new link').click())
    await settle(() => text().includes('Cannot reach the server'))
    expect(text()).not.toContain('If an account uses')
    expect(button('Send a new link').disabled).toBe(false)
  })
})

describe('a sign-in link that no longer works', () => {
  it.each([
    ['sign-in', `/dashboard#${EXPIRED}`, '/login'],
    ['deep', `/reports?project=p1#${EXPIRED}`, `/login?next=${encodeURIComponent('/reports?project=p1')}`],
    ['tester', `/tester/wallet#${EXPIRED}`, `/login?as=tester&next=${encodeURIComponent('/tester/wallet')}`],
  ])('says so on the sign-in page, and the error does not travel on (%s link)', async (_name, address, landsOn) => {
    await open(address)
    expect(text()).toContain('The link in that mail has expired or was already used.')
    expect(path() + window.location.search + window.location.hash).toBe(landsOn)
  })

  it('a plain visit to the sign-in page shows nothing of it', async () => {
    await open('/dashboard')
    expect(path()).toBe('/login')
    expect(text()).not.toContain('The link in that mail')
  })
})
