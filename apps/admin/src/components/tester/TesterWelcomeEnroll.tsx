/**
 * FILE: apps/admin/src/components/tester/TesterWelcomeEnroll.tsx
 * PURPOSE: Onboarding gate when the signed-in user has no mushi_testers row —
 *          replaces dead-end error text with enroll CTA + visual journey.
 */

import { useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Btn, SelectField } from '../ui'
import { countryOptions } from '../../lib/countries'
import { RESOLVED_PUBLIC_ORIGIN } from '../../lib/env'
import { useToast } from '../../lib/toast'
import { guidePathFrom } from '../../lib/testerPickedApp'
import { useTesterStatus } from '../../lib/useTesterStatus'
import { TesterHowItWorksFlow, TesterPointsEconomyStrip } from './TesterVisuals'
import { HelpNote } from '../ui/HelpNote'
import { TESTER_PANEL, TesterPrimaryCta } from './tester-ui'

// The public site, not the console's own origin (ADR 0091).
const MARKETPLACE_URL = `${RESOLVED_PUBLIC_ORIGIN}/mushi-mushi/testers/`

export function TesterWelcomeEnroll() {
  const toast = useToast()
  const { pathname } = useLocation()
  // enroll() refreshes every useTesterStatus() on success, so the portal
  // gate swaps this form for the portal without a manual reload.
  const { enroll } = useTesterStatus()
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [marketing, setMarketing] = useState(false)
  const [country, setCountry] = useState('')
  const [refusal, setRefusal] = useState<string | null>(null)
  const countries = useMemo(countryOptions, [])
  const [busy, setBusy] = useState(false)

  const handleEnroll = async () => {
    if (!termsAccepted) {
      toast.error('Accept the tester terms to continue.')
      return
    }
    setBusy(true)
    try {
      const res = await enroll({ marketingOptIn: marketing, acceptedTerms: true, country })
      if (res.ok) {
        toast.success('Welcome to Mushi Mushi Bounties — pick an app and start testing.')
      } else {
        setRefusal(res.message ?? 'Could not activate your tester account. Try again in a moment.')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-2 text-center sm:text-left">
        <p className="text-3xl" aria-hidden>🪲</p>
        <h1 className="text-xl font-semibold text-fg text-balance">
          Turn real bugs into mushi-points
        </h1>
        <HelpNote>
          You&apos;re signed in — activate your free tester profile to browse apps, submit reports,
          and earn points. Redeeming points is not switched on in the hosted service. Points you earn stay in your wallet.
        </HelpNote>
      </div>

      <TesterHowItWorksFlow />

      <TesterPointsEconomyStrip />

      <div className={`${TESTER_PANEL} space-y-4 p-5`}>
        <p className="text-sm font-medium text-fg">Activate in one step</p>
        <SelectField
          label="Country you live in"
          value={country}
          onChange={(e) => {
            setCountry(e.target.value)
            setRefusal(null)
          }}
        >
          <option value="">Choose a country</option>
          {countries.map((o) => (
            <option key={o.code} value={o.code}>
              {o.name}
            </option>
          ))}
        </SelectField>
        <label className="flex cursor-pointer items-start gap-2 text-xs text-fg-secondary">
          <input
            type="checkbox"
            checked={termsAccepted}
            onChange={(e) => setTermsAccepted(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 rounded-sm border-edge accent-brand"
          />
          <span>
            I agree to the{' '}
            <a href="https://kensaur.us/mushi-mushi/docs/legal/terms#15-mushi-bounties-tester-program" target="_blank" rel="noreferrer" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
              Mushi Mushi Bounties tester terms
            </a>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2 text-xs text-fg-secondary">
          <input
            type="checkbox"
            checked={marketing}
            onChange={(e) => setMarketing(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 rounded-sm border-edge accent-brand"
          />
          <span>Send me occasional tips on writing reports that get accepted (optional)</span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Btn kind="save" variant="primary" loading={busy} onClick={handleEnroll} disabled={!termsAccepted || !country}>
            Activate my tester profile
          </Btn>
          <TesterPrimaryCta to={guidePathFrom(pathname)}>See how it works first</TesterPrimaryCta>
        </div>
        {refusal && (
          <p role="alert" className="text-sm text-danger">
            {refusal}
          </p>
        )}
        <p className="text-2xs text-fg-faint">
          Free to join · No credit card · You can delete your data anytime in Settings
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-fg-muted sm:justify-start">
        <span>Prefer the public site?</span>
        <a
          href={MARKETPLACE_URL}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity"
        >
          Browse marketplace ↗
        </a>
        <span className="hidden text-fg-faint sm:inline" aria-hidden>·</span>
        <Link to="/dashboard" className="font-medium text-fg-muted hover:text-fg">
          Back to admin console
        </Link>
      </div>
    </div>
  )
}
