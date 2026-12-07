/**
 * @vitest-environment jsdom
 *
 * console-design 2026-12-07: a dialog whose primary button starts disabled (Who pays is
 * still loading) left keyboard focus on the page behind it.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { ConfirmDialog } from './ConfirmDialog'

it('focus lands inside the dialog when its primary button is disabled', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const outside = document.body.appendChild(document.createElement('button'))
  outside.focus()
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(createElement(ConfirmDialog, { title: 'Start a fix?', body: 'b', confirmLabel: 'Start a fix', confirmDisabled: true, onConfirm: () => {}, onCancel: () => {} })))
  const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]')!
  expect(dialog.contains(document.activeElement)).toBe(true)
  expect((document.activeElement as HTMLButtonElement).disabled).toBe(false)
  act(() => root.unmount())
})
