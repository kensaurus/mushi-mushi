/**
 * @vitest-environment jsdom
 *
 * The activity log on a phone, for an owner and for a member (report 0dd17364): at 390 px the
 * Resource text was cut off at the right edge, so nobody could read which report a row was about.
 * Every row must now be readable without sideways scrolling, and its link must look like one.
 *
 * HOW: the page is rendered in jsdom, then the markup is loaded into headless Chromium with the
 * admin's own compiled Tailwind CSS and measured, as in PipelinePace.phone.browser.test.tsx.
 *
 * Runs only with MUSHI_ADMIN_BROWSER_TESTS=1 (it launches Chromium). CI runs it in the "Check
 * console page layout" step of ci.yml:
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/pages/AuditPage.phone.browser.test.tsx
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const TITLE = 'Checkout button does nothing after the second press on a slow connection'
const REPORT = '0dd17364-9811-40c8-b190-12ac548db78a'
const FIX = '84f3eba2-1111-4222-8333-444455556666'
const REPOSITORY = 'a-team-with-a-long-name/a-repository-with-an-even-longer-name'
const mocks = vi.hoisted(() => ({ canReadAudit: true, logs: [] as unknown[] }))

vi.mock('../lib/supabase', () => ({ RESOLVED_EXTERNAL_API_URL: '', apiFetch: vi.fn(), apiFetchRaw: vi.fn(), apiFetchMutate: vi.fn(), invalidateApiCache: vi.fn() }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => undefined }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const base = { data: null as unknown, reload: vi.fn(), lastFetchedAt: null, isValidating: false, loading: false, error: null, errorCode: null }
    if (path === '/v1/admin/audit/stats') return { ...base, data: { ...EMPTY_AUDIT_STATS, projectId: 'p1', projectName: 'Shop', canReadAudit: mocks.canReadAudit, auditLogEntitlement: true, totalEvents: 3 } }
    if (path?.startsWith('/v1/admin/audit?')) return { ...base, data: { logs: mocks.logs, count: mocks.logs.length } }
    return base
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../components/PagePosture', () => ({ PagePosture: () => null, POSTURE_PRIORITY: {} }))
vi.mock('../components/audit/AuditReadout', () => ({ AuditReadout: () => null }))

import { EMPTY_AUDIT_STATS } from '../components/audit/types'
import { AuditPage } from './AuditPage'

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'
/** The smallest common phone, the phone the console is checked at, and the last width before the table. */
const WIDTHS = [320, 390, 767]
/** Page side padding at phone widths (Layout's px-3). */
const PAD = 12

const entry = (id: string, extra: Record<string, unknown>) => ({
  id, project_id: 'p1', project_name: 'Shop', actor_id: 'u1', actor_email: 'someone.with.a.long.name@example.test', metadata: null, created_at: '2026-12-02T03:00:00Z', ...extra,
})
mocks.logs = [
  entry('a1', { action: 'report.triaged', resource_type: 'report', resource_id: REPORT, report_id: REPORT, report_title: TITLE }),
  entry('a2', { action: 'fix.merge', resource_type: 'fix_attempt', resource_id: FIX, metadata: { pr_number: 1284 }, report_id: REPORT, report_title: TITLE }),
  entry('a3', { action: 'settings.updated', resource_type: 'github_repo', resource_id: REPOSITORY }),
]

function renderMarkup(canReadAudit: boolean): string {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mocks.canReadAudit = canReadAudit
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(createElement(MemoryRouter, null, createElement(AuditPage))))
  const html = container.innerHTML
  act(() => root.unmount())
  container.remove()
  return html
}

async function compileAdminCss(): Promise<string> {
  const { createServer } = await import('vite')
  const { default: tailwindcss } = await import('@tailwindcss/vite')
  const { resolve } = await import('node:path')
  const server = await createServer({
    configFile: false,
    root: resolve(__dirname, '../..'),
    plugins: [tailwindcss()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })
  try {
    const mod = (await server.ssrLoadModule('/src/index.css?inline')) as { default: string }
    return mod.default
  } finally {
    await server.close()
  }
}

/** Every link and label naming a row's resource that is on screen: is all of its text inside the page column? */
function readRows() {
  const right = document.querySelector('main')!.getBoundingClientRect().right - parseFloat(getComputedStyle(document.querySelector('main')!).paddingRight)
  const named = [...document.querySelectorAll<HTMLElement>('main [title]')].filter((el) => /^(Report|Fix|Repository) · /.test(el.textContent ?? '') && el.getClientRects().length > 0)
  return {
    pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    rows: named.map((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      let boxRight = right
      for (let up: HTMLElement | null = el; up && up.tagName !== 'MAIN'; up = up.parentElement) {
        if (getComputedStyle(up).overflowX !== 'visible') boxRight = Math.min(boxRight, up.getBoundingClientRect().right)
      }
      return {
        text: el.textContent ?? '',
        cutBy: Math.max(0, Math.round(range.getBoundingClientRect().right - boxRight)),
        underlined: el.tagName !== 'A' || getComputedStyle(el).textDecorationLine.includes('underline'),
      }
    }),
  }
}

describe.skipIf(!enabled)('Activity log rows on a phone (real browser)', () => {
  let browser: Browser
  let css = ''

  beforeAll(async () => {
    css = await compileAdminCss()
    const { chromium } = await import('playwright')
    const channel = process.env.MUSHI_ADMIN_BROWSER_CHANNEL
    browser = await chromium.launch(channel ? { channel } : {})
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  it.each(['owner', 'member'].flatMap((role) => WIDTHS.map((width) => [role, width] as const)))('%s at %i px reads every row whole', async (role, width) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    try {
      await page.setContent(
        `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head>` +
          `<body style="margin:0"><main style="padding:0 ${PAD}px">${renderMarkup(role === 'owner')}</main></body></html>`,
      )
      const m = await page.evaluate(readRows)
      expect(m.pageScroll).toBe(0)
      expect(m.rows.map((r) => r.text)).toEqual([`Report · ${TITLE}`, `Fix · PR #1284 · ${TITLE}`, `Repository · ${REPOSITORY}`])
      expect(m.rows.filter((r) => r.cutBy > 0 || !r.underlined)).toEqual([])
    } finally {
      await page.close()
    }
  }, 30_000)
})
