/**
 * Smoke: the Cursor Cloud fix-agent settings on Integrations (key-only form, Test connection).
 */
import { test, expect } from './fixtures'
import { CORS_HEADERS, handlePreflight } from './admin-polish.helpers'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ADMIN_URL = process.env.MUSHI_ADMIN_URL ?? 'http://localhost:6464'
const PROJECT_ID = '67a6453c-375d-41d7-833a-b33471159442'
const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

function loadEnvFile(relPath: string): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const raw = readFileSync(resolve(REPO_ROOT, relPath), 'utf8')
    for (const line of raw.split('\n')) {
      const trimmed = line.replace(/\r$/, '').trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      out[trimmed.slice(0, eq)] = trimmed.slice(eq + 1).replace(/^["']|["']$/g, '')
    }
  } catch {
    /* optional */
  }
  return out
}

const rootEnv = loadEnvFile('.env.local')
const adminEnv = loadEnvFile('apps/admin/.env')
const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? adminEnv.VITE_SUPABASE_URL ?? ''
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY ?? adminEnv.VITE_SUPABASE_ANON_KEY ?? ''
const TEST_USER_EMAIL = process.env.TEST_USER_EMAIL ?? rootEnv.TEST_USER_EMAIL ?? ''
const TEST_USER_PASSWORD = process.env.TEST_USER_PASSWORD ?? rootEnv.TEST_USER_PASSWORD ?? ''

const ref = SUPABASE_URL.match(/https:\/\/([^.]+)\./)?.[1] ?? 'dxptnwrhwsqckaftyymj'
const storageKey = `sb-${ref}-auth-token`

async function setupSession(page: import('@playwright/test').Page, request: import('@playwright/test').APIRequestContext) {
  const res = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    data: { email: TEST_USER_EMAIL, password: TEST_USER_PASSWORD },
  })
  expect(res.ok()).toBeTruthy()
  const session = (await res.json()) as {
    access_token: string
    refresh_token: string
    expires_in: number
    expires_at?: number
    token_type: string
    user: Record<string, unknown>
  }
  await page.addInitScript(
    ({ key, sessionPayload, projectId }) => {
      const expiresAt =
        sessionPayload.expires_at ??
        Math.floor(Date.now() / 1000) + (sessionPayload.expires_in ?? 3600)
      window.localStorage.setItem(
        key,
        JSON.stringify({
          ...sessionPayload,
          expires_at: expiresAt,
        }),
      )
      window.localStorage.setItem('mushi:active_project_id', projectId)
    },
    { key: storageKey, sessionPayload: session, projectId: PROJECT_ID },
  )
}

test.describe('Cursor Cloud integration smoke', () => {
  test.skip(
    !SUPABASE_URL || !SUPABASE_ANON_KEY || !TEST_USER_EMAIL || !TEST_USER_PASSWORD,
    'Requires Supabase + test user env',
  )

  test.beforeEach(async ({ page, request }) => {
    await setupSession(page, request)
  })

  // Integrations is one list of tiles; a tile opens its settings dialog. The fix agent is the
  // "Cursor" tile (kind cursor_cloud); the Workspace ID field is gone (key only).
  test('Cursor settings: key-only form, and Test connection reports the result', async ({ page }) => {
    // The probe is a POST: stub it (the QA account stays read-only) and answer "ok".
    let probed = ''
    await page.route(/\/v1\/admin\/health\/integration\/[^/?]+$/, async (route) => {
      if (await handlePreflight(route)) return
      probed = new URL(route.request().url()).pathname.split('/').pop() ?? ''
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, data: { status: 'ok', latencyMs: 123 } }),
      })
    })

    await page.goto(`${ADMIN_URL}/integrations/config?tab=platform`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: /^Cursor: .+Open its settings\.$/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Cursor settings' })
    await expect(dialog).toBeVisible({ timeout: 20_000 })
    await expect(dialog.getByRole('heading', { name: 'Cursor Cloud' })).toBeVisible()
    await expect(dialog.getByText(/workspace id/i)).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Test connection' }).click()
    await expect.poll(() => probed, { timeout: 10_000 }).toBe('cursor_cloud')
    await expect(page.getByText(/is working/i).first()).toBeVisible({ timeout: 10_000 })

    // Edit shows the key field (crsr_…) and nothing about a workspace. Not saved.
    await dialog.getByRole('button', { name: 'Edit integration' }).click()
    await expect(dialog.getByPlaceholder(/crsr_/)).toBeVisible()
    await expect(dialog.getByText(/workspace id/i)).toHaveCount(0)
  })

  // The Reports row's "Send to Cursor agent" was replaced by the "Fix →" popover in eefd99a31
  // (May 2026 release); dispatch-preflight.spec.ts covers it.
})
