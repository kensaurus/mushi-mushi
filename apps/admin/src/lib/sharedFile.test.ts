/**
 * @vitest-environment node
 *
 * FILE: apps/admin/src/lib/sharedFile.test.ts
 * PURPOSE: A file shared to the console does not stay on the phone: it is gone when a page takes it, and
 *          one that nobody takes is neither given out nor kept after an hour.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeCaches } from './__fixtures__/fakeCaches'
import { dropOldShared, putShared, SHARE_CACHE, takeShared } from './sharedFile'

const HOUR = 60 * 60_000
const picture = () => new File(['dots'], 'Bild 1.png', { type: 'image/png' })
const kept = async () => (await (await caches.open(SHARE_CACHE)).keys()).length
let fake: FakeCaches

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  fake = new FakeCaches()
  vi.stubGlobal('caches', fake)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a file shared to the console', () => {
  it('is taken once, with its name and type, and is gone from the phone then', async () => {
    await putShared('picture', picture())
    expect(await takeShared('audio')).toBeNull()
    expect(await takeShared('picture')).toMatchObject({ name: 'Bild 1.png', type: 'image/png', size: 4 })
    expect(await kept()).toBe(0)
    expect(await takeShared('picture')).toBeNull()
  })

  it('waits for a sign-in within the hour, and is not given out after it', async () => {
    await putShared('picture', picture())
    vi.setSystemTime(Date.now() + HOUR - 1)
    await dropOldShared()
    expect(await kept()).toBe(1)
    vi.setSystemTime(Date.now() + 1)
    expect(await takeShared('picture')).toBeNull()
    expect(await kept()).toBe(0)
  })

  it('one that nobody took is removed after the hour, also one without a time', async () => {
    await putShared('picture', picture())
    vi.setSystemTime(Date.now() + HOUR)
    await putShared('audio', new File(['words'], 'a.m4a', { type: 'audio/mp4' }))
    await dropOldShared()
    expect(await kept()).toBe(1)
    await (await caches.open(SHARE_CACHE)).put('/__mushi_shared_audio', new Response('words'))
    await dropOldShared()
    expect(await kept()).toBe(0)
  })

  it('makes no store of its own when nothing was shared', async () => {
    await dropOldShared()
    expect([...fake.stores.keys()]).toEqual([])
  })
})
