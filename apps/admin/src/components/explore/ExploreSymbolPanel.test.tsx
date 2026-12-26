/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/explore/ExploreSymbolPanel.test.tsx
 * PURPOSE: The explanation under a file is that file's own. An answer that comes after another file was
 *          opened is dropped, and a viewer reads the stored one without asking.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))

import { ExploreSymbolPanel } from './ExploreSymbolPanel'
import type { ExploreNode } from './exploreTypes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
let answers: Array<(summary: string) => Promise<void>>
beforeEach(() => {
  answers = []
  apiFetch.mockReset().mockImplementation(() => new Promise((done) => answers.push((summary) => act(async () => done({ ok: true, data: { summary } })))))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const file = (path: string) => ({ id: path, node_type: 'code_file', label: path, metadata: { file_path: path, symbol_name: null, signature: null, line_start: 1, line_end: 2, language: 'ts', layer: 'lib', content_preview: null } }) as unknown as ExploreNode
const open = (path: string, mayChange: boolean) => act(async () => root.render(createElement(MemoryRouter, null, createElement(ExploreSymbolPanel, { node: file(path), mayChange, projectId: 'p1', onClear: () => {} }))))

it.each([true, false])('a late answer for the file before is dropped (may change: %s)', async (mayChange) => {
  await open('src/a.ts', mayChange)
  if (mayChange) await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Explain this file')!.click())
  await open('src/b.ts', mayChange)
  await answers[0]!('About a.')
  expect(host.textContent).not.toContain('About a.')
  if (mayChange) return expect(apiFetch).toHaveBeenCalledTimes(1)
  await answers[1]!('About b.')
  expect(host.textContent).toContain('About b.')
})
