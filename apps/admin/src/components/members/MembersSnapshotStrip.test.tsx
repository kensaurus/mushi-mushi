/**
 * @vitest-environment jsdom
 */

/**
 * Members said "3 of 5 seats used" in its sentence, its Seats tile and the
 * seat card (console sweep, 2026-10-28). Since 2026-12-24 the tiles, the
 * banner and the card are one line, so every fact is said once, in it.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MembersSnapshotStrip, teamLine } from './MembersSnapshotStrip'
import { EMPTY_MEMBERS_STATS, type MembersStats } from './types'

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

function render(stats: Partial<MembersStats> | null, loading = false) {
  act(() => {
    root.render(createElement(MemoryRouter, null, createElement(MembersSnapshotStrip, { stats: stats && team(stats), loading, teamsEnabled: true, fetchedAt: null })))
  })
}

const team = (stats: Partial<MembersStats>): MembersStats => ({ ...EMPTY_MEMBERS_STATS, canManage: true, ...stats })
const line = (stats: Partial<MembersStats>, teamsEnabled = true) => {
  const { tone, text, plans } = teamLine(team(stats), teamsEnabled)
  return [tone, text, plans]
}

describe('MembersSnapshotStrip', () => {
  it('leaves the seats to the marks over the list, which draw them (2026-12-25)', () => {
    render({ memberCount: 3, seatLimit: 5, seatsUsed: 3 })
    expect(container.textContent).toBe('Everyone you invited has joined.')
  })

  it('makes the way to the plans the filled button only when no seat is left', () => {
    const cls = () => container.querySelector('a')?.className ?? ''
    render({ memberCount: 5, seatLimit: 5, seatsUsed: 5, atSeatCap: true })
    const filled = cls()
    render({ memberCount: 4, seatLimit: 5, seatsUsed: 4 })
    expect(filled).toContain('bg-brand')
    expect(cls()).not.toContain('bg-brand')
  })

  it('puts what stops the team first, with the way to billing', () => {
    expect(line({ planDisplayName: 'Free' }, false)).toEqual(['warn', 'Inviting people needs Studio or Enterprise. This team is on Free.', 'open'])
    expect(line({ memberCount: 5, seatLimit: 5, seatsUsed: 5, atSeatCap: true, pendingInvites: 1 })).toEqual(['danger', 'All 5 seats are used. Upgrade or remove someone before you invite more.', 'first'])
  })

  it('warns at the last seat and for an invite about to expire', () => {
    expect(line({ memberCount: 4, seatLimit: 5, seatsUsed: 4 })).toEqual(['warn', 'Everyone you invited has joined. One seat left.', 'open'])
    expect(line({ memberCount: 3, pendingInvites: 2, expiringSoonInvites: 1 })).toEqual(['warn', '2 invites not accepted yet, 1 about to expire.', undefined])
  })

  it('does not claim invites were accepted for a team of one', () => {
    expect(line({ memberCount: 1 })).toEqual(['ok', 'Just you so far. Invite a teammate to share the bugs and fixes.', undefined])
  })

  it('tells someone who cannot manage the team who can', () => {
    expect(line({ memberCount: 3, canManage: false })[1]).toBe('Everyone you invited has joined. Only owners and admins can change roles or remove people.')
    expect(line({ memberCount: 5, seatLimit: 5, seatsUsed: 5, atSeatCap: true, canManage: false })).toEqual(['warn', 'All 5 seats are used. An owner or admin can upgrade or remove someone.', undefined])
  })

  it('claims nothing while the numbers are read, or when they could not be', () => {
    render(null, true)
    expect(container.textContent).toBe('Reading seats and invites…')
    render(null)
    expect(container.textContent).toContain('could not be read')
    expect(container.textContent).not.toContain('Just you')
  })
})
