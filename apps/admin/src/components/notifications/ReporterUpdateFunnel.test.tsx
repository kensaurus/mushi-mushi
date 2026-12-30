/**
 * @vitest-environment jsdom
 *
 * Reporter updates leads with told / opened / replied, counted in bug
 * reports. Shares are of the reports told, and the sentence names how many
 * reporters have not opened their update.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReporterUpdateFunnel, funnelPct, funnelScope, funnelSentence, funnelTitle, leftOutSentence } from './ReporterUpdateFunnel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('funnel helpers', () => {
  it('shares are of the reports told, capped at 100%', () => {
    expect(funnelPct(10, 40)).toBe(25)
    expect(funnelPct(5, 0)).toBe(0)
    expect(funnelPct(50, 40)).toBe(100)
  })

  it('names the reporters who have not opened their update', () => {
    expect(funnelSentence({ told: 40, opened: 10, replied: 2 })).toMatch(/^30 of 40 reporters have not opened/)
    expect(funnelSentence({ told: 4, opened: 4, replied: 0 })).toBe('Every reporter opened their update.')
    expect(funnelSentence({ told: 0, opened: 0, replied: 0 })).toBe('No reporter has been told about a bug yet.')
  })
})

describe('ReporterUpdateFunnel', () => {
  it('says the answer over the picture, in the reports it counts', () => {
    expect(funnelTitle({ told: 45, opened: 0, replied: 0 })).toBe('Nobody has opened an answer yet')
    expect(funnelTitle({ told: 40, opened: 10, replied: 2 })).toBe('An answer was opened on 10 of 40 reports')
    expect(funnelTitle({ told: 4, opened: 4, replied: 0 })).toBe('An answer was opened on all 4 reports')
    expect(funnelTitle({ told: 0, opened: 0, replied: 0 })).toBe('Nobody has been answered yet')
  })

  it('does not call every answer opened when only one of a report\'s updates was', () => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(ReporterUpdateFunnel, { funnel: { told: 4, opened: 4, replied: 0 }, unopenedShownAbove: true, sent: { total: 9, unread: 5, last24h: 0 } }))))
    expect(host.textContent).toContain('An answer was opened on all 4 reports')
    expect(host.textContent).toContain('5 not opened')
  })

  it('keeps the counts of updates apart from the reports in the picture, each opening its list', () => {
    act(() => root.render(createElement(MemoryRouter, null, createElement(ReporterUpdateFunnel, { funnel: { told: 45, opened: 0, replied: 0 }, unopenedShownAbove: true, sent: { total: 160, unread: 160, last24h: 0 } }))))
    expect(host.querySelector('[data-testid="answers-ground"]')!.textContent).not.toContain('160')
    expect([...host.querySelectorAll('[data-testid="reporter-update-sent"] a')].map((a) => a.textContent)).toEqual(['160 sent', '160 not opened'])
  })

  it('shows told, opened and replied with their shares', () => {
    act(() => root.render(createElement(ReporterUpdateFunnel, { funnel: { told: 40, opened: 10, replied: 2 } })))
    const rows = Array.from(host.querySelectorAll('dl > div')).map((d) => d.textContent)
    expect(rows).toEqual(['Told40', 'Opened10 25%', 'Replied2 5%'])
  })

  // Fresh-eyes 2026-11-18: "over your latest 500 updates" with 2 sent, and
  // "2 not opened" said by the banner, the status and the funnel.
  it('says what it counts over and leaves the not-opened count to the banner', () => {
    expect(funnelScope(2)).toBeNull()
    expect(funnelScope(800)).toBe('over your latest 500 updates')
    expect(funnelScope(undefined)).toBe('over your latest 500 updates')
    act(() => root.render(createElement(ReporterUpdateFunnel, { funnel: { told: 2, opened: 0, replied: 0 }, totalUpdates: 2, unopenedShownAbove: true })))
    expect(host.textContent).toContain('Counted in bug reports a person sent you.')
    expect(host.textContent).not.toContain('over all 2 updates')
    expect(host.textContent).not.toContain('have not opened')
  })

  // Live walk 2026-12-01 (glot.it): "Total 500 · Unread 500 · Opened 0 (0%)": 500 was the
  // row cap, and the updates went to errors the SDK caught on its own.
  it('follows the server on the sample, and says which reports were left out', () => {
    expect(funnelScope(2000, false)).toBeNull()
    expect(funnelScope(2000, true, 500)).toBe('over your latest 500 updates')
    expect(leftOutSentence(0)).toBeNull()
    expect(leftOutSentence(1)).toMatch(/^1 other report also got updates/)
    expect(leftOutSentence(480)).toMatch(/^480 other reports also got updates, but Mushi Mushi caught them on its own/)
    act(() => root.render(createElement(ReporterUpdateFunnel, { funnel: { told: 20, opened: 3, replied: 1, leftOut: 480 }, totalUpdates: 2000, sampled: true, sampleSize: 500 })))
    expect(host.textContent).toContain('Counted in bug reports a person sent you, over your latest 500 updates.')
    expect(host.querySelector('[data-testid="reporter-update-funnel-left-out"]')?.textContent).toMatch(/^480 other reports/)
  })

  it('names what the updates said, each kind opening those in Sent, and nothing when there is one kind', () => {
    const funnel = { told: 4, opened: 4, replied: 0 }
    const show = (byType: Record<string, number>) =>
      act(() => root.render(createElement(MemoryRouter, null, createElement(ReporterUpdateFunnel, { funnel, byType }))))
    show({ classified: 2, fixed: 5, reward: 0 })
    const links = [...host.querySelectorAll('[data-testid="reporter-update-types"] a')]
    expect(links.map((a) => a.textContent)).toEqual(['5 Bug fixed', '2 Bug diagnosed'])
    expect(links[0]!.getAttribute('href')).toBe('/notifications?tab=inbox&type=fixed')
    show({ fixed: 5 })
    expect(host.querySelector('[data-testid="reporter-update-types"]')).toBeNull()
  })
})
