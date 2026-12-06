/**
 * @vitest-environment jsdom
 *
 * EU AI Act Art. 50 in Ask Mushi: a resumed thread (no empty state) still
 * shows the "talking to an AI" line, and only model-written turns carry
 * data-ai-generated.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('streamdown', () => ({ Streamdown: ({ children }: { children: unknown }) => children }))
vi.mock('../lib/supabase', () => ({
  apiFetch: async (path: string) =>
    path.startsWith('/v1/admin/ask-mushi/threads/t1')
      ? {
          ok: true,
          data: {
            messages: [
              { id: 'u1', role: 'user', content: 'Why did triage stall?', meta: null },
              { id: 'a1', role: 'assistant', content: 'The classifier queue backed up.', meta: null },
            ],
          },
        }
      : { ok: true, data: { threads: [] } },
}))
vi.mock('../lib/useTheme', () => ({ useTheme: () => ({ theme: 'light', resolved: 'light' }) }))
vi.mock('../lib/askMushiStream', () => ({
  isAskMushiStreamingEnabled: () => false,
  openAskMushiStream: vi.fn(),
}))

import { AskMushiSidebar } from './AskMushiSidebar'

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

describe('Ask Mushi AI marks', () => {
  it('discloses the AI and marks only the model-written turn in a resumed thread', async () => {
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(AskMushiSidebar, { open: true, onClose: () => {}, route: '/reports', seedThreadId: 't1' }),
        ),
      )
    })
    await act(async () => {})

    const notice = document.querySelector('[data-ai-interaction-notice]')
    // One line under the composer (lead 2026-12-06): both marks, the "AI-generated:" prefix first.
    expect(notice?.textContent).toBe("AI-generated: answers from Mushi Mushi's AI, not a person.")

    const marked = [...document.querySelectorAll('[data-ai-generated="true"]')]
    expect(marked).toHaveLength(1)
    expect(marked[0].textContent).toContain('The classifier queue backed up.')
    expect(marked[0].textContent).not.toContain('Why did triage stall?')
  })
})
