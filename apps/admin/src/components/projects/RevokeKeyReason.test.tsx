/**
 * User-walk 2026-12-06: the Revoke dialog had nowhere to say why a key was revoked.
 */
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RevokeKeyReasonField, revokeKeyInit } from './RevokeKeyReason'

describe('revokeKeyInit', () => {
  it('sends the trimmed reason in the body, never the URL, and no body when blank', () => {
    expect(revokeKeyInit('  Leaked in a CI log  ')).toEqual({ method: 'DELETE', body: JSON.stringify({ reason: 'Leaked in a CI log' }) })
    expect(revokeKeyInit('   ')).toEqual({ method: 'DELETE' })
    expect(JSON.parse(revokeKeyInit('x'.repeat(800)).body!).reason).toHaveLength(500)
  })
})

describe('RevokeKeyReasonField', () => {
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

  it('starts empty, is optional, and reports what is typed', async () => {
    let seen = ''
    function Harness() {
      const [v, setV] = useState('')
      seen = v
      return createElement(RevokeKeyReasonField, { value: v, onChange: setV })
    }
    await act(async () => root.render(createElement(Harness)))
    const field = container.querySelector('[data-testid="revoke-key-reason"]') as HTMLInputElement
    expect(field.value).toBe('')
    expect(field.required).toBe(false)
    expect(field.maxLength).toBe(500)
    expect(container.textContent).toContain('Why? (optional)')
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field, 'Rotated after the contractor left')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(seen).toBe('Rotated after the contractor left')
  })
})
