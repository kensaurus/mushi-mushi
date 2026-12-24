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
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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
    const links = Array.from(byTestId('home-voice')!.querySelectorAll('li a'))
    expect(Array.from(byTestId('home-voice')!.querySelectorAll('li')).map((l) => l.textContent)).toEqual(['●36Your users', '■13Your team', '▲5Agents', '◆611Machines and checks'])
    expect(links[0]!.getAttribute('href')).toBe('/reports?status=active&days=30&reporter_kind=end_user')
    // The picture says the same in words for a screen reader.
    expect(byTestId('stacked-share-bar')!.getAttribute('aria-label')).toBe('Reports by who wrote them: Your users 36, Your team 13, Agents 5, Machines and checks 611')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('says whose reports, how many, over what window and when they were counted (G3)', async () => {
    // The console leaves the year out only for a day in this year.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-14T09:00:00Z') })
    onTestFinished(() => { vi.useRealTimers() })
    await render(voiceModel({ end_user: 36, operator: 13, tester: 0, agent: 5, machine: 611, all: 665 }), false, '2026-12-14T05:02:00Z')
    expect(container.textContent).toContain('36of 665 reports, 30 days')
    // How it is counted, and when, are behind the (i) and read by a screen reader (G3).
    expect(container.querySelector('button')!.getAttribute('aria-label')).toMatch(/^Counted as the Bugs list counts them, test reports left out, 14 Dec \d\d:\d\d\./)
  })

  it('adds the note when your users wrote under 10%, and not otherwise', async () => {
    await render(voiceModel({ end_user: 36, operator: 13, tester: 0, agent: 5, machine: 611, all: 665 }))
    expect(byTestId('home-voice-note')!.textContent).toBe('Only 36 of 665 reports came from your users. Numbers counted from reports count your users only; the rest count all activity in this app.')
    await render(voiceModel({ end_user: 50, operator: 10, tester: 0, agent: 0, machine: 40, all: 100 }))
    expect(byTestId('home-voice-note')).toBeNull()
  })

  it('gives paid testers their own mark and colour, only when they wrote some', async () => {
    await render(voiceModel({ end_user: 36, operator: 13, tester: 21, agent: 5, machine: 590, all: 665 }))
    const tester = Array.from(byTestId('home-voice')!.querySelectorAll('li')).find((l) => l.textContent!.includes('Paid testers'))!
    expect(tester.textContent).toBe('★21Paid testers')
    expect(tester.querySelector('a')!.getAttribute('href')).toBe('/reports?status=active&days=30&reporter_kind=tester')
    expect(tester.querySelector('[aria-hidden]')!.className).toContain('text-act-run')
    expect(byTestId('stacked-share-bar')!.querySelector('[data-segment="tester"]')!.className).toContain('bg-act-run')
  })

  it('counts reports with no writer apart, and says when the counts failed', async () => {
    await render(voiceModel({ end_user: 5, operator: 0, tester: 0, agent: 0, machine: 90, all: 100 }))
    expect(byTestId('home-voice-unknown')!.textContent).toBe('5 more with no writer recorded.')
    await render(null, true)
    // Never a 0 for a count nobody could read.
    expect(container.textContent).toContain('—Could not be counted just now.')
  })
})
