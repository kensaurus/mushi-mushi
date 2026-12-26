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
})
