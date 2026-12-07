/**
 * Shared helpers for the console specs.
 *
 * Sign-in: `loginToAdmin()` / `seedConsoleSession()` sign the QA account in
 * over Supabase's REST token endpoint and put the session in localStorage
 * before the app boots, the same storage the console's own sign-in writes.
 * No spec types the password into the page: a failure snapshot of the
 * login form would otherwise carry the password into test artifacts.
 * The login form itself is covered by `admin-oauth-signin.spec.ts`.
 *
 * Required env:
 *   - MUSHI_ADMIN_URL                        (default http://localhost:6464)
 *   - VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
 *   - TEST_USER_EMAIL, TEST_USER_PASSWORD    (or MUSHI_ADMIN_EMAIL / _PASSWORD)
 *   - MUSHI_E2E_PROJECT_ID                   (optional; the project specs open)
 *
 * If a credential is missing, `shouldSkipAdminUi()` returns the reason and
 * the spec is marked skipped, not failed.
 */

import { readFileSync } from 'node:fs'
import type { APIRequestContext, Page, Route } from '@playwright/test'
import { takeToken } from './live-guard'

export const ADMIN_URL = (process.env.MUSHI_ADMIN_URL ?? 'http://localhost:6464').replace(/\/$/, '')

/**
 * CORS headers the admin API would normally send. Stubbed responses must
 * include these because the admin runs on `localhost:6464` and the API
 * lives on `*.supabase.co`, so every mocked request is cross-origin.
 * Without the headers, Chromium aborts the fetch and the UI shows
 * "Failed to load BYOK status: Request failed".
 */
export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, apikey, x-client-info',
  'access-control-max-age': '86400',
}

/**
 * Fulfill an OPTIONS preflight with a 204 so the browser lets the real
 * request through. Use inside a `page.route()` handler before any
 * method-specific branching.
 */
export async function handlePreflight(route: Route): Promise<boolean> {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: CORS_HEADERS, body: '' })
    return true
  }
  return false
}
const ADMIN_EMAIL =
  process.env.MUSHI_ADMIN_EMAIL ?? process.env.TEST_USER_EMAIL ?? ''
const ADMIN_PASSWORD =
  process.env.MUSHI_ADMIN_PASSWORD ?? process.env.TEST_USER_PASSWORD ?? ''
const SUPABASE_URL = (process.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '')
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY ?? ''
/** The project the specs open. Override with MUSHI_E2E_PROJECT_ID. */
export const E2E_PROJECT_ID = process.env.MUSHI_E2E_PROJECT_ID || '67a6453c-375d-41d7-833a-b33471159442'

function adminDotEnv(): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const raw = readFileSync(new URL('../../../apps/admin/.env', import.meta.url), 'utf8')
    for (const line of raw.split('\n')) {
      const t = line.replace(/\r$/, '').trim()
      const eq = t.indexOf('=')
      if (!t || t.startsWith('#') || eq <= 0) continue
      out[t.slice(0, eq)] = t.slice(eq + 1).replace(/^["']|["']$/g, '')
    }
  } catch {
    // No admin .env: the shell env is the only source.
  }
  return out
}

/** True when the console build is configured to dogfood the bug widget. */
export function mushiSelfConfigured(): boolean {
  const file = adminDotEnv()
  const id = process.env.VITE_MUSHI_SELF_PROJECT_ID || file.VITE_MUSHI_SELF_PROJECT_ID
  const key = process.env.VITE_MUSHI_SELF_API_KEY || file.VITE_MUSHI_SELF_API_KEY
  return Boolean(id && key)
}

/** Single reason string fed to `test.skip()` so operators know what to set. */
export function shouldSkipAdminUi(): string | null {
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
    return 'TEST_USER_EMAIL + TEST_USER_PASSWORD (or MUSHI_ADMIN_*) required to sign in to the console'
  }
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return 'VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY required to sign in to the console'
  }
  return null
}

interface ConsoleSession {
  access_token: string
  refresh_token: string
  expires_in: number
  expires_at?: number
  token_type: string
  user: { id: string } & Record<string, unknown>
}

let cachedSession: { at: number; session: ConsoleSession } | null = null

/**
 * Sign the QA account in over REST. One token serves the whole worker for
 * 10 minutes, so a 300-test run does not hit Supabase's sign-in rate limit.
 */
async function fetchConsoleSession(request: APIRequestContext): Promise<ConsoleSession> {
  if (cachedSession && Date.now() - cachedSession.at < 10 * 60_000) return cachedSession.session
  await takeToken()
  const res = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  })
  if (!res.ok()) throw new Error(`QA sign-in failed: HTTP ${res.status()}`)
  const session = (await res.json()) as ConsoleSession
  cachedSession = { at: Date.now(), session }
  return session
}

/**
 * Put a signed-in session (and the active project) in localStorage before
 * any page script runs. `extra` adds more localStorage keys.
 */
export async function seedConsoleSession(
  page: Page,
  options: { projectId?: string | null; extra?: Record<string, string> } = {},
): Promise<ConsoleSession> {
  const session = await fetchConsoleSession(page.request)
  const ref = SUPABASE_URL.match(/^https?:\/\/([^.]+)\./)?.[1] ?? 'local'
  await page.addInitScript(
    ({ key, value, projectId, extra }) => {
      window.localStorage.setItem(key, value)
      if (projectId) window.localStorage.setItem('mushi:active_project_id', projectId)
      for (const [k, v] of Object.entries(extra)) window.localStorage.setItem(k, v)
    },
    {
      key: `sb-${ref}-auth-token`,
      value: JSON.stringify({
        ...session,
        expires_at: session.expires_at ?? Math.floor(Date.now() / 1000) + (session.expires_in ?? 3600),
      }),
      projectId: options.projectId === undefined ? E2E_PROJECT_ID : options.projectId,
      extra: options.extra ?? {},
    },
  )
  return session
}

/** Sign in (session injection, see the file header) and open the console. */
export async function loginToAdmin(page: Page): Promise<void> {
  await seedConsoleSession(page)
  await page.goto(`${ADMIN_URL}/dashboard`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('navigation', { name: 'Main navigation' }).waitFor({ state: 'visible', timeout: 20_000 })
}

/**
 * Wait for the page to settle past its initial loading skeleton. We
 * match both `data-loading-skeleton` and `role="status"` because
 * `PanelSkeleton`, `TableSkeleton`, and `DetailSkeleton` all carry
 * slightly different semantics.
 */
export async function waitForNoSkeleton(page: Page, timeoutMs = 15_000): Promise<void> {
  await page.waitForFunction(
    () => document.querySelectorAll('[data-loading-skeleton], [data-skeleton]').length === 0,
    undefined,
    { timeout: timeoutMs },
  )
}
