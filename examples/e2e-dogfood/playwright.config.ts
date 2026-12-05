import { defineConfig, devices } from '@playwright/test'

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
 */
export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false, // pipeline stages depend on each other
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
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
