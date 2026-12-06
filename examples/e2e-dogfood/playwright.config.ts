import { readFileSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'
import { assertProdGuard } from './tests/prod-guard'

/**
 * Playwright config for the Mushi Mushi full-PDCA dogfood suite.
 *
 * Why it lives in examples/: the tests exercise the public SDK surface
 * (`@mushi-mushi/web` + `@mushi-mushi/web/test-utils`) the same way a
 * customer integration would, then validate the resulting admin console
 * behaviour. It's the closest thing to a "customer ships our SDK to prod"
 * test we can run in CI without a real tenant.
 *
 * Environment knobs:
 *   - MUSHI_DOGFOOD_URL (default http://localhost:3000)
 *       URL of the dogfood app (glot.it). Set to a preview URL in CI for
 *       deploy-verify mode; leave unset for local dev.
 *   - MUSHI_ADMIN_URL (default http://localhost:6464)
 *       Mushi Mushi admin console.
 *   - E2E_LIVE_GITHUB=1
 *       Unset = no GitHub interception; Act only checks that the attempt
 *       leaves `pending`. Set = assert a real GitHub PR URL (requires
 *       GITHUB_TOKEN + a sacrificial repo — see tests/README.md).
 *   - E2E_ALLOW_PROD=1
 *       Needed for any non-local target, and not enough on its own: the live
 *       /health must also say loadFreeze false and dbMemory 'ok'
 *       (tests/prod-guard.ts). Otherwise the config throws and no test starts.
 *   - E2E_LIVE_RPS / E2E_LIVE_BURST / E2E_LIVE_BUDGET
 *       Pacing of a live run (tests/live-guard.ts); the rate is capped at 0.7 a second.
 */

/** apps/admin/.env, which some specs fall back to for VITE_SUPABASE_URL. */
function adminEnv(): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const raw = readFileSync(new URL('../../apps/admin/.env', import.meta.url), 'utf8')
    for (const line of raw.split('\n')) {
      const t = line.replace(/\r$/, '').trim()
      const eq = t.indexOf('=')
      if (!t || t.startsWith('#') || eq <= 0) continue
      out[t.slice(0, eq)] = t.slice(eq + 1).replace(/^["']|["']$/g, '')
    }
  } catch {
    // No admin .env: nothing to fall back to.
  }
  return out
}

// Determinism T1: refuse production unless allowed AND the live backend says it is safe.
await assertProdGuard({ env: process.env, fallback: adminEnv() })

export default defineConfig({
  testDir: './tests',
  // Fresh request budget per run, and its summary at the end (tests/live-guard.ts).
  globalSetup: './tests/live-guard.setup.ts',
  timeout: 60_000,
  // CI paces live requests (tests/live-guard.ts), so data-driven parts of a page arrive later.
  expect: { timeout: process.env.CI ? 30_000 : 10_000 },
  fullyParallel: false, // pipeline stages depend on each other
  forbidOnly: !!process.env.CI,
  // No retries: against the live console a retry is more load, and the guard needs the real verdict.
  retries: 0,
  workers: 1,
  // CI: ci-reporter.ts prints results without page content (public Actions log, live data).
  reporter: process.env.CI
    ? [['./ci-reporter.ts']]
    : [
        ['list'],
        ['html', { open: 'never', outputFolder: 'playwright-report' }],
      ],
  use: {
    baseURL: process.env.MUSHI_DOGFOOD_URL ?? 'http://localhost:3000',
    // CI runs against the live console on a public repo: a trace holds the sign-in request and a
    // failure snapshot shows real project names, so CI keeps none of them (and uploads no report).
    trace: process.env.CI ? 'off' : 'retain-on-failure',
    screenshot: process.env.CI ? 'off' : 'only-on-failure',
    video: process.env.CI ? 'off' : 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // We intentionally do NOT declare `webServer` here — the suite assumes
  // the operator has `supabase start`, `pnpm --filter @mushi-mushi/admin
  // dev`, and the dogfood app already running. Spinning them all up from
  // Playwright makes CI fragile because dev-server cold-start times
  // (Next.js + Vite) balloon past the 60s timeout.
})
