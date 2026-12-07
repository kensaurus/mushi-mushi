/**
 * FILE: packages/server/src/__tests__/other-screen-png.ts
 * PURPOSE: A second small phone-shaped picture, unlike home-screen-png.ts, for the picture-hash
 *          tests: a vertical gradient with bands, 90×200 8-bit RGB, built here rather than stored.
 */
import { deflateSync } from 'node:zlib'

function build(): Uint8Array {
  const w = 90
  const h = 200
  const raw = Buffer.alloc(h * (1 + w * 3))
  for (let y = 0; y < h; y++) {
    const o = y * (1 + w * 3)
    for (let x = 0; x < w; x++) {
      const v = (y * 255) / h
      const band = Math.floor(x / 15) % 2 === 0 ? 0 : 60
      raw[o + 1 + x * 3] = Math.min(255, v + band)
      raw[o + 2 + x * 3] = 255 - v
      raw[o + 3 + x * 3] = band * 2
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const b = Buffer.alloc(12 + data.length)
    b.writeUInt32BE(data.length, 0)
    b.write(type, 4, 'ascii')
    data.copy(b, 8)
    return b
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  return Uint8Array.from(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

export const OTHER_SCREEN_PNG = build()
