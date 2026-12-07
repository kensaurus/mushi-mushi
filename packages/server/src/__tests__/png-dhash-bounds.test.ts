/**
 * FILE: packages/server/src/__tests__/png-dhash-bounds.test.ts
 * PURPOSE: The edge function hashes stored screenshots, so a hostile PNG must not make it inflate
 *          without a bound (Mushi's review of #1415: a small upload could take the worker's memory).
 *          A picture that claims a huge size is refused before any inflate; one whose data inflates
 *          past what its size allows is cut off there and refused.
 */
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOME_SCREEN_PNG } from './home-screen-png.ts'
import { dHashPng } from '../../supabase/functions/_shared/png-dhash.ts'

/** A PNG from its chunks; the decoder reads lengths and types, not CRCs. */
function png(width: number, height: number, idat: Uint8Array): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    new DataView(out.buffer).setUint32(0, data.length)
    out.set([...type].map((c) => c.charCodeAt(0)), 4)
    out.set(data, 8)
    return out
  }
  const ihdr = new Uint8Array(13)
  const v = new DataView(ihdr.buffer)
  v.setUint32(0, width)
  v.setUint32(4, height)
  ihdr.set([8, 2, 0, 0, 0], 8) // 8-bit RGB, no interlace
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array())]
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { all.set(p, at); at += p.length }
  return all
}

const Real = globalThis.DecompressionStream
let made = 0
function countInflates() {
  made = 0
  vi.stubGlobal('DecompressionStream', class extends Real { constructor(f: CompressionFormat) { super(f); made++ } })
}
afterEach(() => vi.unstubAllGlobals())

describe('dHashPng bounds', () => {
  it('a tiny file that claims a huge picture is refused before any inflate', async () => {
    countInflates()
    expect(await dHashPng(png(100_000, 100_000, deflateSync(Buffer.alloc(64))))).toBeNull()
    expect(made).toBe(0)
  })

  it('data that inflates past what the picture size allows is cut off and refused', async () => {
    // 10×10 RGB needs 310 bytes; this inflates to 64 MB of zeros from about 64 KB.
    const bomb = deflateSync(Buffer.alloc(64 * 1024 * 1024))
    expect(bomb.length).toBeLessThan(200_000)
    expect(await dHashPng(png(10, 10, bomb))).toBeNull()
  })

  it('a truncated chunk is refused', async () => {
    const whole = png(10, 10, deflateSync(Buffer.alloc(310)))
    expect(await dHashPng(whole.subarray(0, whole.length - 20))).toBeNull()
  })

  it('a real screenshot still hashes', async () => {
    expect(await dHashPng(HOME_SCREEN_PNG)).toMatch(/^[0-9a-f]{16}$/)
  })
})
