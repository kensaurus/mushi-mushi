/**
 * @vitest-environment jsdom
 *
 * The voice inbox says an AI answers before the person speaks (EU AI Act
 * Art. 50(1)), even where the browser cannot record.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VoiceRecorderCard } from './VoiceRecorderCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const idle = { app: { id: 'a', name: 'Shop' }, onTranscript: () => {}, text: '', onText: () => {}, busyStage: null }

describe('VoiceRecorderCard', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('says the person is talking to an AI, above the record button', () => {
    act(() => {
      root.render(createElement(VoiceRecorderCard, { ...idle, onFile: () => {} }))
    })
    const notice = host.querySelector('[data-ai-interaction-notice]')!
    expect(notice.textContent).toContain("You're talking to Mushi Mushi's AI, not a person.")
    const record = host.querySelector('[data-testid="voice-record-toggle"]')!
    expect(notice.compareDocumentPosition(record) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('is the filled button, unless a request waits for a yes', () => {
    const filled = (quiet: boolean) => {
      act(() => root.render(createElement(VoiceRecorderCard, { ...idle, onFile: () => {}, quiet })))
      return [...host.querySelectorAll('button.bg-brand')].map((b) => b.textContent)
    }
    expect(filled(false)).toEqual(['Tap to talk'])
    expect(filled(true)).toEqual([])
  })

  it('a shared recording waits for Send: opening the page uploads nothing', () => {
    const sent: File[] = []
    const file = new File(['abc'], 'memo.m4a', { type: 'audio/mp4' })
    const render = (disabled: boolean) =>
      act(() => root.render(createElement(VoiceRecorderCard, { onFile: (f: File) => void sent.push(f), ...idle, waiting: [{ file, app: null }], disabled })))
    render(false)
    const shared = host.querySelector('[data-testid="voice-shared-file"]')!
    expect(shared.textContent).toContain('memo.m4a')
    expect(sent).toEqual([])
    act(() => shared.querySelector('button')!.click())
    expect(sent).toEqual([file])
    render(true)
    expect(host.querySelector('[data-testid="voice-shared-file"] button')).toBeNull()
  })
})
