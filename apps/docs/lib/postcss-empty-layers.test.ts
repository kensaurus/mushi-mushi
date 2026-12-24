import postcss from 'postcss'
import { describe, expect, it } from 'vitest'
import config from '../postcss.config.mjs'
import emptyLayers from '../postcss-empty-layers.cjs'

const built = (css: string) => postcss([emptyLayers]).process(css, { from: undefined }).css.replace(/\s+/g, ' ').trim()

describe('postcss-empty-layers', () => {
  it('takes out the line of a layer that holds nothing (Chromium 99 to 104 hang on it)', () => {
    expect(built('@layer base{a{color:red}} @layer components; @layer utilities{b{color:red}}')).toBe(
      '@layer base{a{color:red}} @layer utilities{b{color:red}}',
    )
  })

  it('keeps a name when the layer, or one inside it, gets its first rule further down', () => {
    const css = '@layer components, base; @layer base{a{color:red}} @layer components{b{color:red}}'
    expect(built(css)).toBe(css)
    expect(built('@layer ui, empty; @layer base{a{color:red}} @layer ui.cards{b{color:red}}')).toBe(
      '@layer ui; @layer base{a{color:red}} @layer ui.cards{b{color:red}}',
    )
  })

  it('runs after Tailwind, which writes the line', () => {
    expect(Object.keys(config.plugins)).toEqual(['@tailwindcss/postcss', './postcss-empty-layers.cjs'])
  })
})
