/**
 * FILE: sdk-latest-cache.test.ts
 * PURPOSE: GET /v1/sdk/latest-version keeps each package's public answer in the isolate for 5 min,
 *          so console page loads and SDKs stop re-reading sdk_versions; a failed read is not kept.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SDK_LATEST_TTL_MS, cachedLatestVersion, resetSdkLatestCache } from '../../supabase/functions/_shared/sdk-latest-cache.ts'

const T0 = Date.parse('2026-12-05T13:00:00Z')

describe('cachedLatestVersion', () => {
  beforeEach(() => resetSdkLatestCache())

  it('reads the database once per package inside the TTL, and again after it', async () => {
    const load = vi.fn(async () => ['1.42.0'])
    expect(await cachedLatestVersion('@mushi-mushi/web', load, T0)).toEqual(['1.42.0'])
    expect(await cachedLatestVersion('@mushi-mushi/web', load, T0 + 60_000)).toEqual(['1.42.0'])
    expect(load).toHaveBeenCalledTimes(1)
    await cachedLatestVersion('@mushi-mushi/web', load, T0 + SDK_LATEST_TTL_MS)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('keeps packages apart and shares one in-flight read', async () => {
    let release!: (v: string[]) => void
    const slow = vi.fn(() => new Promise<string[]>((r) => { release = r }))
    const a = cachedLatestVersion('@mushi-mushi/cli', slow, T0)
    const b = cachedLatestVersion('@mushi-mushi/cli', slow, T0 + 10)
    release(['0.46.0'])
    expect(await a).toEqual(['0.46.0'])
    expect(await b).toEqual(['0.46.0'])
    expect(slow).toHaveBeenCalledTimes(1)
    const other = vi.fn(async () => ['1.41.0'])
    expect(await cachedLatestVersion('@mushi-mushi/core', other, T0)).toEqual(['1.41.0'])
    expect(other).toHaveBeenCalledTimes(1)
  })

  it('does not keep a failed read: the next call reads again', async () => {
    const failing = vi.fn(async () => { throw new Error('db down') })
    await expect(cachedLatestVersion('@mushi-mushi/mcp', failing, T0)).rejects.toThrow('db down')
    const ok = vi.fn(async () => ['0.35.0'])
    expect(await cachedLatestVersion('@mushi-mushi/mcp', ok, T0 + 1)).toEqual(['0.35.0'])
    expect(ok).toHaveBeenCalledTimes(1)
  })

  it('stays bounded when callers send many made-up package names', async () => {
    const load = vi.fn(async () => [])
    for (let i = 0; i < 250; i++) await cachedLatestVersion(`made-up-${i}`, load, T0)
    const first = vi.fn(async () => ['x'])
    await cachedLatestVersion('made-up-0', first, T0 + 1)
    expect(first).toHaveBeenCalledTimes(1)
  })
})
