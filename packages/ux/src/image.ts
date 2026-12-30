// SPDX-License-Identifier: MIT
/**
 * PNG helpers: decode, pad two captures to one size, pixel diff, and a
 * difference hash (dHash) for "is this the same screen" checks. No native
 * image library, so the package installs anywhere Node does.
 *
 * Diffs go through pixelmatch 8 (OKLab HyAB). Threshold 0.1 is still a tenth
 * of black versus white, the same scale as v7, so it is not retuned.
 */

import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'

function decodePng(buf: Buffer): PNG {
  return PNG.sync.read(buf)
}

function encodePng(png: PNG): Buffer {
  return PNG.sync.write(png)
}

/** Copy `src` onto a white canvas of `width`×`height`. */
function padTo(src: PNG, width: number, height: number): PNG {
  if (src.width === width && src.height === height) return src
  const out = new PNG({ width, height })
  out.data.fill(255)
  PNG.bitblt(src, out, 0, 0, Math.min(src.width, width), Math.min(src.height, height), 0, 0)
  return out
}

export interface PixelDiff {
  /** Share of pixels that differ, 0..1, over the larger of the two sizes. */
  ratio: number
  changedPixels: number
  /**
   * Changed pixels over the "before" image's content pixels (those unlike
   * its background). A shifted paragraph on a mostly blank page is a small
   * share of the canvas but a large share of what is on it.
   */
  contentRatio: number
  width: number
  height: number
  /** Red-on-grey overlay of the changed pixels. */
  diffPng: Buffer
  /** Where the change is, largest first, so a viewer can zoom to it. */
  regions: ChangeRegion[]
}

export interface ChangeRegion {
  x: number
  y: number
  w: number
  h: number
}

/** pixelmatch paints a real difference pure red (anti-aliasing is yellow, ignored). */
function isDiffPixel(d: Uint8Array | Buffer, i: number): boolean {
  return d[i] === 255 && d[i + 1] === 0 && d[i + 2] === 0
}

/**
 * Pure: boxes around the changed pixels of a pixelmatch output. Changed pixels
 * are counted on a grid of `cell`-px squares; touching cells form one region;
 * each region is padded so a crop shows context. At most `max`, largest first.
 * A small change (a checkbox, a moved link) on a tall page is a few percent
 * of the pixels, which a full-size side by side hides.
 */
export function changeRegions(diff: { width: number; height: number; data: Uint8Array | Buffer }, cell = 16, max = 4, pad = 24): ChangeRegion[] {
  const cols = Math.ceil(diff.width / cell)
  const rows = Math.ceil(diff.height / cell)
  const hit = new Uint8Array(cols * rows)
  for (let y = 0; y < diff.height; y++) {
    for (let x = 0; x < diff.width; x++) {
      if (isDiffPixel(diff.data, (y * diff.width + x) * 4)) hit[Math.floor(y / cell) * cols + Math.floor(x / cell)] = 1
    }
  }
  const seen = new Uint8Array(cols * rows)
  const boxes: Array<ChangeRegion & { cells: number }> = []
  for (let start = 0; start < hit.length; start++) {
    if (!hit[start] || seen[start]) continue
    let minC = cols, minR = rows, maxC = 0, maxR = 0, cells = 0
    const stack = [start]
    seen[start] = 1
    while (stack.length) {
      const i = stack.pop() as number
      const c = i % cols
      const r = Math.floor(i / cols)
      cells++
      minC = Math.min(minC, c); maxC = Math.max(maxC, c); minR = Math.min(minR, r); maxR = Math.max(maxR, r)
      // 8-neighbours, and one empty cell of gap still joins (a line of text with spaces).
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const rr = r + dr
          const cc = c + dc
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue
          const j = rr * cols + cc
          if (hit[j] && !seen[j]) {
            seen[j] = 1
            stack.push(j)
          }
        }
      }
    }
    const x = Math.max(0, minC * cell - pad)
    const y = Math.max(0, minR * cell - pad)
    boxes.push({ x, y, w: Math.min(diff.width, (maxC + 1) * cell + pad) - x, h: Math.min(diff.height, (maxR + 1) * cell + pad) - y, cells })
  }
  return boxes
    .sort((a, b) => b.w * b.h - a.w * a.h)
    .slice(0, max)
    .map(({ x, y, w, h }) => ({ x, y, w, h }))
}

/** Paint one box the same in both images, so what is inside it never counts as a change. */
function blank(png: PNG, box: ChangeRegion): void {
  for (let y = Math.max(0, box.y); y < Math.min(png.height, box.y + box.h); y++) {
    const from = (y * png.width + Math.max(0, box.x)) * 4
    const to = (y * png.width + Math.min(png.width, box.x + box.w)) * 4
    if (to > from) png.data.fill(200, from, to)
  }
}

/** Past this share of the page, "different every time" says nothing about where an edit shows. */
const RESTLESS_MAX_SHARE = 0.6

/**
 * The places where two loads of the same, unedited page differ: a dealt card,
 * a clock, a rotating tip. A change there says nothing about an edit. Empty
 * when most of the page differs.
 */
export function restlessRegions(one: Buffer, two: Buffer): ChangeRegion[] {
  const d = pixelDiff(one, two, { maxRegions: 60 })
  const share = d.regions.reduce((sum, r) => sum + r.w * r.h, 0) / (d.width * d.height)
  return share > RESTLESS_MAX_SHARE ? [] : d.regions
}

/**
 * `threshold` is the per-pixel OKLab distance, 0..1 (1 = black vs white).
 * Default 0.1. `skip`: boxes left out (restlessRegions).
 */
export function pixelDiff(before: Buffer, after: Buffer, opts: { threshold?: number; skip?: readonly ChangeRegion[]; maxRegions?: number } = {}): PixelDiff {
  const threshold = opts.threshold ?? 0.1
  const a = decodePng(before)
  const b = decodePng(after)
  const width = Math.max(a.width, b.width)
  const height = Math.max(a.height, b.height)
  const pa = padTo(a, width, height)
  const pb = padTo(b, width, height)
  const ink = contentPixels(a)
  for (const box of opts.skip ?? []) {
    blank(pa, box)
    blank(pb, box)
  }
  const out = new PNG({ width, height })
  const changedPixels = pixelmatch(pa.data, pb.data, out.data, width, height, { threshold })
  return {
    ratio: changedPixels / (width * height),
    changedPixels,
    contentRatio: changedPixels / Math.max(ink, 1),
    width,
    height,
    diffPng: encodePng(out),
    regions: changedPixels ? changeRegions(out, 16, opts.maxRegions) : [],
  }
}

/**
 * Keep the top `maxHeight` px of a capture. Full-page shots of long pages
 * would be downscaled by a vision model until text is unreadable; the top
 * of the page is what the judge can actually see.
 */
export function cropTop(buf: Buffer, maxHeight: number): Buffer {
  const src = decodePng(buf)
  if (src.height <= maxHeight) return buf
  const out = new PNG({ width: src.width, height: maxHeight })
  PNG.bitblt(src, out, 0, 0, src.width, maxHeight, 0, 0)
  return encodePng(out)
}

/** Share of pixels that differ visibly from the background colour: near 0 is a blank screen. */
export function contentShare(buf: Buffer): number {
  const png = decodePng(buf)
  const total = png.width * png.height
  return total > 0 ? contentPixels(png) / total : 0
}

/** Pixels that differ visibly from the image's top-left (background) colour. */
function contentPixels(png: PNG): number {
  const [r0, g0, b0] = [png.data[0], png.data[1], png.data[2]]
  let n = 0
  for (let i = 0; i < png.data.length; i += 4) {
    if (Math.abs(png.data[i] - r0) + Math.abs(png.data[i + 1] - g0) + Math.abs(png.data[i + 2] - b0) > 24) n++
  }
  return n
}

/**
 * 64-bit difference hash: shrink to 9×8 greyscale by box averaging, then one
 * bit per "left pixel brighter than right". Near-identical screens land
 * within a few bits of each other. Returned as 16 hex chars.
 *
 * `barShare` leaves that share of the height out at the top and at the bottom
 * (a phone's status bar and navigation bar): two pictures of one screen whose
 * clock moved hash the same (2026-12-05: 7 blank yen-yen frames hashed apart
 * only by the clock). 0 (the default) hashes the whole picture.
 */
export function dHash(buf: Buffer, barShare = 0): string {
  const png = decodePng(buf)
  const cols = 9
  const rows = 8
  const top = Math.floor(png.height * Math.min(Math.max(barShare, 0), 0.25))
  const height = Math.max(1, png.height - 2 * top)
  const grey: number[] = []
  for (let r = 0; r < rows; r++) {
    const y0 = top + Math.floor((r * height) / rows)
    const y1 = Math.max(y0 + 1, top + Math.floor(((r + 1) * height) / rows))
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * png.width) / cols)
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * png.width) / cols))
      let sum = 0
      let n = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * png.width + x) * 4
          sum += 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2]
          n++
        }
      }
      grey.push(sum / n)
    }
  }
  let hex = ''
  for (let r = 0; r < rows; r++) {
    let byte = 0
    for (let c = 0; c < cols - 1; c++) {
      byte = (byte << 1) | (grey[r * cols + c] > grey[r * cols + c + 1] ? 1 : 0)
    }
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

export function hammingHex(a: string, b: string): number {
  let d = 0
  for (let i = 0; i < Math.min(a.length, b.length); i += 2) {
    let x = parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16)
    while (x) {
      d += x & 1
      x >>= 1
    }
  }
  return d
}
