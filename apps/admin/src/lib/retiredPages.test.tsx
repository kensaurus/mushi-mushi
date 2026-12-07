/**
 * FILE: apps/admin/src/lib/retiredPages.test.tsx
 * PURPOSE: The retired pages' old URLs land on their new page, with the app
 *          and other params kept (MB-013), and App.tsx routes them there.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RETIRED_PAGES, RetiredPageRedirect, retiredPageTarget, type RetiredPath } from './retiredPages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const APP = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'App.tsx'), 'utf8')

function Landed() {
  const { pathname, search, hash } = useLocation()
  return createElement('output', { 'data-testid': 'landed' }, `${pathname}${search}${hash}`)
}

describe('retired console pages', () => {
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

  it('sends Experiments and Plugins to Settings, Feature requests to Help & support', () => {
    expect(RETIRED_PAGES).toEqual({ '/experiments': '/settings', '/marketplace': '/settings', '/feature-board': '/feedback' })
  })

  it('keeps the app and other params, drops the old page tab, keeps the hash', () => {
    expect(retiredPageTarget('/experiments', '?project=p1&tab=new&from=slack', '#top')).toBe('/settings?project=p1&from=slack#top')
    expect(retiredPageTarget('/feature-board', '')).toBe('/feedback')
  })

  it('tells someone who followed an old Plugins link where plugins went (lead 2026-12-07)', () => {
    expect(retiredPageTarget('/marketplace', '?project=p1&tab=installed')).toBe('/settings?project=p1&retired=plugins')
  })

  for (const path of Object.keys(RETIRED_PAGES) as RetiredPath[]) {
    it(`${path} lands on ${RETIRED_PAGES[path]} through the router`, () => {
      act(() =>
        root.render(
          createElement(
            MemoryRouter,
            { initialEntries: [`${path}?project=p1&tab=browse`] },
            createElement(
              Routes,
              null,
              createElement(Route, { path, element: createElement(RetiredPageRedirect, { path }) }),
              createElement(Route, { path: '*', element: createElement(Landed) }),
            ),
          ),
        ),
      )
      const note = path === '/marketplace' ? '&retired=plugins' : ''
      expect(host.querySelector('[data-testid="landed"]')?.textContent).toBe(`${RETIRED_PAGES[path]}?project=p1${note}`)
    })

    it(`App.tsx routes ${path} to the redirect, not the old page`, () => {
      expect(APP).toContain(`<Route path="${path}" element={<RetiredPageRedirect path="${path}" />} />`)
    })
  }

  it('App.tsx no longer loads the retired pages', () => {
    expect(APP).not.toMatch(/import\('\.\/pages\/(ExperimentsPage|MarketplacePage|FeatureBoardPage)'\)/)
  })
})
