/**
 * @vitest-environment jsdom
 *
 * A team with its own server sees whose console this is before signing in or
 * approving anything, and in the browser tab (BL-392). Without a name nothing changes.
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const w = window as { __MUSHI_RUNTIME_CONFIG__?: unknown }

async function onServer(config: unknown) {
  w.__MUSHI_RUNTIME_CONFIG__ = config
  vi.resetModules()
  const { EntryPage } = await import('../components/entry/EntryPage')
  const { useDocumentTitle } = await import('./useDocumentTitle')
  const Titled = ({ children }: { children?: ReactNode }) => (useDocumentTitle(), children)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Titled, null, createElement(EntryPage, { title: 'Sign in', framed: true }))))
  })
  await act(async () => new Promise((r) => requestAnimationFrame(() => r(undefined))))
  const seen = { brand: host.querySelector('p')!, title: document.title }
  act(() => root.unmount())
  host.remove()
  return seen
}
afterEach(() => { delete w.__MUSHI_RUNTIME_CONFIG__ })

it('shows the name beside Mushi Mushi on the page and in the tab, on a phone too', async () => {
  const { brand, title } = await onServer({ instanceType: 'self-hosted', serverName: ' Acme ' })
  expect(brand.textContent).toBe('Mushi MushiAcme')
  expect(brand.parentElement!.className).not.toContain('phone:hidden')
  expect(title).toMatch(/ — Mushi Mushi · Acme$/)
})

it.each([[undefined], [{}], [{ serverName: '  ' }], [{ serverName: 7 }]])('changes nothing without a name (%j)', async (config) => {
  const { brand, title } = await onServer(config)
  expect(brand.textContent).toBe('Mushi Mushi')
  expect(brand.parentElement!.className).toContain('phone:hidden')
  expect(title).toMatch(/ — Mushi Mushi$/)
})
