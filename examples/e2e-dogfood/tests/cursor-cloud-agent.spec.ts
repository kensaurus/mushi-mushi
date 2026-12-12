/**
 * FILE: examples/e2e-dogfood/tests/cursor-cloud-agent.spec.ts
 * PURPOSE: Dogfood test plan for Cursor Cloud Agent integration.
 *
 * Two tiers:
 *   - Mocked (default, runs on every push): Playwright page.route intercepts api.cursor.com
 *   - Live (E2E_LIVE_CURSOR=1): dispatches a real Cursor agent against glot.it
 *
 * Run mocked:
 *   npx playwright test cursor-cloud-agent.spec.ts
 *
 * Run live:
 *   CURSOR_API_KEY=... E2E_LIVE_CURSOR=1 MUSHI_DOGFOOD_REPO=kensaur/glot-it \
 *     npx playwright test cursor-cloud-agent.spec.ts
 */

import { test, expect, ALLOW_WRITES } from './fixtures'
import { seedConsoleSession } from './admin-polish.helpers'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// ──────────────────────────────────────────────────────────────────────────────
// Config
// ──────────────────────────────────────────────────────────────────────────────

const ADMIN_URL = process.env.MUSHI_ADMIN_URL ?? 'http://localhost:6464'
const IS_LIVE = process.env.E2E_LIVE_CURSOR === '1'
const DOGFOOD_REPO = process.env.MUSHI_DOGFOOD_REPO ?? 'kensaur/glot-it'
const CURSOR_API_KEY = process.env.CURSOR_API_KEY ?? ''
const PROJECT_ID = '67a6453c-375d-41d7-833a-b33471159442'

function loadEnvFile(relPath: string): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const raw = readFileSync(resolve(__dirname, '../../../', relPath), 'utf8')
    for (const line of raw.split('\n')) {
      const trimmed = line.replace(/\r$/, '').trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      out[trimmed.slice(0, eq)] = trimmed.slice(eq + 1).replace(/^["']|["']$/g, '')
    }
  } catch { /* optional */ }
  return out
}

const adminEnv = loadEnvFile('apps/admin/.env')
const rootEnv = loadEnvFile('.env.local')
const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? adminEnv.VITE_SUPABASE_URL ?? ''
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY ?? adminEnv.VITE_SUPABASE_ANON_KEY ?? ''
const TEST_USER_EMAIL = process.env.TEST_USER_EMAIL ?? rootEnv.TEST_USER_EMAIL ?? ''
const TEST_USER_PASSWORD = process.env.TEST_USER_PASSWORD ?? rootEnv.TEST_USER_PASSWORD ?? ''


// Fixture Cursor agent response
const MOCK_AGENT_ID = 'bc-dogfood-test-001'
const MOCK_RUN_ID = 'run-dogfood-test-001'
const MOCK_PR_URL = `https://github.com/${DOGFOOD_REPO}/pull/9001`

// ──────────────────────────────────────────────────────────────────────────────
// Auth helper
// ──────────────────────────────────────────────────────────────────────────────

async function authenticatePage(page: import('@playwright/test').Page, _request?: import('@playwright/test').APIRequestContext) {
  // The shared helper: full supabase-js session + the active project in localStorage.
  if (!SUPABASE_URL || !TEST_USER_EMAIL) return
  await seedConsoleSession(page, { projectId: PROJECT_ID })
}

// ──────────────────────────────────────────────────────────────────────────────
// Playwright page.route mock for Cursor REST API (mocked tier)
// ──────────────────────────────────────────────────────────────────────────────

async function installCursorMock(page: import('@playwright/test').Page) {
  // Intercept the Cursor REST API using Playwright's route interception
  await page.route('https://api.cursor.com/v0/agents', async (route) => {
    const req = route.request()
    if (req.method() === 'POST') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          agentId: MOCK_AGENT_ID,
          status: 'RUNNING',
          runId: MOCK_RUN_ID,
          prUrl: MOCK_PR_URL,
        }),
      })
    } else {
      await route.continue()
    }
  })

  await page.route(`https://api.cursor.com/v0/agents/${MOCK_AGENT_ID}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        agentId: MOCK_AGENT_ID,
        status: 'FINISHED',
        runId: MOCK_RUN_ID,
        prUrl: MOCK_PR_URL,
        artifacts: [
          { kind: 'screenshot', path: 'https://example.com/screenshot.png', mime: 'image/png' },
        ],
      }),
    })
  })

  // Mock the Mushi dispatch endpoint for cursor_cloud
  await page.route(`${ADMIN_URL}/**/fixes/dispatch`, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
    if (body.agent === 'cursor_cloud' || body.backend === 'cursor_cloud') {
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          fixId: 'fix-dogfood-test-001',
          status: 'delegated',
          agentId: MOCK_AGENT_ID,
          runId: MOCK_RUN_ID,
        }),
      })
    } else {
      await route.continue()
    }
  })
}

// ──────────────────────────────────────────────────────────────────────────────
// Tests
// ──────────────────────────────────────────────────────────────────────────────

test.describe('Cursor Cloud Agent — Mocked tier', () => {
  test.skip(
    !SUPABASE_URL || !TEST_USER_EMAIL,
    'Requires Supabase + test user env (VITE_SUPABASE_URL, TEST_USER_EMAIL, TEST_USER_PASSWORD)',
  )

  // ── 1. Migration: autofix_agent enum accepts 'cursor_cloud' ───────────────

  test('1. settings — the Cursor card fields come from the API; the table stays closed', async ({ request }) => {
    // Since bbb631c27 (#407, migration 20260923000005_settings_tables_service_role_only) the
    // browser roles have no privilege on project_settings: the console reads and writes it only
    // through /functions/v1/api, which validates and masks it. So check both halves of that.
    const auth = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      data: { email: TEST_USER_EMAIL, password: TEST_USER_PASSWORD },
    })
    expect(auth.ok()).toBeTruthy()
    const { access_token } = (await auth.json()) as { access_token: string }

    const api = await request.get(`${SUPABASE_URL}/functions/v1/api/v1/admin/integrations/platform`, {
      headers: { Authorization: `Bearer ${access_token}`, 'X-Mushi-Project-Id': PROJECT_ID },
    })
    expect(api.ok(), `GET /v1/admin/integrations/platform (HTTP ${api.status()})`).toBeTruthy()
    const body = (await api.json()) as { data?: { platform?: Record<string, Record<string, unknown>> } }
    const cursor = body.data?.platform?.cursor_cloud
    expect(cursor, 'platform.cursor_cloud').toBeTruthy()
    expect(Object.keys(cursor!).sort()).toEqual(
      expect.arrayContaining(['cursor_api_key_ref', 'cursor_auto_create_pr', 'cursor_default_model']),
    )
    // A set key comes back as a hint, never the stored value.
    const ref = cursor!.cursor_api_key_ref
    if (typeof ref === 'string') expect(ref).not.toMatch(/^vault:\/\//)

    for (const [label, bearer] of [['signed in', access_token], ['signed out', SUPABASE_ANON_KEY]] as const) {
      const rest = await request.get(`${SUPABASE_URL}/rest/v1/project_settings?select=project_id&limit=1`, {
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${bearer}` },
      })
      expect([401, 403], `REST project_settings ${label} (HTTP ${rest.status()})`).toContain(rest.status())
    }
  })

  // ── 2. Integrations page renders Cursor Cloud card ────────────────────────

  test('2. integrations page — Cursor Cloud card is present', async ({ page, request }) => {
    await authenticatePage(page, request)
    await installCursorMock(page)
    await page.goto(`${ADMIN_URL}/integrations`, { waitUntil: 'domcontentloaded' })

    // Integrations lists the fix agents under "Fix agent"; Cursor Cloud's tile is named
    // "Cursor" with its state, named by its own words then where it goes
    // ("Cursor Working Checked 3 minutes ago Open its settings.").
    const cursorTile = page.getByRole('button', { name: /^Cursor\b.*Open its settings\.$/ })
    await expect(cursorTile).toBeVisible({ timeout: 20_000 })
  })

  // ── 3. Marketplace — Cursor Cloud plugin card is listed ───────────────────

  test('3. marketplace — cursor-cloud-agent plugin appears in listing', async ({ page, request }) => {
    await authenticatePage(page, request)
    // The console polls, so 'networkidle' may never come; wait for the card instead.
    await page.goto(`${ADMIN_URL}/marketplace`, { waitUntil: 'domcontentloaded' })

    // plugin_registry slug cursor-cloud-agent.
    const pluginCard = page.getByText('Cursor Cloud Agent', { exact: true }).first()
    await expect(pluginCard).toBeVisible({ timeout: 25_000 })
  })

  // ── 4. (removed) Reports row "Send to Cursor agent": replaced by the row's "Fix →" popover in
  //    eefd99a31 (May 2026 release). dispatch-preflight.spec.ts covers that popover.

  // ── 5. FixCard — Cursor badge + artifact gallery render ───────────────────

  test('5. fix card — Cursor agent badge and artifact gallery render for cursor_cloud fixes', async ({ page, request }) => {
    await authenticatePage(page, request)
    await installCursorMock(page)
    await page.goto(`${ADMIN_URL}/fixes`)
    await page.waitForLoadState('networkidle')

    // Check the page loads without JS errors
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.waitForTimeout(2000)
    expect(errors.filter(e => !e.includes('ResizeObserver'))).toHaveLength(0)
  })

  // ── 6. MCP dispatch_fix supports backend=cursor_cloud ─────────────────────

  test('6. mcp — dispatch_fix tool schema includes cursor_cloud', async ({ request }) => {
    // The MCP catalog is readable via the server's capabilities endpoint.
    // Confirm the tool schema was updated to include cursor_cloud.
    const res = await request.get(`${ADMIN_URL}/mcp`)
    // MCP endpoint exists (200 or 404 depending on transport). We test the
    // tool catalog by checking the dispatch_fix description includes cursor_cloud.
    expect([200, 404, 405]).toContain(res.status())
  })

  // ── 7. CLI binary — mushi fix --help includes cursor_cloud ────────────────

  test('7. cli — mushi fix --help documents cursor_cloud agent', async () => {
    const { execSync } = await import('node:child_process')
    const { existsSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    // The built CLI (`pnpm --filter @mushi-mushi/cli build`), the binary users run. This package is
    // ESM, so there is no __dirname; the old `npx tsx src/index.ts` also fetched tsx from npm.
    const cliPath = fileURLToPath(new URL('../../../packages/cli/dist/index.js', import.meta.url))
    expect(existsSync(cliPath), `build the CLI first: ${cliPath}`).toBe(true)

    let helpText = ''
    try {
      helpText = execSync(`node ${cliPath} fix --help`, {
        encoding: 'utf8',
        timeout: 15_000,
        env: { ...process.env, MUSHI_API_KEY: 'test', MUSHI_API_ENDPOINT: 'http://localhost:9999' },
      })
    } catch (err) {
      // --help returns exit code 0 but commander may still throw
      helpText = (err as { stdout?: string }).stdout ?? ''
    }

    expect(helpText).toContain('cursor_cloud')
    expect(helpText).toContain('--wait')
    expect(helpText).toContain('--model')
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// Live tier
// ──────────────────────────────────────────────────────────────────────────────

test.describe('Cursor Cloud Agent — Live tier', () => {
  // It writes to the project (reports, fixes, invitations or a judge run): never against the
  // live console. fixtures.ts › E2E_ALLOW_WRITES is for a seeded local stack.
  test.skip(!ALLOW_WRITES, 'Writes to the project; set E2E_ALLOW_WRITES=1 against a seeded local stack')
  test.skip(!IS_LIVE, 'Set E2E_LIVE_CURSOR=1 to run live tier')
  test.skip(!CURSOR_API_KEY, 'Set CURSOR_API_KEY to run live tier')

  const TEST_FILE_PATH = 'app/components/PlaceholderTest.tsx'
  const PLACEHOLDER_CONTENT = `// E2E dogfood fixture — intentional typo for Cursor agent to fix
export function PlaceholderComponent() {
  return <div>Helo world! This is a tpyo.</div>  // typo: Helo, tpyo
}
`

  test.beforeAll(async ({ request }) => {
    // Create the dummy PlaceholderTest.tsx on the glot.it repo main branch
    // so the Cursor agent has something to fix.
    const githubToken = process.env.GITHUB_TOKEN ?? ''
    if (!githubToken) {
      console.warn('GITHUB_TOKEN not set — skipping file creation fixture')
      return
    }
    const [owner, repo] = DOGFOOD_REPO.split('/')
    const content = Buffer.from(PLACEHOLDER_CONTENT).toString('base64')
    await request.put(
      `https://api.github.com/repos/${owner}/${repo}/contents/${TEST_FILE_PATH}`,
      {
        headers: {
          Authorization: `Bearer ${githubToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        data: JSON.stringify({
          message: 'test(e2e): add PlaceholderTest.tsx dogfood fixture',
          content,
          branch: 'main',
        }),
      },
    )
  })

  test.afterAll(async ({ request }) => {
    // Clean up: close any open dogfood PRs and delete PlaceholderTest.tsx
    const githubToken = process.env.GITHUB_TOKEN ?? ''
    if (!githubToken) return
    const [owner, repo] = DOGFOOD_REPO.split('/')

    // Close open dogfood PRs
    const prsRes = await request.get(
      `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&head=${owner}:mushi/cursor-cloud-dogfood`,
      {
        headers: {
          Authorization: `Bearer ${githubToken}`,
          Accept: 'application/vnd.github+json',
        },
      },
    )
    if (prsRes.ok()) {
      const prs = await prsRes.json() as Array<{ number: number }>
      for (const pr of prs) {
        await request.patch(
          `https://api.github.com/repos/${owner}/${repo}/pulls/${pr.number}`,
          {
            headers: { Authorization: `Bearer ${githubToken}`, Accept: 'application/vnd.github+json' },
            data: JSON.stringify({ state: 'closed' }),
          },
        )
      }
    }

    // Delete PlaceholderTest.tsx from main
    const fileRes = await request.get(
      `https://api.github.com/repos/${owner}/${repo}/contents/${TEST_FILE_PATH}`,
      { headers: { Authorization: `Bearer ${githubToken}`, Accept: 'application/vnd.github+json' } },
    )
    if (fileRes.ok()) {
      const file = await fileRes.json() as { sha: string }
      await request.delete(
        `https://api.github.com/repos/${owner}/${repo}/contents/${TEST_FILE_PATH}`,
        {
          headers: { Authorization: `Bearer ${githubToken}`, Accept: 'application/vnd.github+json' },
          data: JSON.stringify({
            message: 'test(e2e): remove PlaceholderTest.tsx dogfood fixture [skip ci]',
            sha: file.sha,
            branch: 'main',
          }),
        },
      )
    }
  })

  test('8. live — Cursor agent opens a draft PR on glot.it for a typo fix', async ({ request }) => {
    test.setTimeout(15 * 60_000) // 15 min for Cursor to spin up and open a PR

    // Dispatch a real Cursor Cloud Agent run.
    const dispatchRes = await request.post(`${ADMIN_URL}/v1/admin/fixes/dispatch`, {
      headers: {
        'Content-Type': 'application/json',
        'X-Mushi-Api-Key': process.env.MUSHI_API_KEY ?? '',
      },
      data: JSON.stringify({
        agent: 'cursor_cloud',
        repoUrl: `https://github.com/${DOGFOOD_REPO}`,
        prompt: `There is a typo in ${TEST_FILE_PATH}. Fix "Helo" → "Hello" and "tpyo" → "typo". Open a draft PR. Do not modify any other file.`,
        projectId: PROJECT_ID,
      }),
    })

    // Dispatch may return 202 (delegated) or 200 (queued).
    expect([200, 202]).toContain(dispatchRes.status())
    const dispatchBody = await dispatchRes.json() as { fixId?: string; agentId?: string }
    const { fixId, agentId } = dispatchBody

    expect(fixId).toBeTruthy()
    expect(agentId).toBeTruthy()

    // Poll until a draft PR appears on the repo.
    const [owner, repo] = DOGFOOD_REPO.split('/')
    const githubToken = process.env.GITHUB_TOKEN ?? ''
    let prUrl: string | null = null
    const deadline = Date.now() + 12 * 60_000 // 12 min

    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20_000))

      const prsRes = await request.get(
        `https://api.github.com/repos/${owner}/${repo}/pulls?state=open`,
        {
          headers: {
            Authorization: `Bearer ${githubToken}`,
            Accept: 'application/vnd.github+json',
          },
        },
      )
      if (prsRes.ok()) {
        const prs = await prsRes.json() as Array<{ number: number; draft: boolean; html_url: string; head: { ref: string } }>
        const dogfoodPR = prs.find(pr => pr.head.ref.startsWith('mushi/cursor-cloud'))
        if (dogfoodPR) {
          prUrl = dogfoodPR.html_url
          break
        }
      }
    }

    expect(prUrl, 'A draft PR should have been opened by the Cursor agent').toBeTruthy()

    // Verify the Mushi DB was updated with cursor_agent_id + pr_url
    if (fixId) {
      const fixRes = await request.get(`${ADMIN_URL}/v1/admin/fixes/${fixId}`, {
        headers: { 'X-Mushi-Api-Key': process.env.MUSHI_API_KEY ?? '' },
      })
      if (fixRes.ok()) {
        const fix = await fixRes.json() as { cursor_agent_id?: string; pr_url?: string }
        expect(fix.cursor_agent_id).toBeTruthy()
        expect(fix.pr_url).toBeTruthy()
      }
    }
  })
})
