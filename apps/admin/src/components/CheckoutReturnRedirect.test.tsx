/**
 * @vitest-environment jsdom
 */

/**
 * Back from Stripe on a browser that had opened the console before (2026-12-18): the app switcher,
 * above the routes, wrote ?project= against /billing/success in the same moment the redirect ran,
 * and a one-shot <Navigate> left the buyer on a blank /billing/success. `Switcher` here does what the
 * real one does with a cached team list: on its first effect it adds the app to the URL it saw. Like
 * the real one (in Layout) it wraps the routes, so its effect runs after the redirect's.
 */

import { act, createElement, Fragment, useEffect, useRef, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CheckoutReturnRedirect } from './CheckoutReturnRedirect'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const seen = { href: '' }

function Switcher({ children }: { children: ReactNode }) {
  const [params, setParams] = useSearchParams()
  const done = useRef(false)
  useEffect(() => {
    if (done.current || params.get('project')) return
    done.current = true
    const next = new URLSearchParams(params)
    next.set('project', 'p1')
    setParams(next, { replace: true })
  }, [params, setParams])
  return children
}

function Where() {
  const l = useLocation()
  seen.href = l.pathname + l.search
  return null
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function land(path: string, redirect: ReturnType<typeof createElement>) {
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(Where),
        createElement(
          Switcher,
          null,
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/billing/success', element: redirect }),
            createElement(Route, { path: '/team', element: createElement(Fragment) }),
          ),
        ),
      ),
    )
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  return seen.href
}

describe('the Stripe return redirect', () => {
  it('reaches Billing with the outcome even when the switcher writes the app at the same time', async () => {
    expect(await land('/billing/success', createElement(CheckoutReturnRedirect, { outcome: 'success' }))).toBe(
      '/team?view=billing&checkout=success&project=p1',
    )
  })

  it('a one-shot Navigate is left on the return page (the bug this replaces)', async () => {
    expect(await land('/billing/success', createElement(Navigate, { to: '/team?view=billing&checkout=success', replace: true }))).toBe(
      '/billing/success?project=p1',
    )
  })

  it('keeps an app already in the return URL', async () => {
    expect(await land('/billing/success?project=p9', createElement(CheckoutReturnRedirect, { outcome: 'cancelled' }))).toBe(
      '/team?view=billing&checkout=cancelled&project=p9',
    )
  })
})
