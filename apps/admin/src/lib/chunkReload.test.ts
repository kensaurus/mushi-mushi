import { describe, expect, it } from 'vitest'
import { claimAutoReload, isChunkLoadError } from './chunkReload'

/** The marker and window chunkReload.ts keeps (not exported: only it reads them). */
const CHUNK_RELOAD_KEY = 'mushi:chunk-reload-at'
const CHUNK_RELOAD_WINDOW_MS = 60_000

function memoryStore() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
}

describe('isChunkLoadError (walk r8 #31)', () => {
  it('knows each browser\'s words for a failed page download', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/a.js'))).toBe(true)
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: https://x/a.js'))).toBe(true)
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css'))).toBe(true)
    expect(isChunkLoadError(Object.assign(new Error('Loading chunk 12 failed.'), { name: 'ChunkLoadError' }))).toBe(true)
  })
  it('leaves other errors to the crash page', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false)
    expect(isChunkLoadError(new TypeError('Failed to fetch'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
  })
})

describe('claimAutoReload', () => {
  it('reloads once, then not again within the window, then again after it', () => {
    const s = memoryStore()
    expect(claimAutoReload(s, 1_000_000)).toBe(true)
    expect(s.m.get(CHUNK_RELOAD_KEY)).toBe('1000000')
    expect(claimAutoReload(s, 1_000_000 + CHUNK_RELOAD_WINDOW_MS - 1)).toBe(false)
    expect(claimAutoReload(s, 1_000_000 + CHUNK_RELOAD_WINDOW_MS)).toBe(true)
  })
  it('never reloads by itself without somewhere to keep the marker', () => {
    expect(claimAutoReload(null)).toBe(false)
    const throwing = { getItem: () => { throw new Error('blocked') }, setItem: () => {} }
    expect(claimAutoReload(throwing)).toBe(false)
  })
})
