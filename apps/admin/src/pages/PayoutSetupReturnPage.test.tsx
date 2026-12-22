/**
 * Stripe Connect sends an app's end user back to the console's address after payout setup
 * (server api/routes/rewards.ts payoutOnboardingUrls). Completion review 2026-12-14: neither path
 * had a route, so they landed on Not found (or the console's sign-in). Both are public pages now,
 * outside the signed-in console.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PAYOUT_SETUP_COPY, PAYOUT_SETUP_PATHS } from '../lib/payoutSetupReturn'
import { PayoutSetupReturnPage } from './PayoutSetupReturnPage'

const APP = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8')
const REWARDS_ROUTES = readFileSync(resolve(__dirname, '../../../../packages/server/supabase/functions/api/routes/rewards.ts'), 'utf8')

describe('payout setup return pages', () => {
  it('has a public route for each path, before the signed-in console', () => {
    const console = APP.indexOf('path="/*"')
    expect(console).toBeGreaterThan(0)
    for (const key of ['done', 'expired'] as const) {
      const route = APP.indexOf(`path={PAYOUT_SETUP_PATHS.${key}}`)
      expect(route, key).toBeGreaterThan(0)
      expect(route, key).toBeLessThan(console)
      expect(APP.slice(route, route + 200)).toContain(`<PayoutSetupReturnPage state="${key}" />`)
    }
  })

  it('uses the paths the server gives Stripe', () => {
    expect(REWARDS_ROUTES).toContain(`returnUrl: \`\${base}${PAYOUT_SETUP_PATHS.done}\``)
    expect(REWARDS_ROUTES).toContain(`refreshUrl: \`\${base}${PAYOUT_SETUP_PATHS.expired}\``)
  })

  it('says setup finished, or that the link ran out, and sends them back to the app', () => {
    const done = renderToStaticMarkup(<PayoutSetupReturnPage state="done" />)
    expect(done).toContain(PAYOUT_SETUP_COPY.done.title)
    expect(done).toContain('It can take a few minutes')
    const expired = renderToStaticMarkup(<PayoutSetupReturnPage state="expired" />)
    expect(expired).toContain(PAYOUT_SETUP_COPY.expired.title)
    for (const html of [done, expired]) {
      expect(html.toLowerCase()).toContain('go back to the app')
      expect(html).not.toMatch(/sign in|console/i)
    }
  })
})
