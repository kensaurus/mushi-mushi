/**
 * @vitest-environment jsdom
 *
 * /pipeline at a 1440px desktop: stage descriptions, age labels and the chart
 * legend were text-3xs/text-2xs (12px), and eight stages sat in one row so
 * each cell was about 140px wide. The left nav's section headers and link
 * labels used the same 12–13px sizes. Body copy on this console is text-sm
 * (14px, ADR 0078). jsdom applies no CSS, so this pins the classes.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PipelineStage } from '../../lib/pipeline'
import { STAGE_PLAIN } from '../../lib/pipeline'
import type { StuckAges } from '../../lib/pipelineSignals'
import { FunnelLegend, PipelineFunnel } from './PipelineFunnel'
import { StuckAgeBar } from '../signal/StuckAgeBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.parse('2026-10-26T12:00:00Z')
const IDS = ['reported', 'triaged', 'pr', 'review', 'ci', 'train', 'merged', 'deployed'] as const

function stage(id: (typeof IDS)[number]): PipelineStage {
  return {
    id,
    label: id,
    count: 3,
    stuck: 1,
    oldestAt: '2026-10-24T01:00:00Z',
    groups: [],
  }
}

/** The text-* utility that sets this node's size, walking up to an ancestor. */
function textStep(el: Element): string | null {
  let node: Element | null = el
  while (node) {
    const name = typeof node.className === 'string' ? node.className : ''
    const match = name.match(/\btext-(3xs|2xs|xs|sm|base)\b/)
    if (match) return match[1]
    node = node.parentElement
  }
  return null
}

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

describe('pipeline type at a desktop width', () => {
  it('draws stage descriptions, ages and the legend at body size, four stages across', () => {
    const stages = IDS.map(stage)
    act(() =>
      root.render(
        createElement(
          'div',
          null,
          createElement(PipelineFunnel, { stages, selected: null, onSelect: () => undefined, now: NOW }),
          createElement(FunnelLegend, { stages }),
          createElement(StuckAgeBar, {
            ages: {
              needYou: [2, 1, 0, 0],
              waiting: [0, 0, 0, 0],
              unaged: { needYou: 0, waiting: 0 },
              unlisted: { needYou: 0, waiting: 0 },
            } satisfies StuckAges,
          }),
        ),
      ),
    )

    const plain = host.querySelector('[data-testid="pipeline-stage-ci-plain"]')!
    expect(plain.textContent).toBe(STAGE_PLAIN.ci)
    expect(textStep(plain)).toBe('sm')

    const age = [...host.querySelectorAll('[data-testid="pipeline-stage-ci"] span')].find((el) => el.textContent?.includes('oldest'))!
    expect(textStep(age)).toBe('sm')

    const legend = host.querySelector('[data-testid="pipeline-funnel-legend"]')!
    expect(textStep(legend)).toBe('sm')

    const buckets = host.querySelector('[data-testid="pipeline-age-need-you"]')!
    const bucketLabel = buckets.querySelector('[aria-hidden="true"]')!
    expect(bucketLabel.textContent).toContain('0–3 d')
    expect(textStep(bucketLabel)).toBe('sm')

    // Eight stages in one row at @4xl leaves ~140px per stage in the 1440px
    // content column, so the description cannot be read.
    const funnel = host.querySelector('[data-testid="pipeline-funnel"]')!
    expect(funnel.className).not.toContain('grid-cols-8')
    expect(funnel.className).toContain('@md:grid-cols-4')
  })

  it('keeps a group age and an item age at body size', () => {
    const groups = readFileSync(resolve(__dirname, 'PipelineGroups.tsx'), 'utf8')
    const groupAge = groups.slice(groups.indexOf('pipeline-group-${group.id}-age') - 280, groups.indexOf('pipeline-group-${group.id}-age'))
    expect(groupAge).toContain('text-sm')
    expect(groupAge).not.toMatch(/\btext-(2xs|3xs)\b/)
    const itemAge = groups.slice(groups.indexOf('in stage') - 280, groups.indexOf('in stage'))
    expect(itemAge).toContain('text-sm')
    expect(itemAge).not.toMatch(/\btext-(2xs|3xs)\b/)
  })

  it('sets left-nav labels and directory headers at body size', () => {
    const css = readFileSync(resolve(__dirname, '../../styles/components.css'), 'utf8')
    const navLink = css.match(/\.nav-link \{[^}]*\}/)?.[0] ?? ''
    expect(navLink).toMatch(/font-size:\s*0\.875rem/)
    const navSectionAt = css.indexOf('.nav-section {')
    const navSection = css.slice(navSectionAt, navSectionAt + 600)
    expect(navSection).toMatch(/font-size:\s*var\(--text-sm\)/)

    const layout = readFileSync(resolve(__dirname, '../Layout.tsx'), 'utf8')
    expect(layout).toContain('data-testid={cg.title ? `nav-child-group-${cg.id}` : undefined}')
    expect(layout).toMatch(/nav-child-group-\$\{cg\.id\}[\s\S]{0,240}text-sm font-semibold uppercase/)
    expect(layout).toMatch(/data-testid="nav-more-pages"[\s\S]{0,280}text-sm font-semibold text-fg-secondary/)
  })
})
