/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/recipe/PartPane.test.tsx
 * PURPOSE: A part of the app in hand, and the recipe file. A part that was never judged never reads
 *          "nothing to fix"; the button goes to the page that owns the part; a missing recipe file is
 *          said once.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecipeElementSummary, RecipeManifestStatus } from '../../lib/recipeTypes'

vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: null, loading: false, error: null, reload: vi.fn() }) }))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(), apiFetchMutate: vi.fn(), supabase: { auth: { getSession: vi.fn() } } }))

import { PartPane } from './PartPane'
import { RecipeFilePane } from './RecipeFilePane'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const AT = '2026-12-20T09:00:00Z'
const part = (key: RecipeElementSummary['key'], o: Partial<RecipeElementSummary> = {}): RecipeElementSummary => ({ key, label: key, lane: 'build', state: 'ok', reason: `${key} reason`, lastCheckedAt: AT, facts: {}, findingsCount: 0, links: [], ...o })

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
const draw = (el: ReactElement) => act(() => root.render(createElement(MemoryRouter, null, el)))
const show = (el: RecipeElementSummary) => draw(createElement(PartPane, { projectId: 'p', element: el }))
const text = () => host.textContent ?? ''

describe('PartPane', () => {
  it('says what is wrong, how it is checked, and goes to the page that owns it', () => {
    show(part('design', { state: 'drift', findingsCount: 41, reason: '41 hard-coded styles to swap.', links: [{ label: 'Design system', to: '/design' }], facts: { tokens: 12 } }))
    expect(text()).toContain('Needs you')
    expect(text()).toContain('41 problems to fix')
    expect(text()).toContain('The design scan reads your repo daily')
    expect(text()).toContain('Design tokens12')
    expect([...host.querySelectorAll('a[href="/design"]')]).toHaveLength(1)
  })

  it('leads to the design system page even when the server names no link', () => {
    show(part('design'))
    expect(host.querySelector('a[href="/design"]')).not.toBeNull()
  })

  it('never says "nothing to fix" about a part that was not judged', () => {
    for (const state of ['unknown', 'not_connected', 'error'] as const) {
      show(part('ci', { state, lastCheckedAt: null, findingsCount: 2 }))
      expect(text()).toContain('Not checked')
      expect(text()).toContain('cannot say yet whether anything here needs fixing')
      expect(text()).toContain('2 problems from an earlier check are still open.')
      expect(text()).not.toContain('Nothing open to fix')
    }
    show(part('ci'))
    expect(text()).toContain('Nothing open to fix')
    expect(text()).not.toContain('cannot say yet')
  })

  it('a part that is not set up says it once, and its zero facts are not measurements', () => {
    show(part('deploy', { state: 'not_connected', lastCheckedAt: null, reason: 'Not set up. Add deploy targets.', facts: { releases: 0, versionsSeen: 0 } }))
    expect(text().match(/Not set up/g)).toHaveLength(1)
    expect(host.querySelector('[data-testid="facts-not-checked"]')!.textContent).toMatch(/^Not checked: .+, .+$/)
  })
})

describe('RecipeFilePane', () => {
  const file = (o: Partial<RecipeManifestStatus> = {}): RecipeManifestStatus => ({ present: true, path: 'mushi.recipe.json', commitSha: 'abcdef1234', capturedAt: AT, validationErrors: [], ...o })

  it('says a missing recipe file once, not again as a file problem', () => {
    draw(createElement(RecipeFilePane, {
      builtAt: AT,
      manifest: file({ present: false, path: null, commitSha: null, capturedAt: null, validationErrors: [
        { severity: 'info', code: 'MANIFEST_MISSING', message: 'No mushi.recipe.json at the repo root.' },
        { severity: 'warn', code: 'OTHER', message: 'Something else.' },
      ] }),
    }))
    expect(text()).not.toContain('No mushi.recipe.json at the repo root.')
    expect(text()).toContain('at your repo root')
    expect(text()).toContain('Something else.')
  })

  it('names the commit it read, and lists every problem', () => {
    draw(createElement(RecipeFilePane, { builtAt: AT, manifest: file() }))
    expect(text()).toContain('at commit abcdef1.')
    expect(text()).toContain('OK')
    draw(createElement(RecipeFilePane, { builtAt: AT, manifest: file({ validationErrors: [{ severity: 'error', code: 'invalid_value', message: 'Not an https address.', path: 'deploy.targets[0].url' }] }) }))
    expect(text()).toContain('Needs you')
    expect(text()).toContain('Not an https address.')
    expect(text()).toContain('press Refresh')
  })
})
