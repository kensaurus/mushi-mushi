/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/pipeline/PipelineActionDialog.test.tsx
 * PURPOSE: The Fix progress close ("Not a code bug") carries the close
 *          picker's "Anything to add?" with the reason, in one step. Live
 *          walk 2026-12-05: saying why took a separate team note after the
 *          close.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PipelineActionDialog } from './PipelineActionDialog'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const CLOSE_LIST = [
  { id: 'f1', app: 'Shop', title: 'Fix the cart total', prUrl: 'https://github.com/acme/shop/pull/41', prNumber: 41 },
  { id: 'f2', app: 'Blog', title: 'Fix the footer link', prUrl: 'https://github.com/acme/blog/pull/7', prNumber: 7 },
]

async function render(action: 'dismiss' | 'mark_fixed' | 'close', onConfirm = vi.fn(), fixIds: string[] = ['f1', 'f2']) {
  await act(async () => {
    root.render(createElement(PipelineActionDialog, { pending: { action, fixIds, reportIds: fixIds.map((_, i) => `r${i + 1}`), target: `${fixIds.length} reports` }, busy: false, closeList: CLOSE_LIST, onConfirm, onCancel: vi.fn() }))
  })
  return onConfirm
}

const confirmButton = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Not a code bug')

describe('PipelineActionDialog close', () => {
  it('sends the reason and the note together', async () => {
    const onConfirm = await render('dismiss')
    const field = document.body.querySelector('[data-testid="close-note"]') as HTMLInputElement
    expect(field).not.toBeNull()
    expect(document.body.textContent).toContain('Kept as a team note on each report. The reporter does not see it.')
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field, ' handled by the payment provider ')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => confirmButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('wont_fix', 'handled by the payment provider')
  })

  it('a blank note sends none, and "It is fixed" has no note field', async () => {
    const onConfirm = await render('dismiss')
    await act(async () => confirmButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('wont_fix', undefined)
    await render('mark_fixed')
    expect(document.body.querySelector('[data-testid="close-note"]')).toBeNull()
  })
})

describe('PipelineActionDialog Close PR', () => {
  const closeButton = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Close PR')
  async function typeReason(text: string) {
    const field = document.body.querySelector('[data-testid="pipeline-action-reason"]') as HTMLTextAreaElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      set.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const box = () => Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.includes('Also post the reason'))?.querySelector('input') as HTMLInputElement | undefined
  const closeAll = () => Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.includes('Close these'))?.querySelector('input') as HTMLInputElement | undefined

  // Owner rule: no one-click bulk destructive action. Closing several PRs lists each one and asks
  // for its own tick, which starts off.
  it('on several PRs it lists each one (app, title, link) and stays off until "Close these 2" is ticked', async () => {
    const onConfirm = await render('close')
    const list = document.body.querySelector('[data-testid="pipeline-close-list"]')!
    expect(list.querySelectorAll('li')).toHaveLength(2)
    expect(list.textContent).toContain('Shop')
    expect(list.textContent).toContain('Fix the cart total')
    expect((list.querySelector('a[href="https://github.com/acme/shop/pull/41"]') as HTMLAnchorElement).textContent).toBe('#41')
    expect(list.textContent).toContain('Blog')
    expect(closeAll()!.checked).toBe(false)
    await typeReason('Superseded by the new branch')
    expect(closeButton()!.disabled).toBe(true)
    await act(async () => closeButton()!.click())
    expect(onConfirm).not.toHaveBeenCalled()
    await act(async () => closeAll()!.click())
    expect(closeButton()!.disabled).toBe(false)
    await act(async () => closeButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('Superseded by the new branch', undefined, { commentOnPr: false })
  })

  it('one PR needs no extra tick and shows no list', async () => {
    const onConfirm = await render('close', vi.fn(), ['f1'])
    expect(document.body.querySelector('[data-testid="pipeline-close-list"]')).toBeNull()
    expect(closeAll()).toBeUndefined()
    await typeReason('Folded into #1392')
    await act(async () => closeButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('Folded into #1392', undefined, { commentOnPr: false })
  })

  it('posting the reason on GitHub is off unless ticked, and says who reads it', async () => {
    const onConfirm = await render('close')
    expect(box()).toBeDefined()
    expect(box()!.checked).toBe(false)
    expect(document.body.textContent).toContain('anyone who can see the repo reads it')
    await typeReason('Folded into #1392')
    await act(async () => closeAll()!.click())
    await act(async () => closeButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('Folded into #1392', undefined, { commentOnPr: false })
  })

  it('ticked, it asks to post the reason on the pull request', async () => {
    const onConfirm = await render('close')
    await typeReason('Folded into #1392')
    await act(async () => box()!.click())
    await act(async () => closeAll()!.click())
    await act(async () => closeButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('Folded into #1392', undefined, { commentOnPr: true })
  })

  const folded = () => document.body.querySelector('[data-testid="pipeline-action-folded-into"]') as HTMLInputElement | null
  async function typeFolded(text: string) {
    const field = folded()!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  // ADR 0124: a PR closed because it was folded into another is recorded as folded, not rejected.
  it('"Folded into" sends the PR it was folded into, and refuses anything that is not a PR', async () => {
    const onConfirm = await render('close', vi.fn(), ['f1'])
    expect(folded()!.value).toBe('')
    await typeReason('Folded into the batch')
    await typeFolded('the big batch')
    expect(closeButton()!.disabled).toBe(true)
    await typeFolded('#1392')
    expect(closeButton()!.disabled).toBe(false)
    await act(async () => closeButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('Folded into the batch', undefined, { commentOnPr: false, foldedInto: '#1392' })
  })

  it('other actions have no such box', async () => {
    await render('dismiss')
    expect(folded()).toBeNull()
  })

  it('other actions have no such box (reason on GitHub)', async () => {
    await render('dismiss')
    expect(box()).toBeUndefined()
  })
})
