/**
 * @vitest-environment jsdom
 */

/**
 * user-walk UW-14 (2026-12-06): "Delete app" on the public demo showed the generic type-the-slug
 * dialog, so typing mushi-demo enabled Delete. The page now shows why it cannot be deleted, names
 * the docs /connect page, and offers no Delete button; other apps keep the danger dialog.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PublicDemoDeleteNotice } from './PublicDemoDeleteNotice'
import { isPublicDemo } from '../../lib/publicDemo'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('PublicDemoDeleteNotice', () => {
  it('names the docs /connect page, offers no Delete and closes', async () => {
    const onClose = vi.fn()
    await act(async () => {
      root.render(createElement(PublicDemoDeleteNotice, { name: 'Mushi demo (sample data)', onClose }))
    })
    const text = document.body.textContent ?? ''
    expect(text).toContain('Mushi demo (sample data) cannot be deleted')
    expect(text).toContain('docs /connect page')
    const buttons = [...document.body.querySelectorAll('button')].map((b) => b.textContent?.trim())
    expect(buttons.some((b) => /delete/i.test(b ?? ''))).toBe(false)
    await act(async () => {
      ;(document.body.querySelector('[data-testid="public-demo-delete-close"]') as HTMLButtonElement).click()
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('the projects page shows it, not the type-the-slug dialog, for the public demo only', () => {
    expect(isPublicDemo({ name: 'Mushi demo (sample data)', slug: 'mushi-demo' })).toBe(true)
    expect(isPublicDemo({ name: 'demo-app', slug: 'demo-app' })).toBe(false)
    const page = readFileSync(resolve(__dirname, '../../pages/ProjectsPage.tsx'), 'utf8')
    expect(page).toContain('{pendingDelete && isPublicDemo(pendingDelete) && (')
    expect(page).toContain('{pendingDelete && !isPublicDemo(pendingDelete) && (')
  })
})
