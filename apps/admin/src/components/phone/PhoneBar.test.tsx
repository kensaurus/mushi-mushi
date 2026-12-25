/**
 * @vitest-environment jsdom
 *
 * The phone's one header line (ADR 0158): the page's title stands in it once, its actions wait behind
 * "…", and what is opened puts its own way back there instead of the console's controls.
 */
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ phone: true }))
vi.mock('../../lib/useMediaQuery', () => ({ useMediaQuery: () => state.phone }))
vi.mock('../ProjectSwitcher', () => ({ ProjectSwitcher: () => <button type="button">App</button> }))
vi.mock('../OrgSwitcher', () => ({ OrgSwitcher: () => null }))
vi.mock('../SearchButton', () => ({ SearchButton: () => <button type="button">Search</button> }))

import { PhoneBar, PhoneBarProvider, PhoneLead, PhoneLeadSlot, usePhoneMore, usePhoneOpen, usePhoneOwnLine, usePhoneTitle } from './PhoneBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.phone = true
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function Page({ title = 'Bugs', detail = false }: { title?: string; detail?: boolean }) {
  const draw = usePhoneTitle(detail)
  if (!draw) return <h2>{title} on its own line</h2>
  return <>{draw(title, <button type="button">Copy link of {title}</button>)}</>
}

function Opened() {
  const [open, setOpen] = useState(false)
  const line = usePhoneOwnLine(open)
  const more = usePhoneMore()
  const alone = usePhoneOpen()
  return (
    <>
      <button type="button" data-testid="open" onClick={() => setOpen(true)}>Open</button>
      {line?.(<button type="button" data-testid="back" onClick={() => setOpen(false)}>Back</button>)}
      {open ? <Page title="One bug" detail /> : null}
      {open ? more?.(<button type="button">Delete</button>) : null}
      <span data-testid="alone">{String(alone)}</span>
    </>
  )
}

const draw = (page: React.ReactNode) =>
  act(() => root.render(
    <MemoryRouter><PhoneBarProvider><PhoneBar onMenu={() => {}} fallbackTitle="Mushi Mushi" menuTeamSlot={null} />{page}</PhoneBarProvider></MemoryRouter>,
  ))
const at = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const shown = (el: Element) => el.closest('.hidden, [hidden]') === null

describe('PhoneBar', () => {
  it('has the title once and the actions behind "…", which closes when one is pressed', () => {
    draw(<Page />)
    expect(at('phone-title').textContent).toBe('Bugs')
    expect(host.querySelector('h2')).toBeNull()
    expect(at('phone-more-panel').hidden).toBe(true)
    act(() => at('phone-more').click())
    expect(at('phone-more-panel').hidden).toBe(false)
    act(() => at('phone-more-panel').querySelector('button')!.click())
    expect(at('phone-more-panel').hidden).toBe(true)
  })

  it('says the route\'s name, without "…", while the page has no title line', () => {
    draw(null)
    expect(at('phone-title').textContent).toBe('Mushi Mushi')
    expect(shown(at('phone-more'))).toBe(false)
  })

  it('leaves the line to what is opened, with one "…" that speaks for it', () => {
    draw(<><Page /><Opened /></>)
    act(() => at('open').click())
    expect(shown(at('back'))).toBe(true)
    expect(shown(host.querySelector('[aria-label="Open navigation menu"]')!)).toBe(false)
    expect(at('phone-title').textContent).toBe('One bug')
    expect(at('phone-more-panel').textContent).toBe('Copy link of One bugDelete')
    expect(at('alone').textContent).toBe('true')
    act(() => at('back').click())
    expect(at('phone-title').textContent).toBe('Bugs')
    expect(shown(host.querySelector('[aria-label="Open navigation menu"]')!)).toBe(true)
  })

  it('says on "…" what waits behind it, and only while it does', async () => {
    const page = (words?: string) => { const Said = () => { const t = usePhoneTitle(false); return <>{t?.('Home', <span data-notice={words}>x</span>)}</> }; return <Said /> }
    draw(page('live updates stopped'))
    await act(async () => {})
    expect(at('phone-more').getAttribute('aria-label')).toBe('More for this page: live updates stopped')
    draw(page())
    await act(async () => {})
    expect(at('phone-more').getAttribute('aria-label')).toBe('More for this page')
  })

  it('puts the page\'s main button on the first line of the content, not behind "…"', () => {
    const Main = () => <><Page /><PhoneLeadSlot /><p data-testid="content"><PhoneLead><button type="button">Scan now</button></PhoneLead></p></>
    draw(<Main />)
    expect(at('phone-lead').textContent).toBe('Scan now')
    expect(at('content').textContent).toBe('')
    expect(at('phone-more-panel').textContent).not.toContain('Scan now')
    state.phone = false
    draw(<Main key="wide" />)
    expect(at('content').textContent).toBe('Scan now')
  })

  it('leaves a wide window\'s page as it is', () => {
    state.phone = false
    draw(<Page />)
    expect(host.querySelector('h2')?.textContent).toBe('Bugs on its own line')
  })
})
