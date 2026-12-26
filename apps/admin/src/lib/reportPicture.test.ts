/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAX_PICTURE_BYTES, pictureProblem } from './pictureCheck'
import { drawnSize, preparePicture } from './reportPicture'

const png = new File(['abc'], 'a.png', { type: 'image/png' })
const toDataURL = vi.fn()
beforeEach(() => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1290, height: 2796, close: () => {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: () => {}, drawImage: () => {} } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, _type, quality) {
    return toDataURL(this.width, quality) as string
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  toDataURL.mockReset()
})

it('takes PNG, JPEG and WebP up to 25 MB', () => {
  expect(pictureProblem({ type: 'image/webp', size: 1 })).toBeNull()
  expect(pictureProblem({ type: 'image/heic', size: 1 })).toBe('type')
  expect(pictureProblem({ type: 'image/svg+xml', size: 1 })).toBe('type')
  expect(pictureProblem({ type: 'image/png', size: 0 })).toBe('empty')
  expect(pictureProblem({ type: 'image/png', size: MAX_PICTURE_BYTES + 1 })).toBe('size')
})

it("keeps a phone's whole screen dot by dot, and the shape of a larger one", () => {
  expect(drawnSize(1290, 2796)).toEqual({ width: 1290, height: 2796 })
  const long = drawnSize(1290, 12_000)
  expect(long.width * long.height).toBeLessThanOrEqual(6_010_000)
  expect(long.height / long.width).toBeCloseTo(12_000 / 1290, 1)
})

it('lowers the quality first, then the size, until it fits', async () => {
  const fits = 'data:image/jpeg;base64,AAAA'
  const large = `data:image/jpeg;base64,${'A'.repeat(2_000_000)}`
  toDataURL.mockReturnValueOnce(large).mockReturnValue(fits)
  expect(await preparePicture(png)).toEqual({ ok: true, dataUrl: fits })
  expect(toDataURL.mock.calls).toEqual([[1290, 0.88], [1290, 0.75]])
  toDataURL.mockReset()
  toDataURL.mockImplementation((width: number) => (width < 1100 ? fits : large))
  expect(await preparePicture(png)).toEqual({ ok: true, dataUrl: fits })
  expect(toDataURL.mock.lastCall![0]).toBeLessThan(1100)
})

// A phone stores a photo as the sensor saw it, with a mark that says how to turn it. The browser reads the
// mark when it opens the file, unless it is told not to; the server leaves the mark out.
it('always sends the picture drawn again, turned the way it is looked at', async () => {
  const photo = new File(['lying on its side'], 'a.jpg', { type: 'image/jpeg' })
  const upright = { width: 1512, height: 2016, close: () => {} }
  const opened = vi.fn(async (_file: File, _options?: ImageBitmapOptions) => upright)
  const drawImage = vi.fn()
  vi.stubGlobal('createImageBitmap', opened)
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ fillRect: () => {}, drawImage } as never)
  toDataURL.mockReturnValue('data:image/jpeg;base64,AAAA')
  expect(await preparePicture(photo)).toEqual({ ok: true, dataUrl: 'data:image/jpeg;base64,AAAA' })
  expect(opened.mock.calls).toEqual([[photo]])
  expect(drawImage).toHaveBeenCalledWith(upright, 0, 0, 1512, 2016)
})

it('says so when it never fits', async () => {
  toDataURL.mockReturnValue(`data:image/jpeg;base64,${'A'.repeat(2_000_000)}`)
  expect(await preparePicture(png)).toMatchObject({ ok: false })
})
