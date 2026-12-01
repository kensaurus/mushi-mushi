/**
 * FILE: apps/admin/src/lib/blankImage.ts
 * PURPOSE: Tell a blank screenshot (one flat colour, e.g. a grey page caught
 *          before it painted) from a real one, so Home hides it instead of
 *          showing a grey box a third of a phone screen tall (live walk
 *          2026-12-01, N8).
 */

/** Sample grid per side: 16 × 16 = 256 pixels is plenty to see a page. */
const GRID = 16
/** Largest spread (0–255, per channel) a "flat" picture may have. */
const FLAT_SPREAD = 10

/**
 * True when every sampled pixel is within FLAT_SPREAD of the first one, per
 * colour channel. `rgba` is canvas ImageData (4 bytes a pixel).
 * @internal Exported for unit tests only.
 */
export function pixelsLookBlank(rgba: ArrayLike<number>): boolean {
  if (rgba.length < 4) return false
  const [r0, g0, b0] = [rgba[0], rgba[1], rgba[2]]
  for (let i = 4; i + 2 < rgba.length; i += 4) {
    if (Math.abs(rgba[i] - r0) > FLAT_SPREAD || Math.abs(rgba[i + 1] - g0) > FLAT_SPREAD || Math.abs(rgba[i + 2] - b0) > FLAT_SPREAD) return false
  }
  return true
}

/**
 * Draw the loaded image small and check its pixels. Any failure (no canvas,
 * a cross-origin image the browser will not read) says "not blank", so a
 * real picture is never hidden by a check that could not run.
 */
export function imageLooksBlank(img: HTMLImageElement): boolean {
  try {
    if (!img.naturalWidth || !img.naturalHeight) return false
    const canvas = document.createElement('canvas')
    canvas.width = GRID
    canvas.height = GRID
    const ctx = canvas.getContext('2d')
    if (!ctx) return false
    ctx.drawImage(img, 0, 0, GRID, GRID)
    return pixelsLookBlank(ctx.getImageData(0, 0, GRID, GRID).data)
  } catch {
    return false
  }
}
