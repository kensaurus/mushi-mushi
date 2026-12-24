/**
 * FILE: apps/admin/src/pages/ReporterEmailLinkPage.tsx
 * PURPOSE: Public `/email/reporter?action=verify|unsubscribe&t=…` — the page
 *          an app's end user opens from a report-update email (Plan 018 §4.1).
 *          Not auth-gated: the token in the link is the credential.
 *
 * Neutral on purpose: the person here is a user of someone else's app, not a
 * Mushi customer, so there is no console chrome or branding. Nothing is
 * written until they click the button (mail scanners only load the page).
 */

import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { EntryFoot, EntryPage } from '../components/entry/EntryPage'
import { Btn } from '../components/ui'
import { RESOLVED_API_URL } from '../lib/env'
import {
  REPORTER_EMAIL_COPY,
  parseReporterEmailLink,
  submitReporterEmailLink,
  type ReporterEmailOutcome,
} from '../lib/reporterEmailLink'

export function ReporterEmailLinkPage() {
  const { search } = useLocation()
  const link = parseReporterEmailLink(search)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<ReporterEmailOutcome | null>(null)

  if (!link) {
    return (
      <EntryPage
        brand={false}
        title="This link is not valid"
        lead="Your mail client may have cut it off. Use the link in the latest email instead."
      />
    )
  }
  if (outcome?.ok) return <EntryPage brand={false} mark="ok" announce="status" title={outcome.title} lead={outcome.message} />

  const copy = REPORTER_EMAIL_COPY[link.action]
  return (
    <EntryPage brand={false} title={copy.title} lead={copy.body}>
      {outcome ? (
        <p className="text-sm text-danger" role="alert">
          {outcome.message}
        </p>
      ) : null}
      <EntryFoot fill={false}>
        <Btn
          loading={busy}
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            setOutcome(await submitReporterEmailLink(RESOLVED_API_URL, link))
            setBusy(false)
          }}
        >
          {copy.button}
        </Btn>
      </EntryFoot>
    </EntryPage>
  )
}
