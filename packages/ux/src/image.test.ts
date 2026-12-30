// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { changeRegions, dHash, hammingHex, pixelDiff, restlessRegions } from './image.js'

const encodePng = (png: PNG): Buffer => PNG.sync.write(png)

function solid(width: number, height: number, paint: (x: number, y: number) => number): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const v = paint(x, y)
      png.data[i] = v
      png.data[i + 1] = v
      png.data[i + 2] = v
      png.data[i + 3] = 255
    }
  }
  return encodePng(png)
}

describe('pixelDiff', () => {
  it('is zero for identical images', () => {
    const a = solid(40, 30, (x) => x * 6)
    expect(pixelDiff(a, a).ratio).toBe(0)
  })

  it('counts changed pixels and pads mismatched sizes', () => {
    const a = solid(40, 30, () => 255)
    const b = solid(40, 40, (_x, y) => (y < 30 ? 255 : 0))
    const d = pixelDiff(a, b)
    expect(d.width).toBe(40)
    expect(d.height).toBe(40)
    // a is padded white, so only b's black bottom band differs.
    expect(d.changedPixels).toBe(40 * 10)
  })

  it('keeps threshold 0.1 on the v8 scale (1 is black vs white)', () => {
    // OKLab replaced YIQ. These are the pairs YIQ mis-scored (pixelmatch#127)
    // and the gray steps both metrics agree on, so 0.1 is not retuned.
    const flat = (rgb: [number, number, number]) => rgba(4, 4, rgb)
    const clear = pixelDiff(flat([39, 44, 92]), flat([39, 44, 14]))
    expect(clear.changedPixels).toBe(16)
    const png = PNG.sync.read(clear.diffPng)
    // Real diffs stay pure red; anti-aliasing stays yellow and is ignored below.
    expect([png.data[0], png.data[1], png.data[2]]).toEqual([255, 0, 0])
    expect(pixelDiff(flat([0, 254, 252]), flat([47, 254, 252])).changedPixels).toBe(0)
    expect(pixelDiff(flat([128, 128, 128]), flat([140, 140, 140])).changedPixels).toBe(0)
    expect(pixelDiff(flat([128, 128, 128]), flat([160, 160, 160])).changedPixels).toBe(16)
  })
})

function flatPng(width: number, height: number, rgb: [number, number, number]): PNG {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgb[0]
    png.data[i + 1] = rgb[1]
    png.data[i + 2] = rgb[2]
    png.data[i + 3] = 255
  }
  return png
}

function rgba(width: number, height: number, rgb: [number, number, number]): Buffer {
  return encodePng(flatPng(width, height, rgb))
}

describe('dHash', () => {
  it('puts near-identical screens within a few bits and different ones far apart', () => {
    const gradient = solid(180, 160, (x) => Math.round((x / 180) * 255))
    const nudged = solid(180, 160, (x, y) => (x === 5 && y === 5 ? 0 : Math.round((x / 180) * 255)))
    const reversed = solid(180, 160, (x) => 255 - Math.round((x / 180) * 255))
    expect(dHash(gradient)).toHaveLength(16)
    expect(hammingHex(dHash(gradient), dHash(nudged))).toBeLessThanOrEqual(2)
    expect(hammingHex(dHash(gradient), dHash(reversed))).toBeGreaterThan(40)
  })

  // 2026-12-05: 7 blank yen-yen frames hashed apart only by the status bar's clock.
  it("leaves a phone's system bars out when asked: two blank frames with different clocks hash the same", () => {
    // A blank screen (grey 200) with a clock (white) in the status bar, at two places.
    const frame = (clockX: number) => solid(90, 200, (x, y) => (y >= 2 && y <= 10 && x >= clockX && x < clockX + 25 ? 255 : 200))
    expect(dHash(frame(0))).not.toBe(dHash(frame(40)))
    expect(dHash(frame(0), 0.07)).toBe(dHash(frame(40), 0.07))
    // Content below the bars still tells screens apart.
    // (A dark block on the right: dHash sets a bit where the left cell is the brighter one.)
    const content = solid(90, 200, (x, y) => (y >= 80 && y <= 120 && x >= 45 ? 40 : 200))
    expect(dHash(content, 0.07)).not.toBe(dHash(frame(0), 0.07))
  })
})

describe('change regions', () => {
  it('boxes each separate change, largest first, with a little context', () => {
    // A white 400×1200 page; the after has a 40×40 mark at the top and a 120×20 bar far below.
    const before = solid(400, 1200, () => 255)
    const after = solid(400, 1200, (x, y) => ((x >= 300 && x < 340 && y >= 40 && y < 80) || (x >= 50 && x < 170 && y >= 1000 && y < 1020) ? 0 : 255))
    const d = pixelDiff(before, after)
    expect(d.regions).toHaveLength(2)
    const [big, small] = d.regions
    expect(big.y).toBeGreaterThan(900)
    expect(big.x).toBeLessThanOrEqual(50)
    expect(big.x + big.w).toBeGreaterThanOrEqual(170)
    expect(small.y).toBeLessThanOrEqual(40)
    expect(small.y + small.h).toBeGreaterThanOrEqual(80)
  })

  it('finds nothing when nothing changed', () => {
    const page = solid(100, 100, () => 200)
    expect(pixelDiff(page, page).regions).toEqual([])
  })

  it('reads only pure red as a change, so anti-alias yellow is ignored', () => {
    expect(changeRegions(flatPng(32, 32, [255, 255, 0]))).toEqual([])
    expect(changeRegions(flatPng(32, 32, [255, 0, 0]))).toHaveLength(1)
  })
})

describe('a page that shows something else on every load', () => {
  const canvas = (paint: (set: (x: number, y: number) => void) => void) => {
    const png = new PNG({ width: 400, height: 300 })
    png.data.fill(255)
    paint((x, y) => png.data.set([0, 0, 0, 255], (y * 400 + x) * 4))
    return PNG.sync.write(png)
  }
  const box = (set: (x: number, y: number) => void, x: number, y: number, step: number) => {
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j += step) set(x + i, y + j)
  }

  it('leaves the restless place out, and still sees a change beside it', () => {
    const one = canvas((s) => box(s, 40, 40, 2))
    const two = canvas((s) => box(s, 40, 40, 3))
    const restless = restlessRegions(one, two)
    expect(restless).toHaveLength(1)
    const later = canvas((s) => box(s, 40, 40, 5))
    expect(pixelDiff(one, later).changedPixels).toBeGreaterThan(200)
    expect(pixelDiff(one, later, { skip: restless }).changedPixels).toBe(0)
    const edited = canvas((s) => {
      box(s, 40, 40, 5)
      box(s, 300, 200, 1)
    })
    expect(pixelDiff(one, edited, { skip: restless }).changedPixels).toBe(1600)
  })

  it('leaves nothing out when most of the page differs, or nothing does', () => {
    const blank = canvas(() => {})
    const full = canvas((s) => {
      for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) s(x, y)
    })
    expect(restlessRegions(blank, full)).toEqual([])
    expect(restlessRegions(blank, blank)).toEqual([])
  })
})
