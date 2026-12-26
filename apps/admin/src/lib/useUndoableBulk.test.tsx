/**
 * @vitest-environment jsdom
 *
 * Lead, 2026-12-24: when a bulk change changed nothing, Bugs still said "Dismissed" in green above
 * "0 of 2 changed; 2 were changed by someone else first."
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ undo: null as unknown, toasts: [] as Array<{ tone: string; title: string; text?: string; action?: { onClick: () => Promise<void> } }> }))
vi.mock('./supabase', () => ({ apiFetch: async () => ({ ok: true, data: m.undo }) }))
vi.mock('./toast', () => {
  const say = (tone: string) => (title: string, text?: string, action?: never) => void m.toasts.push({ tone, title, text, action })
  const toast = { success: say('success'), info: say('info'), warn: say('warn'), error: say('error') }
  return { useToast: () => toast }
})

import { useUndoableBulk, type BulkApplyResult } from './useUndoableBulk'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let announce: ReturnType<typeof useUndoableBulk>['announce']
function Probe() {
  announce = useUndoableBulk().announce
  return null
}
beforeEach(() => {
  m.toasts = []
  root = createRoot(document.createElement('div'))
  act(() => root.render(<Probe />))
})
afterEach(() => act(() => root.unmount()))

const said = (result: Partial<BulkApplyResult>) => {
  announce({ mutationId: 'm1', affected: 2, asked: 2, ...result }, { successTitle: 'Dismissed', successDescription: 'the server\'s line', onReload: () => {} })
  return m.toasts.at(-1)!
}

it('green only when every report changed', () => {
  expect(said({})).toMatchObject({ tone: 'success', title: 'Dismissed' })
  expect(said({ mutationId: null })).toMatchObject({ tone: 'success', title: 'Dismissed', action: undefined })
})

it('none changed: says so, without green and without Undo', () => {
  expect(said({ mutationId: null, affected: 0 })).toMatchObject({ tone: 'info', title: 'Nothing changed', text: "the server's line", action: undefined })
})

it('a part changed: the count leads, as a warning; reports that needed no change are no warning', () => {
  expect(said({ affected: 3, asked: 5 })).toMatchObject({ tone: 'warn', title: 'Dismissed: 3 of 5' })
  expect(said({ affected: 3, asked: 5, skipped: 1 })).toMatchObject({ tone: 'warn' })
  expect(said({ affected: 3, asked: 5, skipped: 2 })).toMatchObject({ tone: 'info', title: 'Dismissed: 3 of 5' })
})

it('Undo says how many it put back', async () => {
  const undone = async (restored: number) => {
    m.undo = { restored, notUndone: [] }
    await said({}).action!.onClick()
    return m.toasts.at(-1)!
  }
  expect(await undone(2)).toMatchObject({ tone: 'info', title: 'Undone' })
  expect(await undone(1)).toMatchObject({ tone: 'warn', title: 'Undone: 1 of 2' })
  expect(await undone(0)).toMatchObject({ tone: 'info', title: 'Nothing was undone' })
})
