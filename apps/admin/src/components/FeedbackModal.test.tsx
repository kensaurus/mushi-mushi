/**
 * @vitest-environment jsdom
 *
 * The feedback window's second way out: our inbox on Mushi Mushi Cloud; on a
 * self-hosted server its own address, or the public discussions with a warning.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ cloud: true, email: null as string | null, asked: [] as Array<string | null> }))
vi.mock('../lib/env', async (original) => ({ ...(await original<object>()), isCloudMode: () => h.cloud }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    h.asked.push(path)
    return { data: path && h.email ? { email: h.email } : null, loading: false, error: null, reload: () => {} }
  },
}))
vi.mock('./ProjectSwitcher', () => ({ useActiveProjectId: () => 'p-1' }))

import { FeedbackModal } from './FeedbackModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  h.asked = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const other = (cloud: boolean, email: string | null) => {
  Object.assign(h, { cloud, email })
  act(() => root.render(createElement(MemoryRouter, null, createElement(FeedbackModal, { onClose: vi.fn() }))))
  return [...document.querySelectorAll('a')].find((a) => a.textContent?.startsWith('or '))!
}

it('cloud: our inbox, and no extra request', () => {
  expect(other(true, null).getAttribute('href')).toContain('mailto:kensaurus@gmail.com')
  expect(h.asked.every((p) => p === null)).toBe(true)
  expect(document.body.textContent).not.toContain('Discussions are public')
})

it('self-hosted: the address of the person who runs the server', () => {
  const link = other(false, 'help@example.test')
  expect(link.getAttribute('href')).toContain('mailto:help@example.test')
  expect(document.body.textContent).toContain('Goes to the person who runs this server')
})

it('self-hosted without an address: the public discussions, said to be public', () => {
  for (const email of [null, 'kensaurus@gmail.com']) {
    expect(other(false, email).getAttribute('href')).toBe('https://github.com/kensaurus/mushi-mushi/discussions')
    expect(document.body.textContent).toContain('Discussions are public: leave out secrets and personal data.')
    expect(document.body.innerHTML).not.toContain('kensaurus@gmail.com')
  }
})
