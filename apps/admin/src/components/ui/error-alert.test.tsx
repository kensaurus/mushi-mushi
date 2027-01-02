/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ErrorAlert } from './misc'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => act(() => root.unmount()))
const texts = (props: Parameters<typeof ErrorAlert>[0]) => {
  act(() => root.render(createElement(ErrorAlert, props)))
  return [...host.querySelectorAll('p')].map((p) => p.textContent)
}

describe('ErrorAlert', () => {
  it('keeps the code of a page read out of the sentence', () => {
    expect(texts({ message: 'The server had a problem. (DB_ERROR)' })).toEqual(['The server had a problem.', 'code: DB_ERROR'])
  })

  it('leaves a sentence without a code alone, words in brackets too', () => {
    expect(texts({ message: 'Pick a date (UTC).' })).toEqual(['Pick a date (UTC).'])
    expect(texts({ message: 'Not saved (try again)' })).toEqual(['Not saved (try again)'])
  })

  it('says a lost connection in our words, never the browser\'s with the name of a server', () => {
    const plain = 'Check your network connection. If you are online, the API may be briefly down — retry in a moment.'
    expect(texts({ title: 'Mail', message: 'Failed to fetch (shop.test → API proxy) (NETWORK_ERROR)' })).toEqual([plain, 'code: NETWORK_ERROR'])
    expect(texts({ message: 'Load failed' })[0]).toBe(`Could not reach the Mushi Mushi API. ${plain}`)
    expect(texts({ message: 'Upload failed: too large' })).toEqual(['Upload failed: too large'])
    expect(texts({ message: 'Failed to fetch upgrade status' })).toEqual(['Failed to fetch upgrade status'])
  })
})
