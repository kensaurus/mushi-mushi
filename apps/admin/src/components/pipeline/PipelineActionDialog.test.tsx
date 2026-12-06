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

async function render(action: 'dismiss' | 'mark_fixed' | 'close', onConfirm = vi.fn()) {
  await act(async () => {
    root.render(createElement(PipelineActionDialog, { pending: { action, fixIds: ['f1', 'f2'], reportIds: ['r1', 'r2'], target: '2 reports' }, busy: false, onConfirm, onCancel: vi.fn() }))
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

  it('posting the reason on GitHub is off unless ticked, and says who reads it', async () => {
    const onConfirm = await render('close')
    expect(box()).toBeDefined()
    expect(box()!.checked).toBe(false)
    expect(document.body.textContent).toContain('anyone who can see the repo reads it')
    await typeReason('Folded into #1392')
    await act(async () => closeButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('Folded into #1392', undefined, { commentOnPr: false })
  })

  it('ticked, it asks to post the reason on the pull request', async () => {
    const onConfirm = await render('close')
    await typeReason('Folded into #1392')
    await act(async () => box()!.click())
    await act(async () => closeButton()!.click())
    expect(onConfirm).toHaveBeenCalledWith('Folded into #1392', undefined, { commentOnPr: true })
  })

  it('other actions have no such box', async () => {
    await render('dismiss')
    expect(box()).toBeUndefined()
  })
})
