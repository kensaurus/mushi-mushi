/**
 * @vitest-environment jsdom
 *
 * EU AI Act Art. 50 in the Cmd+K answer: the disclosure shows while the
 * answer loads, and the answer and its steps carry data-ai-generated.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('streamdown', () => ({ Streamdown: ({ children }: { children: unknown }) => children }))
vi.mock('../lib/paletteAssist', () => ({ submitAssistFeedback: vi.fn() }))

import { PaletteAssistView, type PaletteAssistViewProps } from './PaletteAssistView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const base: PaletteAssistViewProps = {
  query: 'where are fixes?',
  loading: false,
  error: null,
  text: '',
  onNavigate: () => {},
  onBack: () => {},
  onContinueSidebar: () => {},
  onClarifySelect: () => {},
}

function render(props: Partial<PaletteAssistViewProps>) {
  act(() => root.render(createElement(PaletteAssistView, { ...base, ...props })))
}

describe('PaletteAssistView AI marks', () => {
  it('says it is an AI before the answer arrives', () => {
    render({ loading: true })
    expect(host.querySelector('[data-ai-interaction-notice]')?.textContent).toContain(
      "You're talking to Mushi Mushi's AI, not a person.",
    )
  })

  it('marks the answer and its steps', () => {
    render({ text: 'Open the Fixes page.', steps: [{ text: 'Go to Fixes', path: '/fixes' }] })
    const marked = [...host.querySelectorAll('[data-ai-generated="true"]')].map((e) => e.textContent)
    expect(marked.some((t) => t?.includes('Open the Fixes page.'))).toBe(true)
    expect(marked.some((t) => t?.includes('Go to Fixes'))).toBe(true)
  })
})
