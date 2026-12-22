import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ mutate: vi.fn() }))
vi.mock('./supabase', () => ({ apiFetchMutate: api.mutate }))

import { formatOf, uploadAppVideo } from './appVideoUpload'

const P = '1000000a-0000-4000-8000-000000000001'
const facts = async () => ({ width: 1080, height: 1920, durationMs: 24000 })
const mp4 = (name = 'My_app  intro.mp4', size?: number) => {
  const f = new File(['hello'], name, { type: 'video/mp4' })
  if (size) Object.defineProperty(f, 'size', { value: size })
  return f
}
const put = vi.fn()

beforeEach(() => {
  api.mutate.mockReset()
  put.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', put)
})
afterEach(() => vi.unstubAllGlobals())

describe('uploadAppVideo', () => {
  it('reserves, sends the file and finalizes it', async () => {
    api.mutate
      .mockResolvedValueOnce({ ok: true, data: { video: { id: 'v1' }, upload: { url: 'https://files.test/up', method: 'PUT', headers: { 'Content-Type': 'video/mp4' } } } })
      .mockResolvedValueOnce({ ok: true, data: { video: { id: 'v1', status: 'ready' } } })
    expect(await uploadAppVideo(P, 'Cheezu', mp4(), facts)).toEqual({ video: { id: 'v1', status: 'ready' }, already: false })
    expect(JSON.parse(api.mutate.mock.calls[0][1].body)).toEqual({
      title: 'My app intro', app: 'Cheezu', format: 'tall', source: 'upload', ref: 'upload/my app intro',
      file: { name: 'My_app  intro.mp4', mime: 'video/mp4', bytes: 5, sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824', width: 1080, height: 1920, durationMs: 24000 },
    })
    expect(put.mock.calls[0][0]).toBe('https://files.test/up')
    expect(put.mock.calls[0][1]).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'video/mp4' } })
    expect(api.mutate.mock.calls[1][0]).toBe(`/v1/admin/projects/${P}/videos/v1/finalize`)
  })

  it('sends nothing when the app already has the file', async () => {
    api.mutate.mockResolvedValue({ ok: true, data: { video: { id: 'v1' }, upload: null } })
    expect(await uploadAppVideo(P, 'Cheezu', mp4(), facts)).toEqual({ video: { id: 'v1' }, already: true })
    expect(put).not.toHaveBeenCalled()
  })

  it('refuses the wrong file before anything is sent', async () => {
    await expect(uploadAppVideo(P, 'Cheezu', new File(['x'], 'a.mov', { type: 'video/quicktime' }), facts)).rejects.toThrow('Choose an MP4 file.')
    await expect(uploadAppVideo(P, 'Cheezu', mp4('a.mp4', 100 * 1024 * 1024 + 1), facts)).rejects.toThrow('over 100 MB')
    await expect(uploadAppVideo(P, 'Cheezu', mp4(), async () => ({ ...(await facts()), durationMs: 120_001 }))).rejects.toThrow('over 2 minutes')
    await expect(uploadAppVideo(P, 'Cheezu', mp4(), () => Promise.reject(new Error('x')))).rejects.toThrow('cannot read that file')
    expect(api.mutate).not.toHaveBeenCalled()
  })

  it('says why when the server refuses or the upload stops', async () => {
    api.mutate.mockResolvedValueOnce({ ok: false, error: { code: 'TOO_MANY', message: 'This app already has 60 videos, the most it can keep.' } })
    await expect(uploadAppVideo(P, 'Cheezu', mp4(), facts)).rejects.toThrow('already has 60 videos')
    api.mutate.mockResolvedValueOnce({ ok: true, data: { video: { id: 'v1' }, upload: { url: 'https://files.test/up', method: 'PUT', headers: {} } } })
    put.mockRejectedValueOnce(new Error('offline'))
    await expect(uploadAppVideo(P, 'Cheezu', mp4(), facts)).rejects.toThrow('The upload stopped before it finished.')
  })
})

describe('formatOf', () => {
  it('reads the shape, and the App Store preview sizes', () => {
    expect([[1080, 1920], [1920, 1080], [1080, 1080], [886, 1920], [1200, 1600]].map(([w, h]) => formatOf(w, h))).toEqual(['tall', 'wide', 'square', 'store', 'store'])
  })
})
