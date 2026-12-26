import { describe, expect, it } from 'vitest'
import { headLines } from './pageHeadSlot'

const head = (over: Partial<Parameters<typeof headLines>[0]>) => headLines({ row: 1160, name: 180, views: 300, icons: 0, tools: 120, frame: 380, ...over })

describe('headLines', () => {
  it('keeps a short head beside the name', () => {
    expect(head({})).toEqual({ mode: 'one', tight: false })
  })

  it('gives up the icons of the views when that keeps one line', () => {
    // Screens at 1440 px: a longer page name moved the tabs to a second line while the page loaded.
    expect(head({ views: 500, icons: 60 })).toEqual({ mode: 'one', tight: true })
  })

  it('puts views and tools on the next line together while they fit there', () => {
    expect(head({ views: 580, icons: 88, tools: 440 })).toEqual({ mode: 'two', tight: false })
  })

  it('moves the tools up beside the name when nine views need the whole line', () => {
    expect(head({ views: 1150, icons: 198, tools: 285 })).toEqual({ mode: 'up', tight: false })
  })

  it('gives up the icons only when the views do not fit even then', () => {
    expect(head({ row: 1000, views: 1150, icons: 198, tools: 285 })).toEqual({ mode: 'up', tight: true })
    expect(head({ row: 760, views: 1150, icons: 198, tools: 285 })).toEqual({ mode: 'stack', tight: true })
  })

  it('gives the tools and the views a line each when neither fits beside the other', () => {
    // Bugs at 1024 px: the views were squeezed to one name; at 820 px the severity counts were cut off.
    expect(head({ row: 752, views: 357, tools: 660 })).toEqual({ mode: 'stack', tight: false })
    expect(head({ row: 548, views: 357, tools: 459 })).toEqual({ mode: 'stack', tight: false })
  })

  it('claims nothing before anything is measured, or for a page without a head', () => {
    expect(head({ row: 0 })).toEqual({ mode: 'one', tight: false })
    expect(head({ row: 600, views: 0, tools: 0 })).toEqual({ mode: 'one', tight: false })
  })
})
