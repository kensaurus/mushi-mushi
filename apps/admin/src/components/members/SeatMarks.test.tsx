/**
 * @vitest-environment jsdom
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SeatMarks } from './SeatMarks'
import { EMPTY_MEMBERS_STATS, type MembersStats } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function draw(stats: Partial<MembersStats> | null) {
  act(() => root.render(createElement(SeatMarks, { stats: stats && { ...EMPTY_MEMBERS_STATS, ...stats } })))
  const marks = (seat: string) => host.querySelectorAll(`[data-seat="${seat}"]`).length
  return { taken: marks('taken'), invited: marks('invited'), free: marks('free'), text: host.textContent }
}

it('draws one mark for each seat: taken, held by an invite, free', () => {
  expect(draw({ memberCount: 3, pendingInvites: 1, seatLimit: 5 })).toEqual({ taken: 3, invited: 1, free: 1, text: '3 people1 invited1 free seat' })
})

it('draws nothing for a plan without a number of seats, or when the seats were not counted', () => {
  expect(draw({ memberCount: 3, seatLimit: null }).text).toBe('')
  expect(draw(null).text).toBe('')
})

it('says when the team is over the plan, and draws no free seat', () => {
  const seats = draw({ memberCount: 6, pendingInvites: 1, seatLimit: 5 })
  expect(seats.free).toBe(0)
  expect(seats.text).toContain('2 more than the plan’s 5 seats')
})

it('lets one mark stand for more seats on a large plan, and says so', () => {
  const seats = draw({ memberCount: 180, pendingInvites: 4, seatLimit: 400 })
  expect(seats.taken + seats.free).toBeLessThanOrEqual(80)
  expect(seats.text).toMatch(/One mark is up to \d+ seats\./)
})
