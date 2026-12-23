import { describe, expect, it } from 'vitest'
import { PDCA_DEFAULT_MODEL, pdcaModelOptions } from './types'
import type { CatalogModel } from '../../lib/claudeModels'

const cat = (id: string, current = true): CatalogModel => ({ id, line: id.split('-')[1], current, price: null, follows: [] })

describe('PDCA model options', () => {
  it("offers the default first, then the newest release of each line the server lists", () => {
    // claude-opus-5-7 is invented: no file of the console names it.
    const catalog = [cat('claude-opus-5-7'), cat('claude-opus-5-5', false), cat('claude-sonnet-5-5'), cat('claude-haiku-5-5')]
    const got = pdcaModelOptions({ source: 'none', models: [], catalog })
    expect(got.map((o) => o.value)).toEqual([PDCA_DEFAULT_MODEL, 'claude-opus-5-7', 'claude-haiku-5-5'])
    expect(got[0].label).toBe('Claude Sonnet 5.5 (default)')
    expect(got[1].label).toBe('Claude Opus 5.7 — agentic coding and knowledge work')
  })

  it('is never empty, and Claude only, before the server answers', () => {
    const got = pdcaModelOptions(null)
    expect(got[0].value).toBe('claude-sonnet-5-5')
    expect(got.every((o) => o.value.startsWith('claude-'))).toBe(true)
  })
})
