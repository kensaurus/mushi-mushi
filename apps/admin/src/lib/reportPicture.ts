/**
 * FILE: apps/admin/src/lib/reportPicture.ts
 * PURPOSE: Makes a chosen or shared picture ready to go with a report: drawn again as a JPEG that fits
 *          the server's 1.5 MB. A phone's screenshot is often larger, so without this most would be
 *          refused. Drawing it again also turns a photo the way it is looked at, and leaves out what it
 *          carries beside the picture, such as the place it was taken.
 */
import { pictureProblem, pictureProblemText } from './pictureCheck'

/** Just under the server's limit for the data URL (_shared/report-picture.ts PICTURE_MAX_CHARS). */
const MAX_CHARS = 2_000_000
/** Enough for a phone's whole screen dot by dot (1290 x 2796 is 3.6 million). */
const MAX_DOTS = 6_000_000
const QUALITIES = [0.88, 0.75, 0.6]

export type PreparedPicture = { ok: true; dataUrl: string } | { ok: false; message: string }

/** The size it is drawn at: never larger than it is, and its shape kept. @internal Exported for tests only. */
export function drawnSize(width: number, height: number, maxDots = MAX_DOTS): { width: number; height: number } {
  const scale = Math.min(1, Math.sqrt(maxDots / (width * height)))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export async function preparePicture(file: File): Promise<PreparedPicture> {
  const problem = pictureProblem(file)
  if (problem) return { ok: false, message: pictureProblemText(problem) }
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return { ok: false, message: 'This picture could not be opened. It may be damaged.' }
  }
  try {
    const canvas = document.createElement('canvas')
    // mushi-mushi-allowlist: the canvas API's name for flat drawing, not a length of time.
    const pen = canvas.getContext('2d')
    if (!pen) return { ok: false, message: 'This browser could not prepare the picture.' }
    for (let dots = MAX_DOTS; dots > MAX_DOTS / 20; dots /= 2) {
      const size = drawnSize(bitmap.width, bitmap.height, dots)
      canvas.width = size.width
      canvas.height = size.height
      // A JPEG has no see-through parts: without this they turn black.
      pen.fillStyle = 'white'
      pen.fillRect(0, 0, size.width, size.height)
      pen.drawImage(bitmap, 0, 0, size.width, size.height)
      for (const quality of QUALITIES) {
        const dataUrl = canvas.toDataURL('image/jpeg', quality)
        if (dataUrl.startsWith('data:image/jpeg') && dataUrl.length <= MAX_CHARS) return { ok: true, dataUrl }
      }
    }
    return { ok: false, message: 'This picture could not be made small enough to send.' }
  } finally {
    bitmap.close()
  }
}
