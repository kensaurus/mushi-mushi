/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

vi.mock('./PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return { PageHeaderBar: ({ title }: { title: string }) => h('h1', null, title) }
})

import { PageState } from './PageState'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it.each([
  ['/notifications', 'Answers to reporters'],
  ['/graph', 'Same bug, many reports'],
  ['/team?view=spend', 'AI spend'],
])('%s keeps its title while there is nothing to show', (at, title) => {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(PageState, null, 'Loading'))))
  expect(host.querySelector('h1')?.textContent).toBe(title)
  expect(host.textContent).toContain('Loading')
  act(() => root.unmount())
})
