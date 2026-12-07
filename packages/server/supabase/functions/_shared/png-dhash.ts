/**
 * FILE: packages/server/supabase/functions/_shared/png-dhash.ts
 * PURPOSE: The 64-bit picture hash of a stored screenshot (the CLI's dHash),
 *          so a check scored before the hash was saved can still be compared.
 *          8-bit RGB and RGBA PNGs only. The phone bar crop matches
 *          packages/ux/src/scorecard.ts PHONE_BAR_SHARE.
 *
 * No npm imports: inflate is DecompressionStream, which Deno and Node 22 have.
 */

/** Share of a phone picture left out at the top and the bottom (status and navigation bars). */
export const PHONE_BAR_SHARE = 0.07

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function readU32(b: Uint8Array, o: number): number {
  return ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const raw = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(raw).set(bytes)
    const stream = new DecompressionStream('deflate')
    const out = await new Response(new Blob([raw]).stream().pipeThrough(stream)).arrayBuffer()
    return new Uint8Array(out)
  } catch {
    return null
  }
}

/** Pure aside from inflate: 8-bit RGB or RGBA, no interlace, as RGBA bytes. */
async function decodeRgba(png: Uint8Array): Promise<{ width: number; height: number; data: Uint8Array } | null> {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10]
  if (png.length < 8 || sig.some((b, i) => png[i] !== b)) return null
  let width = 0
  let height = 0
  let color = -1
  const idat: Uint8Array[] = []
  let o = 8
  while (o + 8 <= png.length) {
    const len = readU32(png, o)
    const type = String.fromCharCode(png[o + 4]!, png[o + 5]!, png[o + 6]!, png[o + 7]!)
    const data = png.subarray(o + 8, o + 8 + len)
    if (type === 'IHDR') {
      width = readU32(data, 0)
      height = readU32(data, 4)
      if (data[8] !== 8 || data[12] !== 0) return null
      color = data[9]!
      if (color !== 2 && color !== 6) return null
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    o += 12 + len
  }
  if (!width || !height || color < 0) return null
  const zipped = new Uint8Array(idat.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of idat) {
    zipped.set(c, at)
    at += c.length
  }
  const raw = await inflate(zipped)
  const bpp = color === 6 ? 4 : 3
  if (!raw || raw.length < height * (1 + width * bpp)) return null
  const stride = width * bpp
  const out = new Uint8Array(height * stride)
  let i = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[i++]!
    const row = y * stride
    for (let x = 0; x < stride; x++) {
      const v = raw[i++]!
      const a = x >= bpp ? out[row + x - bpp]! : 0
      const b = y > 0 ? out[row - stride + x]! : 0
      const c = y > 0 && x >= bpp ? out[row - stride + x - bpp]! : 0
      const add = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? paeth(a, b, c) : 0
      out[row + x] = (v + add) & 255
    }
  }
  if (bpp === 4) return { width, height, data: out }
  const rgba = new Uint8Array(width * height * 4)
  for (let p = 0, q = 0; p < out.length; p += 3, q += 4) {
    rgba[q] = out[p]!
    rgba[q + 1] = out[p + 1]!
    rgba[q + 2] = out[p + 2]!
    rgba[q + 3] = 255
  }
  return { width, height, data: rgba }
}

/** The CLI's dHash, from RGBA bytes. */
function dHashRgba(width: number, height: number, data: Uint8Array, barShare = 0): string {
  const cols = 9
  const rows = 8
  const top = Math.floor(height * Math.min(Math.max(barShare, 0), 0.25))
  const span = Math.max(1, height - 2 * top)
  const grey: number[] = []
  for (let r = 0; r < rows; r++) {
    const y0 = top + Math.floor((r * span) / rows)
    const y1 = Math.max(y0 + 1, top + Math.floor(((r + 1) * span) / rows))
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * width) / cols)
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * width) / cols))
      let sum = 0
      let n = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4
          sum += 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!
          n++
        }
      }
      grey.push(sum / n)
    }
  }
  let hex = ''
  for (let r = 0; r < rows; r++) {
    let byte = 0
    for (let c = 0; c < cols - 1; c++) byte = (byte << 1) | (grey[r * cols + c]! > grey[r * cols + c + 1]! ? 1 : 0)
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/** The picture hash of a PNG, or null when it is not an 8-bit RGB or RGBA PNG. */
export async function dHashPng(png: Uint8Array, barShare = 0): Promise<string | null> {
  const image = await decodeRgba(png)
  return image ? dHashRgba(image.width, image.height, image.data, barShare) : null
}
