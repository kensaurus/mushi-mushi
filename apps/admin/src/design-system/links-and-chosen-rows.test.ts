/**
 * Two looks with one meaning each (DESIGN-SYSTEM.md, ADR 0163): coloured words lead to another page, and
 * a tinted row with a line at its left edge is the chosen one. `text-link` was secondary ink, so
 * those links looked like the words beside them.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { Btn } from '../components/ui'
import { BUTTON_KINDS } from '../lib/buttonKind'
import { LINK_ACCENT } from '../lib/chipTone'

const css = (f: string) => readFileSync(resolve(__dirname, '../styles', f), 'utf8')
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, el))

describe('coloured words lead to another page', () => {
  it('the link class has the link colour', () => {
    expect(css('components.css')).toMatch(/@utility text-link \{\s+color: var\(--color-accent-foreground\);/)
    expect(LINK_ACCENT).toMatch(/^text-link /)
  })

  it('a button in words takes it only when it leads somewhere', () => {
    const open = { kind: 'open' as const, variant: 'link' as const }
    expect(draw(createElement(Btn, { ...open, to: '/fixes', children: 'Fixes' }))).toMatch(/\btext-link\b/)
    expect(draw(createElement(Btn, { ...open, onClick: () => {}, children: 'More' }))).not.toMatch(/\btext-link\b/)
    expect(draw(createElement(Btn, { kind: 'open', variant: 'ghost', to: '/fixes', children: 'Fixes' }))).not.toMatch(/\btext-link\b/)
  })

  it('words that act here are ink, with the hue in the icon', () => {
    for (const k of ['save', 'fix', 'triage', 'run', 'send', 'bring', 'open'] as const) expect(BUTTON_KINDS[k].box.third, k).toMatch(/^text-fg /)
    expect(BUTTON_KINDS.bring.icon).toContain('act-bring')
  })
})

it('the chosen row has a line that is not only a shadow where shadows are dropped', () => {
  const rule = css('components.css').split('@utility row-chosen {')[1]!.split('\n}\n')[0]!
  expect(rule).toContain('var(--color-accent-muted)')
  expect(rule).toMatch(/forced-colors: active[\s\S]*outline: 2px solid Highlight/)
})
