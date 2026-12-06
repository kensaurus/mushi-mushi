/**
 * @vitest-environment jsdom
 *
 * The /skills help is What and How only (lead 2026-12-06: it explained Catalog / Pipelines /
 * Sources twice and the modes block was wordy). The How is at most five lines: the steps and the
 * modes, one line each. The page's What is one short paragraph and there is no "When to use it".
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { SkillsPipelineGuide } from './SkillsPipelineGuide'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('/skills help', () => {
  it('says How in at most five lines, with no disclosure and no repeated tab list', () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(MemoryRouter, null, createElement(SkillsPipelineGuide))))
    expect(host.querySelectorAll('li').length).toBeLessThanOrEqual(5)
    expect(host.querySelector('details, summary')).toBeNull()
    expect(host.textContent).not.toMatch(/Sources\s*—|Pipelines\s*—|Example:/)
    act(() => root.unmount())
  })

  it('keeps the page help to What (one short paragraph) and How, with no "When to use it"', () => {
    const page = readFileSync(join(__dirname, '../../pages/SkillPipelinesPage.tsx'), 'utf8')
    expect(page).not.toMatch(/helpUseCases=/)
    const what = /helpWhatIsIt="([^"]*)"/.exec(page)?.[1] ?? ''
    expect(what.length).toBeGreaterThan(0)
    expect(what.length).toBeLessThanOrEqual(200)
  })
})
