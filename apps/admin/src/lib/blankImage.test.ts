import { describe, expect, it } from 'vitest'
import { imageLooksBlank, pixelsLookBlank } from './blankImage'

function fill(pixels: number, rgb: [number, number, number]): number[] {
  return Array.from({ length: pixels }, () => [...rgb, 255]).flat()
}

describe('pixelsLookBlank (Home picture, live walk 2026-12-01 N8)', () => {
  it('a flat grey screenshot is blank', () => {
    expect(pixelsLookBlank(fill(256, [128, 128, 128]))).toBe(true)
  })

  it('slight noise is still blank', () => {
    const px = fill(256, [200, 200, 200])
    px[40] = 205
    expect(pixelsLookBlank(px)).toBe(true)
  })

  it('a page with text or a header is not blank', () => {
    const px = fill(256, [255, 255, 255])
    px.splice(400, 4, 20, 20, 20, 255)
    expect(pixelsLookBlank(px)).toBe(false)
  })

  it('no pixels is not blank', () => {
    expect(pixelsLookBlank([])).toBe(false)
  })
})

describe('imageLooksBlank', () => {
  it('never hides a picture when the check cannot run', () => {
    const img = { naturalWidth: 0, naturalHeight: 0 } as HTMLImageElement
    expect(imageLooksBlank(img)).toBe(false)
  })
})
