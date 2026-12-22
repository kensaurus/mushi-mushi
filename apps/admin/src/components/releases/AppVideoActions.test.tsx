// @vitest-environment jsdom
/** Connect Lazycow (one code, shown once, copied) and Add a video file. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ connect: vi.fn(), upload: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../lib/lazycowConnect', () => ({ connectLazycow: api.connect, LAZYCOW_KEY_LABEL: 'Lazycow videos' }))
vi.mock('../../lib/appVideoUpload', () => ({ uploadAppVideo: api.upload }))
vi.mock('../../lib/toast', () => ({ useToast: () => api.toast }))

import { AddVideoButton, useConnectLazycow } from './AppVideoActions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const added = vi.fn()
const clipboard = vi.fn()

function View() {
  const lazycow = useConnectLazycow('p1', 'Cheezu')
  return (
    <>
      <button type="button" onClick={lazycow.connect}>Connect</button>
      <AddVideoButton projectId="p1" appName="Cheezu" onAdded={added} />
      {lazycow.dialog}
    </>
  )
}
const button = (text: string) => [...document.querySelectorAll<HTMLElement>('button, a')].find((b) => b.textContent?.trim() === text)!
const press = (text: string) => act(async () => { button(text).click() })
const code = () => document.querySelector<HTMLElement>('[data-testid="lazycow-code"]')

beforeEach(async () => {
  for (const f of [api.connect, api.upload, api.toast.success, api.toast.error, added, clipboard]) f.mockReset()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: clipboard }, configurable: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<MemoryRouter><View /></MemoryRouter>))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('Connect Lazycow', () => {
  it('shows the code once, copies it, and forgets it when done', async () => {
    api.connect.mockResolvedValue('mushi1.abc')
    clipboard.mockResolvedValue(undefined)
    await press('Connect')
    expect(api.connect).toHaveBeenCalledWith('p1', 'Cheezu')
    expect(code()!.textContent).toBe('mushi1.abc')
    // Kept out of the console's own bug-report screenshots.
    expect(code()!.closest('[data-auth-token]')).toBeTruthy()
    expect(document.body.textContent).toContain("In Lazycow, open the app's video, press Send to Mushi and paste this code. It is shown once.")
    expect(document.body.textContent).toContain('"Lazycow videos"')
    await press('Copy code')
    expect(clipboard).toHaveBeenCalledWith('mushi1.abc')
    expect(button('Copied')).toBeTruthy()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(code()).toBeTruthy()
    await press('Done')
    await vi.waitFor(() => expect(code()).toBeNull())
  })

  it('selects the code when the browser will not copy', async () => {
    api.connect.mockResolvedValue('mushi1.abc')
    clipboard.mockRejectedValue(new Error('denied'))
    await press('Connect')
    await press('Copy code')
    expect(api.toast.error).toHaveBeenCalledWith('The code was not copied', expect.stringContaining('Ctrl+C'))
    expect(window.getSelection()!.toString()).toBe('mushi1.abc')
  })

  it('says why when no key was made', async () => {
    api.connect.mockRejectedValue(new Error('Only an owner or admin can make keys.'))
    await press('Connect')
    expect(code()).toBeNull()
    expect(api.toast.error).toHaveBeenCalledWith('Lazycow is not connected', 'Only an owner or admin can make keys.')
  })
})

describe('Add a video file', () => {
  const pick = (file: File) =>
    act(async () => {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })

  it('says the limits, sends the chosen file, closes and shows it', async () => {
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' })
    api.upload.mockResolvedValue({ video: { id: 'v1', title: 'a' }, already: false })
    await press('Add a video file')
    expect(document.body.textContent).toContain('An MP4, up to 100 MB and 2 minutes long.')
    await pick(file)
    expect(api.upload).toHaveBeenCalledWith('p1', 'Cheezu', file)
    expect(added).toHaveBeenCalledWith('v1')
    expect(api.toast.success).toHaveBeenCalledWith('Video added', 'a')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  })

  it('says why in the dialog when it was not added, so another file can be chosen', async () => {
    api.upload.mockRejectedValue(new Error('Choose an MP4 file.'))
    await press('Add a video file')
    await pick(new File(['x'], 'a.mov'))
    expect(added).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Choose an MP4 file.')
    expect(button('Choose a file')).toBeTruthy()
  })
})
