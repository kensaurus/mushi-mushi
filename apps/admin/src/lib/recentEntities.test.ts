/**
 * @vitest-environment jsdom
 *
 * Report titles belong to a team: the next person on this browser never sees
 * what the last one opened.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

const who = vi.hoisted(() => ({ id: 'a' as string | null }))
vi.mock('./accountSessions', () => ({ getAccountsSnapshot: () => ({ accounts: [], activeUserId: who.id }) }))
import { clearRecentEntities, recordVisit, useRecentEntities } from './recentEntities'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
/** What a palette opened now would list. */
function listed(): string[] {
  let labels: string[] = []
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(() => { labels = useRecentEntities().map((e) => e.label); return null })))
  act(() => root.unmount())
  return labels
}
const visit = (label: string) => recordVisit({ kind: 'report', id: label, label, url: `/reports/${label}` })

describe('recently opened items', () => {
  beforeEach(() => {
    localStorage.clear()
    who.id = 'a'
  })

  it('after an account switch: each person sees their own', () => {
    visit('title of a')
    who.id = 'b'
    expect(listed()).toEqual([])
    visit('title of b')
    expect(listed()).toEqual(['title of b'])
    who.id = 'a'
    expect(listed()).toEqual(['title of a'])
  })

  it('after a sign-out: nothing is left on the browser', () => {
    visit('title of a')
    clearRecentEntities()
    expect(JSON.stringify({ ...localStorage })).not.toContain('title of a')
    who.id = null
    visit('nobody')
    expect(listed()).toEqual([])
  })

  it('the old shared list is deleted, not shown', () => {
    localStorage.setItem('mushi:recent:entities:v1', JSON.stringify([{ kind: 'report', id: 'x', label: 'old title', url: '/x', at: 1 }]))
    expect(listed()).toEqual([])
    expect(localStorage.getItem('mushi:recent:entities:v1')).toBeNull()
  })
})
