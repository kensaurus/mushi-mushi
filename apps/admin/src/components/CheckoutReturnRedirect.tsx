/**
 * FILE: apps/admin/src/components/CheckoutReturnRedirect.tsx
 * PURPOSE: Stripe Checkout sends the buyer to /billing/success or /billing/cancel; this moves them
 *          to Billing with the outcome (lib/billingFunnel.ts reads it there).
 *
 *          A plain <Navigate> redirects once. In the same moment the app switcher, reading a team
 *          list cached from an earlier visit, writes ?project= against the URL it saw, which put the
 *          browser back on /billing/success: a blank page right after paying (2026-12-18). This
 *          redirects again whenever the URL changes while it is still shown, and keeps the app.
 */

import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { CheckoutOutcome } from '../lib/billingFunnel'
import { ACTIVE_PROJECT_QUERY_PARAM } from '../lib/activeProject'

export function CheckoutReturnRedirect({ outcome }: { outcome: CheckoutOutcome }) {
  const { search } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const next = new URLSearchParams({ view: 'billing', checkout: outcome })
    const project = new URLSearchParams(search).get(ACTIVE_PROJECT_QUERY_PARAM)
    if (project) next.set(ACTIVE_PROJECT_QUERY_PARAM, project)
    navigate(`/team?${next}`, { replace: true })
  }, [search, outcome, navigate])
  return null
}
