/**
 * FILE: packages/server/supabase/functions/_shared/report-picture.ts
 * PURPOSE: The picture that goes with a report filed in the console
 *          (api/routes/report-file.ts): reads the data URL, and says in plain
 *          words why a picture is not taken. What it is comes from its bytes,
 *          never from what the sender calls it. Only the parts that draw the
 *          picture are kept: a photo also carries the place it was taken.
 *
 * Pure: no Deno globals, no database.
 */

import { imageSize } from './connectors/store-media.ts'

/** What an SDK report may carry too (schemas.ts screenshotDataUrl): 1.5 MB as base64, with room for the prefix. */
export const PICTURE_MAX_CHARS = 2_100_000

export type ReadPicture =
  | { ok: true; bytes: Uint8Array; contentType: 'image/png' | 'image/jpeg'; ext: 'png' | 'jpg' }
  | { ok: false; code: 'PICTURE_TOO_LARGE' | 'PICTURE_TYPE'; message: string }

const WRONG_TYPE = { ok: false, code: 'PICTURE_TYPE', message: 'This is not a PNG or JPEG picture. Nothing was filed.' } as const

/** The parts of a PNG that draw it. Any other holds words, a place, a device or something unknown. */
const PNG_PARTS: ReadonlySet<string> = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT'])

/** The picture without what it carries beside it, up to its end. Null: it is cut off or damaged. */
function pictureOnly(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Uint8Array(bytes.length)
  let size = 0
  let at = 0
  const upTo = (end: number, keep = true) => {
    if (keep) {
      out.set(bytes.subarray(at, end), size)
      size += end - at
    }
    at = end
  }
  if (bytes[0] === 0x89) {
    upTo(8)
    while (at + 12 <= bytes.length) {
      const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
      const end = at + 12 + view.getUint32(at)
      if (end > bytes.length) return null
      upTo(end, PNG_PARTS.has(type))
      if (type === 'IEND') return out.slice(0, size)
    }
    return null
  }
  upTo(2)
  while (at + 2 <= bytes.length && bytes[at] === 0xff) {
    const mark = bytes[at + 1]
    if (mark === 0xd9) {
      upTo(at + 2)
      return out.slice(0, size)
    }
    if (mark === 0xff) {
      upTo(at + 1, false)
      continue
    }
    let end = at + 4 <= bytes.length ? at + 2 + view.getUint16(at + 2) : Infinity
    // The dots follow this one, up to the next mark. 0xff 0x00 and the restart marks belong to them.
    if (mark === 0xda) while (end + 1 < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && (bytes[end + 1] & 0xf8) !== 0xd0)) end++
    if (end > bytes.length) return null
    // APP1 to APP15 and comments go. A longer APP0 holds a small second picture. The short "Adobe" APP14
    // says how the colours are stored: without it some pictures show wrong ones.
    const adobe = mark === 0xee && end - at === 16 && String.fromCharCode(...bytes.subarray(at + 4, at + 9)) === 'Adobe'
    upTo(end, mark === 0xe0 ? end - at === 18 : adobe || (!(mark > 0xe0 && mark <= 0xef) && mark !== 0xfe))
  }
  return null
}

export function readPicture(dataUrl: string): ReadPicture {
  if (dataUrl.length > PICTURE_MAX_CHARS) return { ok: false, code: 'PICTURE_TOO_LARGE', message: 'The picture is too large: at most 1.5 MB. Nothing was filed.' }
  const base64 = /^data:image\/[a-z.+-]+;base64,(.+)$/i.exec(dataUrl)?.[1]
  if (!base64) return WRONG_TYPE
  let bytes: Uint8Array
  try {
    bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))
  } catch {
    return WRONG_TYPE
  }
  const size = imageSize(bytes)
  if (!size || size.width === 0 || size.height === 0) return WRONG_TYPE
  const only = pictureOnly(bytes)
  if (!only) return { ok: false, code: 'PICTURE_TYPE', message: 'The picture is damaged or not whole. Nothing was filed.' }
  return only[0] === 0x89 ? { ok: true, bytes: only, contentType: 'image/png', ext: 'png' } : { ok: true, bytes: only, contentType: 'image/jpeg', ext: 'jpg' }
}
