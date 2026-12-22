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
import { Modal } from './Modal'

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

// console-design 2026-12-07: with the primary disabled, focus landed on the close button, so Enter
// closed the dialog. A dialog whose first job is typing marks its field, and starts there.
it('focus starts on the field marked data-autofocus, before the primary and the close button', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const field = createElement('textarea', { 'data-testid': 'first-job', 'data-autofocus': true })
  await act(async () => root.render(createElement(ConfirmDialog, { title: 'Ask for changes', confirmLabel: 'Send', confirmDisabled: true, onConfirm: () => {}, onCancel: () => {} }, field)))
  expect((document.activeElement as HTMLElement).getAttribute('data-testid')).toBe('first-job')
  act(() => root.unmount())
})

// mushi-report e4859bd5: a title passed as an element left the dialog with no name.
it('is named by its title, whether that is text or an element', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const show = async (props: Partial<Parameters<typeof Modal>[0]>) => {
    await act(async () => root.render(createElement(Modal, { open: true, onClose: () => {}, children: 'body', ...props })))
    return document.querySelector('[role="dialog"]')!
  }
  const byElement = await show({ title: createElement('span', { className: 'text-danger' }, 'Delete tester account?') })
  expect(document.getElementById(byElement.getAttribute('aria-labelledby')!)?.textContent).toBe('Delete tester account?')
  const byText = await show({ title: 'Delete it?' })
  expect(byText.getAttribute('aria-label')).toBe('Delete it?')
  expect(byText.hasAttribute('aria-labelledby')).toBe(false)
  act(() => root.unmount())
})
