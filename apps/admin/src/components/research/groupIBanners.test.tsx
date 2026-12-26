/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/research/groupIBanners.test.tsx
 * PURPOSE: A status-banner action that used to go nowhere: Intelligence "Check LLM keys" opened Settings → General.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { IntelligenceStatusBanner } from '../intelligence/IntelligenceStatusBanner'
import { EMPTY_INTELLIGENCE_STATS } from '../intelligence/IntelligenceStatsTypes'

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

const findByText = (text: string) =>
  [...container.querySelectorAll('a,button')].find((el) => el.textContent?.trim() === text)

describe('IntelligenceStatusBanner', () => {
  it('"Check LLM keys" opens the AI keys tab', () => {
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(IntelligenceStatusBanner, {
            stats: { ...EMPTY_INTELLIGENCE_STATS, hasAnyProject: true, topPriority: 'job_failed' },
          }),
        ),
      ),
    )
    const link = findByText('Check LLM keys') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('/settings?tab=byok')
  })
})
