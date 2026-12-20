/**
 * @vitest-environment jsdom
 *
 * Another site can post a file to the console's share address, and the page
 * cannot tell: a shared recording is uploaded only when the person presses Send.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const upload = vi.hoisted(() => vi.fn(async () => ({ ok: false, code: 'X', message: 'x' })))
const file = new File(['abc'], 'memo.m4a', { type: 'audio/mp4' })
vi.mock('../lib/voiceIntake', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), uploadAndSubmitVoice: upload }))
vi.mock('../lib/pwa', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), takeSharedAudio: async () => file }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => '11111111-1111-4111-8111-111111111111' }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: { project_name: 'App' } }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.includes('settings') ? { voice_intake_enabled: true } : { sessions: [] }, loading: false, error: null, reload: () => {}, lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => {} }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/voice/PushNotifyCard', () => ({ PushNotifyCard: () => null }))

import { ToastProvider } from '../lib/toast'
import { VoicePage } from './VoicePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it('shows the shared file and uploads it only after Send', async () => {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/voice?shared=1'] }, createElement(ToastProvider, null, createElement(VoicePage))))
    await new Promise((r) => setTimeout(r, 20))
  })
  const shared = host.querySelector('[data-testid="voice-shared-file"]')!
  expect(shared.textContent).toContain('memo.m4a')
  expect(upload).not.toHaveBeenCalled()
  await act(async () => shared.querySelector('button')!.click())
  expect(upload).toHaveBeenCalledWith(file, expect.any(Function))
})
