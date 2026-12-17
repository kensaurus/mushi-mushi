/**
 * @vitest-environment jsdom
 */

/**
 * Home's "whose voice" bar (owner's North Star UI spec, 2026-12-14, §3.6 item 2): every part a
 * link to the Bugs list it counts, the numbers in words (not only in the picture), and the one
 * line when your users wrote under 10% of the reports.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VoiceBarView } from './VoiceBar'
import { voiceModel } from '../../lib/reporterVoice'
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

async function render(model: ReturnType<typeof voiceModel>, failed = false, countedAt: string | null = null) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(VoiceBarView, { model, failed, countedAt })))
  })
}
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`)

describe('VoiceBarView', () => {
  it('names each writer with its count and links the list it counts', async () => {
    await render(voiceModel({ end_user: 36, operator: 13, tester: 0, agent: 5, machine: 611, all: 665 }))
    const links = Array.from(byTestId('home-voice-legend')!.querySelectorAll('a'))
    expect(links.map((a) => a.textContent)).toEqual(['Your users 36', 'Your team 13', 'Agents 5', 'Machines and checks 611'])
    expect(links[0]!.getAttribute('href')).toBe('/reports?status=active&days=30&reporter_kind=end_user')
    // The picture says the same in words for a screen reader.
    expect(byTestId('home-voice-bar')!.getAttribute('aria-label')).toBe('Reports by who wrote them: Your users 36, Your team 13, Agents 5, Machines and checks 611')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('says whose reports, how many, over what window and when they were counted (G3)', async () => {
    await render(voiceModel({ end_user: 36, operator: 13, tester: 0, agent: 5, machine: 611, all: 665 }), false, '2026-12-14T05:02:00Z')
    expect(container.textContent).toContain('Whose voice, last 30 days')
    // Round 2 of the text walls: a count and a time on screen, how it is counted in the (i).
    expect(container.querySelector('[data-testid="home-voice-caption"]')!.textContent).toContain('665 reports')
    expect(container.innerHTML).toContain('Counted as the Bugs list counts them, test reports left out.')
    // When it was counted, as "665 reports · 14 Dec 05:02" (G3 kept: whose, how many, when).
    expect(container.querySelector('[data-testid="home-voice-caption"]')!.textContent).toMatch(/665 reports · 14 Dec \d\d:\d\d/)
  })

  it('adds the note when your users wrote under 10%, and not otherwise', async () => {
    await render(voiceModel({ end_user: 36, operator: 13, tester: 0, agent: 5, machine: 611, all: 665 }))
    expect(byTestId('home-voice-note')!.textContent).toBe('Only 36 of 665 reports came from your users. Numbers counted from reports count your users only; the rest count all activity in this app.')
    await render(voiceModel({ end_user: 50, operator: 10, tester: 0, agent: 0, machine: 40, all: 100 }))
    expect(byTestId('home-voice-note')).toBeNull()
  })

  it('gives paid testers their own mark and colour, only when they wrote some', async () => {
    await render(voiceModel({ end_user: 36, operator: 13, tester: 21, agent: 5, machine: 590, all: 665 }))
    const tester = byTestId('home-voice-legend')!.querySelector('[data-kind="tester"]')!
    expect(tester.querySelector('a')!.textContent).toBe('Paid testers 21')
    expect(tester.querySelector('a')!.getAttribute('href')).toBe('/reports?status=active&days=30&reporter_kind=tester')
    expect(tester.querySelector('[aria-hidden]')!.className).toContain('text-act-run')
    expect(byTestId('home-voice-bar')!.querySelector('[data-segment="tester"]')!.className).toContain('bg-act-run')
    expect(byTestId('home-voice-legend')!.querySelector('[data-kind="end_user"] a')!.textContent).toBe('Your users 36')
  })

  it('counts reports with no writer apart, and says when the counts failed', async () => {
    await render(voiceModel({ end_user: 5, operator: 0, tester: 0, agent: 0, machine: 90, all: 100 }))
    expect(byTestId('home-voice-unknown')!.textContent).toBe('5 more with no writer recorded.')
    await render(null, true)
    expect(container.textContent).toContain('Could not count who wrote the reports just now.')
  })
})
