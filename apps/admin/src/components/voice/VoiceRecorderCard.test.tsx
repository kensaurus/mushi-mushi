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
      root.render(createElement(VoiceRecorderCard, { onFile: () => {}, onTranscript: () => {}, busyStage: null }))
    })
    const notice = host.querySelector('[data-ai-interaction-notice]')!
    expect(notice.textContent).toContain("You're talking to Mushi Mushi's AI, not a person.")
    const record = host.querySelector('[data-testid="voice-record-toggle"]')!
    expect(notice.compareDocumentPosition(record) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
