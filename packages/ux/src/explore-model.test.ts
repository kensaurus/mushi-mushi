// SPDX-License-Identifier: MIT
/** An explore run whose model never answers must say so at once, not use up every step and end as "0 confirmed". */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => {
  const p: Record<string, unknown> = {}
  const self: unknown = new Proxy(p, {
    get: (_t, key) => {
      if (key === 'then') return undefined
      if (key === 'url') return () => 'http://localhost:3000/'
      if (key === 'on' || key === 'off') return () => self
      if (key === 'locator') return () => self
      if (key === 'title' || key === 'innerText' || key === 'ariaSnapshot') return async () => 'Home page with enough words'
      return async () => undefined
    },
  })
  return self
})
vi.mock('./capture.js', () => ({
  openSession: async () => ({ freshContext: async () => ({ newPage: async () => page, close: async () => undefined }), guard: { blocked: [] }, close: async () => undefined }),
  settle: async () => undefined,
  waitForContent: async () => true,
}))

import { runExplore } from './explore.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-explore-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('stops after three questions without an answer and gives the reason', async () => {
  const ask = vi.fn(async () => ({ text: null, error: 'The Cursor CLI is not installed on this computer.' }))
  await expect(runExplore({ url: 'http://localhost:3000/', outDir: dir, ask })).rejects.toThrow('Nothing was explored, because the model that picks the actions did not answer. The Cursor CLI is not installed')
  expect(ask).toHaveBeenCalledTimes(3)
})

it('does not count a clumsy answer as silence', async () => {
  const ask = vi.fn(async () => ({ text: 'no json here' }))
  await expect(runExplore({ url: 'http://localhost:3000/', outDir: dir, ask, charters: ['forms'], steps: 5 })).resolves.toMatchObject({ steps: 0, sessions: 1 })
  expect(ask).toHaveBeenCalledTimes(5)
})
