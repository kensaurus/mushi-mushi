// @vitest-environment jsdom
/** Releases → App videos: the empty page, the list and player, comparing takes, delete, errors, a viewer. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppVideo } from '../../lib/appVideos'

const api = vi.hoisted(() => ({
  page: { data: null as unknown, loading: false, error: null as string | null, errorCode: null as string | null, errorEndpoint: null, errorMessage: null, requestId: null, lastFetchedAt: null, isValidating: false, reload: vi.fn() },
  mutate: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  connect: vi.fn(),
}))
// The videos' own read is given; this one is "which videos have voices" (CompareVoicesDialog.test.tsx).
vi.mock('../../lib/supabase', () => ({ apiFetch: async () => ({ ok: true, data: { picks: [] } }), apiFetchMutate: api.mutate }))
vi.mock('../../lib/toast', () => ({ useToast: () => api.toast }))

import { AppVideos } from './AppVideos'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const P = '1000000a-0000-4000-8000-000000000001'
const v = (id: string, over: Partial<AppVideo> = {}): AppVideo => ({
  id, title: 'Cheezu for Reels', app: 'Cheezu', format: 'tall', ref: 'cheezu/social-9x16', take: 1, source: 'lazycow',
  width: 1080, height: 1920, durationMs: 24000, bytes: 1000, createdAt: '2026-12-20T03:00:00.000Z', url: `https://files.test/${id}?token=t`, ...over,
})
const NEW = v('new', { take: 2, createdAt: '2026-12-22T03:00:00.000Z' })
const OLD = v('old')
const WIDE = v('wide', { title: 'Cheezu on YouTube', format: 'wide', ref: 'cheezu/youtube', width: 1920, height: 1080, durationMs: 65000, createdAt: '2026-12-21T03:00:00.000Z' })

let host: HTMLDivElement
let root: Root
let search: string

function Where() {
  search = useLocation().search
  return null
}
const show = (canEdit = true, at = '/releases?view=videos', canConnect = canEdit) =>
  act(async () => {
    root.render(
      <MemoryRouter initialEntries={[at]}>
        <AppVideos projectId={P} canEdit={canEdit} read={{ ...api.page } as never} connect={canConnect ? { start: api.connect, busy: false } : null} />
        <Where />
      </MemoryRouter>,
    )
  })
const player = () => host.querySelector<HTMLVideoElement>('[data-testid="app-video-player"]')!
const button = (text: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>('button, a')].find((b) => (typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? '')))!
const press = (text: string | RegExp) => act(async () => { button(text).click() })

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  Object.assign(api.page, { data: { videos: [NEW, WIDE, OLD] }, loading: false, error: null, errorCode: null })
  api.page.reload.mockReset()
  api.mutate.mockReset().mockResolvedValue({ ok: true, data: { removed: true } })
  api.toast.success.mockReset()
  api.toast.error.mockReset()
  api.connect.mockReset()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('App videos', () => {
  it('says what to do when there is none', async () => {
    api.page.data = { videos: [] }
    await show()
    expect(host.textContent).toContain('No app videos yet')
    await press('Connect Lazycow')
    expect(api.connect).toHaveBeenCalledTimes(1)
    expect(button(/Get Lazycow/).getAttribute('href')).toContain('github.com/kensaurus/lazycow-studio')
  })

  it('tells a member who can connect it, and gives a viewer nothing to press', async () => {
    api.page.data = { videos: [] }
    await show(true, undefined, false)
    expect(host.textContent).toContain('ask an owner or admin to connect Lazycow')
    await show(false)
    expect(host.textContent).toContain('No app videos yet')
    expect(host.querySelector('button')).toBeNull()
  })

  it('lists one entry per video, newest first, and plays the newest take', async () => {
    await show()
    const items = [...host.querySelectorAll('[data-testid="app-videos-list"] li')]
    expect(items.map((li) => li.querySelector('.line-clamp-2')!.textContent)).toEqual(['Cheezu for Reels', 'Cheezu on YouTube'])
    expect(items[0].textContent).toContain('2 takes')
    expect(items[0].querySelector('button')!.getAttribute('aria-current')).toBe('true')
    expect(player().getAttribute('src')).toBe(NEW.url)
    expect(host.textContent).toContain('Tall, for Reels, Shorts and TikTok')
    expect(button('Download').getAttribute('href')).toBe('https://files.test/new?token=t&download=Cheezu%20for%20Reels.mp4')
  })

  it('opens the video its address names, and says so when it is gone', async () => {
    await show(true, '/releases?view=videos&video=old')
    expect(player().getAttribute('src')).toBe(OLD.url)
    await act(async () => root.unmount())
    root = createRoot(host)
    await show(true, '/releases?view=videos&video=deleted')
    expect(host.textContent).toContain('That video is no longer here')
    expect(player().getAttribute('src')).toBe(NEW.url)
  })

  it('plays an earlier take from the same second, and another video from its start', async () => {
    await show()
    const clock = (time: number) => {
      Object.defineProperty(player(), 'readyState', { value: 4, configurable: true })
      Object.defineProperty(player(), 'duration', { value: 24, configurable: true })
      player().currentTime = time
      player().dispatchEvent(new Event('timeupdate'))
    }
    const load = () => act(async () => { player().currentTime = 0; player().dispatchEvent(new Event('loadedmetadata')) })
    await act(async () => clock(7.5))
    await press(/^Earlier/)
    expect(player().getAttribute('src')).toBe(OLD.url)
    expect(search).toBe('?view=videos&video=old')
    await load()
    expect(player().currentTime).toBe(7.5)
    await press(/Cheezu on YouTube/)
    await load()
    expect(player().getAttribute('src')).toBe(WIDE.url)
    expect(player().currentTime).toBe(0)
  })

  it('keeps the link that is playing when the list is read again', async () => {
    await show()
    api.page.data = { videos: [{ ...NEW, url: 'https://files.test/new?token=second' }, WIDE, OLD] }
    await show()
    expect(player().getAttribute('src')).toBe(NEW.url)
  })

  it('reads the list again when the person comes back to the tab', async () => {
    await show()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(api.page.reload).toHaveBeenCalledTimes(1)
  })

  it('offers Retry when a file does not load, with a fresh link', async () => {
    await show()
    await act(async () => { player().dispatchEvent(new Event('error')) })
    expect(host.textContent).toContain('This video did not load.')
    await press('Retry')
    expect(api.page.reload).toHaveBeenCalledTimes(1)
    api.page.data = { videos: [{ ...NEW, url: 'https://files.test/new?token=second' }, WIDE, OLD] }
    await show()
    expect(player().getAttribute('src')).toBe('https://files.test/new?token=second')
  })

  it('deletes after a confirm, then shows the take that is left', async () => {
    await show()
    await press('Delete')
    expect(api.mutate).not.toHaveBeenCalled()
    await press('Delete video')
    expect(api.mutate).toHaveBeenCalledWith(`/v1/admin/projects/${P}/videos/new`, { method: 'DELETE' })
    expect(player().getAttribute('src')).toBe(OLD.url)
    expect(api.toast.success).toHaveBeenCalled()
  })

  it('keeps the video and says why when the delete fails', async () => {
    api.mutate.mockResolvedValue({ ok: false, error: { code: 'DB_ERROR', message: 'The app videos could not be read or saved. Try again in a moment.' } })
    await show()
    await press('Delete')
    await press('Delete video')
    expect(api.toast.error).toHaveBeenCalledWith('The video was not deleted', 'The app videos could not be read or saved. Try again in a moment.')
    expect(player().getAttribute('src')).toBe(NEW.url)
  })

  it('lets a viewer play and download, not delete', async () => {
    await show(false)
    expect(player()).toBeTruthy()
    expect(button('Download')).toBeTruthy()
    expect(button('Delete')).toBeFalsy()
  })

  it('shows an error with Retry, a wait while loading, and a server that is not ready', async () => {
    Object.assign(api.page, { data: null, error: 'Could not reach the server', errorCode: 'NETWORK' })
    await show()
    await press(/Retry|Try again/)
    expect(api.page.reload).toHaveBeenCalled()
    Object.assign(api.page, { error: null, errorCode: null, loading: true })
    await show()
    expect(host.querySelector('[aria-label="Loading app videos"]')).toBeTruthy()
    Object.assign(api.page, { loading: false, error: 'x', errorCode: 'MIGRATION_PENDING' })
    await show()
    expect(host.textContent).toContain('App videos are not switched on yet')
    // Only the operator can apply an update; anyone else reads what they can do.
    expect(host.textContent).toContain('Ask whoever runs this server to update it.')
  })

  it('says when the app is full', async () => {
    api.page.data = { videos: Array.from({ length: 60 }, (_, i) => v(`n${i}`, { ref: `r${i}` })) }
    await show()
    expect(host.textContent).toContain('This app has 60 videos, the most it can keep.')
  })
})
