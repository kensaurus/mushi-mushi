/**
 * @vitest-environment jsdom
 */
/**
 * CodeBlock (console IA rule 6): collapsed by default with its line count, at most 20 lines when
 * opened until "Show all", and Copy copies the whole code even while only part of it shows.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodeBlock } from './CodeBlock'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
const by = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const SQL = Array.from({ length: 342 }, (_, i) => `create policy p${i} on t${i} for select using (true);`).join('\n')

describe('CodeBlock', () => {
  it('starts collapsed: the title and the line count, no code on screen', () => {
    act(() => root.render(createElement(CodeBlock, { title: 'View SQL', code: SQL, language: 'sql' })))
    expect(by('code-block-toggle')!.textContent).toContain('View SQL')
    expect(by('code-block-toggle')!.textContent).toContain('342 lines')
    expect(by('code-block-toggle')!.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('pre')).toBeNull()
  })

  it('opens to the first 20 lines, then all of them', () => {
    act(() => root.render(createElement(CodeBlock, { title: 'View SQL', code: SQL, language: 'sql' })))
    act(() => by('code-block-toggle')!.click())
    expect(host.querySelector('pre')!.textContent!.split('\n')).toHaveLength(20)
    expect(by('code-block-all')!.textContent).toBe('Show all 342 lines')
    act(() => by('code-block-all')!.click())
    expect(host.querySelector('pre')!.textContent!.split('\n')).toHaveLength(342)
  })

  it('copies the whole code while only 20 lines show', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    act(() => root.render(createElement(CodeBlock, { title: 'View SQL', code: SQL, language: 'sql' })))
    act(() => by('code-block-toggle')!.click())
    const copy = host.querySelector<HTMLButtonElement>('button[aria-label^="Copy"]')!
    await act(async () => copy.click())
    expect(writeText).toHaveBeenCalledWith(SQL)
  })

  it('says when the copy failed, closed or open', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true })
    act(() => root.render(createElement(CodeBlock, { title: 'View SQL', code: SQL, language: 'sql' })))
    expect(by('code-block-copy-failed')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Copy"]')!.click())
    expect(by('code-block-copy-failed')!.textContent).toContain('Copy failed.')
  })

  it('a copy that fails still leaves the whole text on screen, one block, selectable', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true })
    act(() => root.render(createElement(CodeBlock, { title: 'View SQL', code: SQL, language: 'sql' })))
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Copy"]')!.click())
    expect(by('code-block-copy-failed')!.textContent).toContain('show all the lines')
    act(() => by('code-block-toggle')!.click())
    act(() => by('code-block-all')!.click())
    const blocks = host.querySelectorAll('pre')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.textContent).toBe(SQL)
    // Nothing on the code stops a person selecting it by hand.
    for (const el of [blocks[0]!, ...blocks[0]!.querySelectorAll('*')]) expect(el.className).not.toMatch(/select-none/)
  })

  it('a new draft resets the block: no "Copied" or "Show all" left over from the old one', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    act(() => root.render(createElement(CodeBlock, { title: 'View SQL', code: SQL, language: 'sql' })))
    act(() => by('code-block-toggle')!.click())
    act(() => by('code-block-all')!.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Copy"]')!.click())
    const copyLabel = () => host.querySelector('button[aria-label*="opied"], button[aria-label^="Copy"]')!.getAttribute('aria-label')
    expect(copyLabel()).toMatch(/copied/i)
    const next = SQL.replace('p0 ', 'p0_renamed ')
    act(() => root.render(createElement(CodeBlock, { title: 'View SQL', code: next, language: 'sql' })))
    expect(copyLabel()).not.toMatch(/copied/i)
    expect(host.querySelector('pre')!.textContent!.split('\n')).toHaveLength(20)
    expect(by('code-block-all')!.textContent).toBe('Show all 342 lines')
  })

  it('a short block has no "Show all"', () => {
    act(() => root.render(createElement(CodeBlock, { title: 'View the command', code: 'npx mushi-mushi', defaultOpen: true })))
    expect(host.querySelector('pre')!.textContent).toBe('npx mushi-mushi')
    expect(by('code-block-all')).toBeNull()
  })
})
