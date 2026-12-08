/**
 * @vitest-environment jsdom
 */

/**
 * The workflow step set by hand (ADR 0075 §4, ADR 0131 live walk 2026-12-08 finding 2): named as
 * a correction, not a status; closing is not one of its moves (it asks why, through "Not a code
 * bug"); a closed bug shows where it is. Rendered with the retries flag, the block must read.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { WorkflowStepOverride, selectableStatus } from './WorkflowStepOverride'
import { WaitingOnOwnerControl } from './WaitingOnOwnerControl'
import { comprehensionProblems } from '../../lib/comprehension'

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

const select = () => container.querySelector('select') as HTMLSelectElement
const options = () => Array.from(select().options).map((o) => ({ value: o.value, text: o.textContent, disabled: o.disabled }))

describe('WorkflowStepOverride', () => {
  it('is labelled as a correction by hand, and sets the step it is given', async () => {
    const onTriage = vi.fn(async () => {})
    act(() => root.render(createElement(WorkflowStepOverride, { status: 'classified', onTriage, saving: false })))
    expect(container.querySelector('label')!.textContent).toContain('Set the workflow step by hand')
    expect(container.querySelector('label')!.textContent).not.toMatch(/^Status/)
    expect(select().value).toBe('classified')
    expect(options().map((o) => o.value)).not.toContain('dismissed')
    await act(async () => {
      select().value = 'fixing'
      select().dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onTriage).toHaveBeenCalledWith({ status: 'fixing' })
  })

  it('shows a closed bug where it is, without offering to close by hand', () => {
    act(() => root.render(createElement(WorkflowStepOverride, { status: 'dismissed', onTriage: vi.fn(async () => {}), saving: false })))
    expect(select().value).toBe('dismissed')
    expect(options().filter((o) => o.value === 'dismissed')).toEqual([expect.objectContaining({ disabled: true })])
  })

  it('maps a legacy spelling to the step with its label', () => {
    expect(selectableStatus('resolved')).toBe('fixed')
    expect(selectableStatus('classified')).toBe('classified')
  })

  it('reads as one block with the retries flag: no status words repeated', () => {
    act(() =>
      root.render(
        createElement(
          'div',
          null,
          createElement(WaitingOnOwnerControl, { reportId: 'r1', customMetadata: { waiting_on_owner: { since: 's', reason: null } }, onChanged: vi.fn(), show: 'flag' }),
          createElement(WorkflowStepOverride, { status: 'classified', onTriage: vi.fn(async () => {}), saving: false }),
        ),
      ),
    )
    expect(container.textContent).not.toContain('Waiting on the owner')
    expect(comprehensionProblems(container)).toEqual([])
  })
})
