/**
 * @vitest-environment jsdom
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as hubs from '../../lib/pageHubs'
import { SETTINGS_TAB_LABELS } from '../../lib/settingsTabExplainer'
import { REWARDS_TABS } from '../rewards/rewardsTabs'
import { BrandName, hasPageIcon, modelBrand, PageIcon, panelIcon, tabIcons } from './titleIcons'
import { resolveBrand } from './BrandIcon'

const SRC = join(__dirname, '../..')
const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f))

describe('panelIcon', () => {
  it('every panel with a fixed title has an icon', () => {
    const titles = new Set<string>()
    for (const f of files) {
      const src = readFileSync(join(SRC, f), 'utf8')
      for (const m of src.matchAll(/<(?:Settings(?:List|Fold)|Section)\b[^>]*?\stitle="([^"]+)"/g)) titles.add(m[1]!)
    }
    expect(titles.size).toBeGreaterThan(100)
    expect([...titles].filter((t) => !panelIcon(t))).toEqual([])
  })

  it("a service's panel wears its logo, and an unknown title has no icon", () => {
    expect(renderToStaticMarkup(panelIcon('Team Slack bot')!)).toContain('data-brand="slack"')
    expect(panelIcon('Something new')).toBeNull()
  })
})

describe('tabIcons', () => {
  const hubViews = Object.values(hubs).filter((h): h is hubs.PageHub => !!h && typeof h === 'object' && 'views' in h)
  it.each([
    ['settings', Object.values(SETTINGS_TAB_LABELS)],
    ['rewards', REWARDS_TABS.map((t) => t.label)],
    ...hubViews.map((h) => [h.title, h.views.map((v) => v.label)] as [string, string[]]),
  ])('%s: every tab has an icon', (_, labels) => {
    expect(labels.filter((l) => !tabIcons([l]))).toEqual([])
  })

  it('draws none when one tab has none, so a strip is never half done', () => {
    expect(tabIcons(['Overview', 'No such tab'])).toBeNull()
    expect(tabIcons([])).toBeNull()
  })
})

describe('PageIcon', () => {
  it("a detail page wears its list's icon; an unknown page has none", () => {
    expect(renderToStaticMarkup(<PageIcon pathname="/reports/123" />)).toBe(renderToStaticMarkup(<PageIcon pathname="/reports" />))
    expect(hasPageIcon('/reports/123')).toBe(true)
    expect(hasPageIcon('/nowhere')).toBe(false)
    expect(renderToStaticMarkup(<PageIcon pathname="/" />)).toBe('')
  })
})

describe('modelBrand', () => {
  it.each([
    ['grok-4.7?reasoning_effort=xhigh&context=500k', 'grok'],
    ['claude-opus-5-5?effort=medium', 'claude'],
    ['anthropic/claude-sonnet-5-5', 'claude'],
    ['gpt-6.1-sol', 'openai'],
    ['gemini-4-neon', 'googlegemini'],
    ['composer-2.5', 'cursor'],
  ])('%s is made by %s, which has a logo', (model, brand) => {
    expect(modelBrand(model)).toBe(brand)
    expect(resolveBrand(brand)).toBe(brand)
  })
  it('says nothing it does not know', () => {
    expect(modelBrand('my-own-model')).toBeNull()
    expect(modelBrand(null)).toBeNull()
  })
})

describe('BrandName', () => {
  it('hides the logo from screen readers and keeps the name; without a logo it is only the name', () => {
    const known = renderToStaticMarkup(<BrandName brand="langfuse">Langfuse</BrandName>)
    expect(known).toContain('data-brand="langfuse"')
    expect(known).toContain('aria-hidden="true"')
    const box = document.createElement('div')
    box.innerHTML = known
    expect(box.textContent).toBe('Langfuse')
    expect(renderToStaticMarkup(<BrandName brand={null}>kensaurus</BrandName>)).toBe('kensaurus')
  })
})
