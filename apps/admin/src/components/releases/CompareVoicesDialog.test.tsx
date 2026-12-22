// @vitest-environment jsdom
/** Releases → App videos → Compare voices: which videos offer it, playing one at a time, a pick saved at once, a failed save, a viewer. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppVideo } from '../../lib/appVideos'
import type { PageDataState } from '../../lib/usePageData'

const api = vi.hoisted(() => ({ fetch: vi.fn(), mutate: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: api.fetch, apiFetchMutate: api.mutate }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { resetPageDataThrottle } from '../../lib/usePageData'
import { AppVideos } from './AppVideos'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const P = '1000000a-0000-4000-8000-000000000001'
const PICK = `/v1/admin/projects/${P}/videos/voices/pick`
const video = (id: string, title: string, ref: string): AppVideo => ({
  id, title, ref, app: 'Cheezu', format: 'tall', take: 1, source: 'lazycow', width: 1080, height: 1920, durationMs: 24000, bytes: 1000,
  createdAt: `2026-12-2${id.length}T03:00:00.000Z`, url: `https://files.test/${id}`,
})
const VIDEOS = { data: { videos: [video('aa', 'Cheezu for Reels', 'cheezu/social'), video('b', 'Cheezu on YouTube', 'cheezu/youtube')] }, loading: false, error: null, errorCode: null, errorEndpoint: null, errorMessage: null, requestId: null, lastFetchedAt: null, isValidating: false, reload: () => {} } as PageDataState<{ videos: AppVideo[] }>
const voice = (id: string, group: string, paid = false) => ({ id, name: `Voice ${id}`, group, paid, audio: btoa(`ID3${id}`) })
const SET = {
  ref: 'cheezu/social', app: 'Cheezu', lang: 'ja', line: 'レシートを、ひとつに。', current: 'a',
  options: [voice('a', 'Supertonic'), voice('b', 'Supertonic'), voice('c', 'ElevenLabs', true)], pick: null as string | null, pickedAt: null, updatedAt: '2026-12-22T03:00:00.000Z',
}

let host: HTMLDivElement
let root: Root
let set: typeof SET | null
let picks: unknown
let urls: string[]
let revoked: string[]

const show = async (canEdit = true) => {
  await act(async () => {
    root.render(<MemoryRouter initialEntries={['/releases?view=videos']}><AppVideos projectId={P} canEdit={canEdit} read={VIDEOS} connect={null} /></MemoryRouter>)
  })
}
const button = (text: string) => [...document.querySelectorAll<HTMLElement>('button, a')].find((b) => b.textContent?.trim() === text)
const press = (text: string) => act(async () => { button(text)!.click() })
const dialog = () => document.querySelector('[role="dialog"]')!
const card = (name: string) => [...document.querySelectorAll('[data-testid="voice"]')].find((c) => c.textContent?.includes(name))!
const radio = (id: string) => dialog().querySelector<HTMLInputElement>(`input[value="${id}"]`)!
const choose = (id: string) => act(async () => { radio(id).click() })
const checked = () => dialog().querySelector<HTMLInputElement>('input:checked')?.value ?? null
const audio = () => dialog().querySelector('audio')!

beforeEach(() => {
  resetPageDataThrottle()
  set = structuredClone(SET)
  picks = { ok: true, data: { picks: [{ ref: 'cheezu/social', pick: null, pickedAt: null, updatedAt: SET.updatedAt }] } }
  api.fetch.mockReset().mockImplementation(async (path: string) => (path.endsWith('/picks') ? picks : { ok: true, data: { voices: set } }))
  api.mutate.mockReset().mockResolvedValue({ ok: true, data: {} })
  urls = []
  revoked = []
  Object.assign(URL, { createObjectURL: () => (urls.push(`blob:${urls.length + 1}`), urls.at(-1)), revokeObjectURL: (u: string) => revoked.push(u) })
  // jsdom plays nothing: an element that is paused until play(), as a browser's is.
  const on = new WeakSet<HTMLMediaElement>()
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) { return !on.has(this) })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) { on.add(this) })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) { on.delete(this) })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('Compare voices', () => {
  it('is offered only for a video that has voices', async () => {
    await show()
    expect(button('Compare voices')).toBeTruthy()
    await act(async () => { [...host.querySelectorAll<HTMLElement>('[data-testid="app-videos-list"] button')].find((b) => b.textContent?.includes('YouTube'))!.click() })
    expect(button('Compare voices')).toBeUndefined()
  })

  it('stays away when the server is not ready for it, and the videos still play', async () => {
    picks = { ok: false, error: { code: 'MIGRATION_PENDING', message: 'Not switched on yet' } }
    await show()
    expect(host.querySelector('[data-testid="app-video-player"]')).toBeTruthy()
    expect(button('Compare voices')).toBeUndefined()
    expect(host.textContent).not.toContain('Not switched on yet')
  })

  it('shows the line and the voices by engine, marks the one in the video and the paid ones', async () => {
    await show()
    await press('Compare voices')
    expect(api.fetch.mock.calls.map((c) => c[0])).toContain(`/v1/admin/projects/${P}/videos/voices?ref=cheezu%2Fsocial`)
    expect(dialog().querySelector('[lang="ja"]')!.textContent).toBe(SET.line)
    expect([...dialog().querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['Supertonic', 'ElevenLabsPaid'])
    expect(card('Voice a').textContent).toContain('In this video')
    expect(card('Voice b').textContent).not.toContain('In this video')
    expect(checked()).toBeNull()
    expect(dialog().textContent).not.toContain('Lazycow uses it')
  })

  it('plays one voice at a time, quiets the video, and lets go of each file', async () => {
    await show()
    const film = host.querySelector<HTMLVideoElement>('[data-testid="app-video-player"]')!
    void film.play()
    await press('Compare voices')
    expect(film.paused).toBe(true)

    await press('Play Voice a')
    expect(audio().getAttribute('src')).toBe('blob:1')
    expect(button('Pause Voice a')).toBeTruthy()
    await press('Play Voice b')
    expect(audio().getAttribute('src')).toBe('blob:2')
    expect(revoked).toEqual(['blob:1'])
    expect(button('Pause Voice a')).toBeUndefined()
    expect(button('Pause Voice b')).toBeTruthy()
    // The pause of the first voice, told late, does not stop the second.
    await act(async () => { audio().dispatchEvent(new Event('pause')) })
    expect(button('Pause Voice b')).toBeTruthy()

    await press('Pause Voice b')
    expect(audio().paused).toBe(true)
    await press('Play Voice b')
    expect(urls).toHaveLength(2)
    // Its end.
    await act(async () => { audio().pause(); audio().dispatchEvent(new Event('pause')) })
    expect(button('Play Voice b')).toBeTruthy()

    await press('Play Voice b')
    const player = audio()
    await act(async () => { dialog().querySelector<HTMLElement>('[aria-label="Close"]')!.click() })
    expect(player.paused).toBe(true)
    expect(revoked).toEqual(['blob:1', 'blob:2'])
  })

  it('says so when a sample does not play', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('no', 'NotSupportedError'))
    await show()
    await press('Compare voices')
    await press('Play Voice b')
    expect(card('Voice b').querySelector('[role="alert"]')!.textContent).toBe('Did not play')
    expect(button('Play Voice b')).toBeTruthy()
  })

  it('saves a pick at once, says what happens next, and clears it', async () => {
    await show()
    await press('Compare voices')
    await choose('b')
    expect(api.mutate).toHaveBeenCalledWith(PICK, { method: 'POST', body: JSON.stringify({ ref: 'cheezu/social', id: 'b' }) })
    expect(checked()).toBe('b')
    expect(card('Voice b').textContent).toContain('Saved')
    expect(dialog().textContent).toContain('Lazycow uses it when it makes this video again.')
    expect(button('Open Lazycow')!.getAttribute('href')).toBe('http://127.0.0.1:4317/#/product')
    await press('Clear')
    expect(api.mutate).toHaveBeenLastCalledWith(PICK, { method: 'POST', body: JSON.stringify({ ref: 'cheezu/social', id: null }) })
    expect(checked()).toBeNull()
    expect(document.activeElement).toBe(radio('b'))
  })

  it('puts the last pick back when a save fails, and tries again', async () => {
    set!.pick = 'a'
    api.mutate.mockResolvedValueOnce({ ok: false, error: { code: 'DB_ERROR', message: 'Try again in a moment, please.' } })
    await show()
    await press('Compare voices')
    await choose('c')
    expect(checked()).toBe('a')
    expect(dialog().querySelector('[role="alert"]')!.textContent).toContain('Your pick was not saved')
    expect(dialog().querySelector('[role="alert"]')!.textContent).toContain('Try again in a moment, please.')
    await press('Try again')
    expect(checked()).toBe('c')
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
  })

  it('sends only the last of several quick picks', async () => {
    const answers: Array<(v: unknown) => void> = []
    api.mutate.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    await show()
    await press('Compare voices')
    await choose('a')
    expect(card('Voice a').textContent).toContain('Saving')
    await choose('b')
    await choose('c')
    expect(api.mutate).toHaveBeenCalledTimes(1)
    await act(async () => { answers[0]({ ok: true, data: {} }) })
    await act(async () => { answers[1]({ ok: false, error: { code: 'DB_ERROR', message: 'It did not work out.' } }) })
    expect(api.mutate.mock.calls.map((c) => JSON.parse(c[1].body).id)).toEqual(['a', 'c'])
    // What the server holds, not what was on screen before.
    expect(checked()).toBe('a')
  })

  it('shows a pick saved before, also when it is opened again', async () => {
    set!.pick = 'b'
    await show()
    await press('Compare voices')
    expect(checked()).toBe('b')
    expect(card('Voice b').textContent).toContain('Saved')
  })

  it('lets a viewer listen, not pick', async () => {
    set!.pick = 'b'
    await show(false)
    await press('Compare voices')
    await press('Play Voice a')
    expect(button('Pause Voice a')).toBeTruthy()
    expect(['a', 'b', 'c'].every((id) => radio(id).disabled)).toBe(true)
    expect(checked()).toBe('b')
    expect(button('Clear')).toBeUndefined()
    expect(api.mutate).not.toHaveBeenCalled()
  })

  it('says when the voices went away, and offers Retry when they do not load', async () => {
    set = null
    await show()
    await press('Compare voices')
    expect(dialog().textContent).toContain('These voices are no longer here.')
    await act(async () => { dialog().querySelector<HTMLElement>('[aria-label="Close"]')!.click() })
    api.fetch.mockResolvedValue({ ok: false, error: { code: 'NETWORK', message: 'Could not reach the server' } })
    await press('Compare voices')
    expect([...dialog().querySelectorAll('button')].some((b) => /Retry|Try again/.test(b.textContent ?? ''))).toBe(true)
  })
})
