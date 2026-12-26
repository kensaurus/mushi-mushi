// @vitest-environment jsdom
/** Team, Storage: one row per app with its count; a failed check is told once, with Check again; a failed read is no 0. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, failed: null as string | null, apiFetch: vi.fn(async () => ({ ok: true, data: { healthy: true, error: null, debug: [] } })), reload: vi.fn() }))
vi.mock('../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string) => ({
    data: path === mocks.failed ? null : (mocks.answers[path] ?? null), error: path === mocks.failed ? 'offline' : null, reload: mocks.reload, lastFetchedAt: null, isValidating: false, loading: false,
  }),
}))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: true, loading: false }) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => {} }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))

import { EMPTY_STORAGE_STATS } from '../components/storage/types'
import { StoragePage } from './StoragePage'

const saved = (over: object = {}) => ({
  project_id: 'p1', provider: 's3', bucket: 'shop-files', region: 'us-east-1', endpoint: null, path_prefix: 'mushi/', signed_url_ttl_secs: 3600, use_signed_urls: true,
  access_key_vault_ref: 'a', secret_key_vault_ref: 'b', service_account_vault_ref: null, kms_key_id: null, encryption_required: false,
  health_status: 'healthy', last_health_check_at: new Date().toISOString(), last_health_error: null, last_health_debug: null, ...over,
})
const answers = (setting: object) => ({
  '/v1/admin/storage': { settings: [setting] },
  '/v1/admin/projects': { projects: [{ id: 'p1', name: 'Shop', organization_role: 'owner', can_manage: true }, { id: 'p2', name: 'Blog', organization_role: 'owner', can_manage: true }] },
  '/v1/admin/storage/usage': { usage: [{ project_id: 'p1', object_count: 1204, last_write_at: new Date().toISOString() }, { project_id: 'p2', object_count: 0, last_write_at: null }] },
  '/v1/admin/storage/stats': { ...EMPTY_STORAGE_STATS, projectId: 'p1', projectName: 'Shop', activeProjectConfigured: true, activeProjectProvider: 's3', activeProjectHealthStatus: (setting as { health_status: string }).health_status, lastHealthCheckAt: new Date().toISOString() },
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mocks.failed = null
  mocks.answers = answers(saved())
  mocks.apiFetch.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const render = () => act(() => root.render(createElement(MemoryRouter, null, createElement(StoragePage))))
const app = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="storage-app-${id}"]`)!
const buttons = (text: string) => [...host.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text)

describe('StoragePage', () => {
  it('one row per app: where it stores, how many screenshots, its state', () => {
    render()
    expect(app('p1').textContent).toMatch(/Shop.*Working.*AWS S3, shop-files.*1,204 screenshots.*saved/)
    expect(app('p2').textContent).toMatch(/Blog.*Built-in.*Supabase Storage.*No screenshots yet/)
    expect(host.textContent).toContain('1,204 screenshots in all')
    expect(host.querySelector('[data-testid="storage-problems"]')).toBeNull()
  })

  it('a count that could not be read is said, and no app reads "No screenshots yet"', () => {
    mocks.failed = '/v1/admin/storage/usage'
    render()
    expect(host.textContent).toContain('Could not read how many screenshots each app has.')
    expect(host.textContent).not.toMatch(/No screenshots yet|in all/)
    expect(app('p1').textContent).toContain('AWS S3, shop-files')
  })

  it('a failed check is told once, with Check again as the next step', async () => {
    mocks.answers = answers(saved({ health_status: 'failing', last_health_error: 'Access denied by the bucket.' }))
    render()
    expect(host.textContent!.match(/Access denied by the bucket/g)).toHaveLength(1)
    expect(host.textContent).not.toContain('failed its last check')
    expect(buttons('Check again')).toHaveLength(1)
    act(() => app('p1').click())
    expect(host.textContent!.match(/Access denied by the bucket/g)).toHaveLength(1)
    await act(async () => buttons('Check again')[0]!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/storage/p1/health', { method: 'POST' })
  })
})
