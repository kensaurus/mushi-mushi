/**
 * FILE: apps/admin/src/lib/payoutSetupReturn.ts
 * PURPOSE: Where Stripe sends an app's end user back after payout setup (completion review
 *          2026-12-14). POST /v1/sdk/me/payout/onboard (server api/routes/rewards.ts,
 *          payoutOnboardingUrls) asks Stripe Connect to return to these paths on the console's
 *          address; with no route they opened the console's Not found page (or its sign-in, for a
 *          person who has no console account at all).
 *
 *          The person here is a user of someone else's app, not a console member: the pages are
 *          public, have no console chrome, and send them back to the app, never into the console.
 */

/** The two paths Stripe returns to: setup finished, or the short-lived link ran out first. */
export const PAYOUT_SETUP_PATHS = {
  done: '/rewards/payout/complete',
  expired: '/rewards/payout/onboard',
} as const

export type PayoutSetupState = keyof typeof PAYOUT_SETUP_PATHS

export const PAYOUT_SETUP_COPY: Readonly<Record<PayoutSetupState, { title: string; body: string }>> = {
  done: {
    title: 'Payout setup finished',
    body: 'Stripe has your details. It can take a few minutes before the app shows your payouts as ready. You can close this tab and go back to the app.',
  },
  expired: {
    title: 'This setup link has run out',
    body: 'Payout setup links work for a few minutes only. Go back to the app and start payout setup again to get a new link. Nothing was saved from this one.',
  },
}
