/**
 * FILE: apps/admin/src/components/members/AccessChangeList.test.tsx
 * PURPOSE: MB-106 (lead, 2026-12-07). The remove and demote dialogs say, before the click, which
 *          apps move to the team's owner and which keys stop working (by name and last use, with
 *          what may break), and list each key whose maker is unknown with its own revoke box:
 *          never revoked in bulk. Someone leaving is not asked about other people's keys.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ data: null as unknown, path: '' }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string) => {
    mocks.path = path
    return { data: mocks.data, loading: false, error: null, reload: vi.fn() }
  },
}))

import { AccessChangeList, type AccessPlan } from './AccessChangeList'

const PLAN: AccessPlan = {
  available: true,
  heir: 'owner-1',
  apps_moving: [{ id: 'a1', name: 'Shop app' }],
  keys_revoked: [
    { id: 'k1', label: 'cli-login', scopes: ['mcp:read', 'mcp:write'], last_used: '2026-12-01T10:00:00Z', app: 'a2', also_sends_reports: false },
  ],
  keys_narrowed: [
    { id: 'k2', label: 'mixed', scopes: ['report:write', 'mcp:read'], last_used: null, app: 'a1', also_sends_reports: true },
  ],
  keys_maker_unknown: [
    { id: 'u1', label: 'runner', scopes: ['mcp:read'], last_used: null, app: 'a2', also_sends_reports: false },
    { id: 'u2', label: 'Screens capture', scopes: ['mcp:read'], last_used: null, app: 'a2', also_sends_reports: false },
  ],
  keys_moving: 1,
  app_rows_deleted: [{ app: 'a2', role: 'admin' }],
  appNames: { a1: 'Shop app', a2: 'Blog' },
}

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

function render(props: Partial<Parameters<typeof AccessChangeList>[0]> = {}) {
  const onTickedChange = vi.fn()
  act(() => {
    root.render(createElement(AccessChangeList, { orgId: 'o1', userId: 'u9', change: 'remove', ticked: [], onTickedChange, ...props }))
  })
  return onTickedChange
}

describe('AccessChangeList', () => {
  it('names each key that stops working, and each that is narrowed to sending reports, with where and when last used', () => {
    mocks.data = PLAN
    render()
    expect(mocks.path).toBe('/v1/org/o1/members/u9/access-plan?change=remove')
    const text = container.textContent ?? ''
    expect(text).toContain('Shop app')
    expect(text).toContain('cli-login on Blog, last used by an app 1 Dec')
    expect(text).toContain('reads and changes reports from an editor, CLI or CI')
    // A key of theirs that also sends reports keeps sending them, handed to the owner (lead 2026-12-07).
    expect(text).toContain("They keep sending reports, now as the team's owner, and can do nothing else")
    expect(text).toContain('mixed on Shop app, not used by an app yet')
    expect(text).not.toContain('which stop')
    expect(text).toContain('bug reports keep arriving')
  })

  it('lists each key with no recorded maker with its own box, unticked, and ticks one at a time', () => {
    mocks.data = PLAN
    const onTickedChange = render()
    const boxes = [...container.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
    expect(boxes).toHaveLength(2)
    expect(boxes.every((b) => !b.checked)).toBe(true)
    act(() => boxes[1]!.click())
    expect(onTickedChange).toHaveBeenLastCalledWith(['u2'])
  })

  it('someone leaving is not asked about keys others may have made', () => {
    mocks.data = PLAN
    render({ selfLeaving: true })
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
  })

  it('asks the demote plan for a demotion', () => {
    mocks.data = PLAN
    render({ change: 'demote' })
    expect(mocks.path).toBe('/v1/org/o1/members/u9/access-plan?change=demote')
  })

  it('says nothing before the database change is live, and says so plainly when nothing moves', () => {
    mocks.data = { available: false }
    render()
    expect(container.textContent).toBe('')
    mocks.data = { available: true, apps_moving: [], keys_revoked: [], keys_maker_unknown: [], keys_moving: 0, app_rows_deleted: [] }
    render()
    expect(container.textContent).toBe('No apps or keys change hands.')
  })
})
