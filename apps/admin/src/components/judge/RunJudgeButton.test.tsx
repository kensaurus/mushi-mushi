/**
 * @vitest-environment jsdom
 *
 * "Run judge now": in full words on the phone's first line, and a link that sends you to it finds it
 * there too, without starting a run.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ phone: true }))
vi.mock('../../lib/useMediaQuery', () => ({ useMediaQuery: () => state.phone }))
vi.mock('../ProjectSwitcher', () => ({ ProjectSwitcher: () => null }))
vi.mock('../OrgSwitcher', () => ({ OrgSwitcher: () => null }))
vi.mock('../SearchButton', () => ({ SearchButton: () => null }))

import { PhoneBarProvider, PhoneLeadSlot } from '../phone/PhoneBar'
import { RunJudgeButton } from './RunJudgeButton'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const onRun = vi.fn()
beforeEach(() => {
  onRun.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const open = (url: string) =>
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[url]}>
        <PhoneBarProvider>
          <PhoneLeadSlot />
          <p data-testid="header">
            <RunJudgeButton first={false} running={false} onRun={onRun} />
          </p>
        </PhoneBarProvider>
      </MemoryRouter>,
    ),
  )
const at = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!

describe('RunJudgeButton', () => {
  it.each([[true, 'phone-lead', 'header'], [false, 'header', 'phone-lead']])('phone %s: the full words stand in %s, and a link focuses it there', (phone, where, elsewhere) => {
    state.phone = phone
    open('/judge?action=run')
    expect(at(where).textContent).toBe('Run judge now')
    expect(at(elsewhere)?.textContent ?? '').toBe('')
    expect(document.activeElement?.id).toBe('judge-run-now')
    expect(onRun).not.toHaveBeenCalled()
  })
})
