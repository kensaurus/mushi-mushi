/**
 * FILE: apps/admin/src/components/integrations/SentrySecretMissingPanel.tsx
 * PURPOSE: The Sentry card's fix for "Sentry webhook secret not configured":
 *          Sentry IS sending alerts to this project's receive URL, and Mushi
 *          rejects every one because it has no secret to check the signature
 *          (glot.it: 215 dropped in 7 days, 2026-10-14).
 *
 * One main action: "Fix it for me". The server uses the saved Sentry token to
 * find the internal integration that sends these alerts, makes it a new
 * Client Secret and stores it (POST …/platform/sentry/webhook-secret/setup).
 * The secret never reaches the browser.
 *
 * If that fails (no matching integration, or the token may not do it), the
 * manual ways out appear:
 *   1. Turn on automatic import. New issues arrive every 15 minutes with the
 *      token already saved; nothing changes in Sentry.
 *   2. Paste the Client Secret from Sentry's Developer Settings into the
 *      webhook secret field.
 */

import { useState } from 'react'
import { apiFetchMutate } from '../../lib/supabase'
import { CHIP_TONE } from '../../lib/chipTone'
import { Btn, ErrorAlert } from '../ui'
import { HelpNote } from '../ui/HelpNote'

const SENTRY_SECRET_SETUP_PATH = '/v1/admin/integrations/platform/sentry/webhook-secret/setup'

interface Props {
  orgSlug: string | null
  autoImportOn: boolean
  canManage: boolean
  /** Opens the card's edit form, where the webhook secret field is. */
  onPasteSecret: () => void
  /** Called after automatic import was turned on. */
  onChanged: () => void
  /** Called after the server saved a webhook secret; the card hides this panel. */
  onSecretSaved: () => void
}

export function SentrySecretMissingPanel({
  orgSlug,
  autoImportOn,
  canManage,
  onPasteSecret,
  onChanged,
  onSecretSaved,
}: Props) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [turnedOn, setTurnedOn] = useState(false)
  const [fixing, setFixing] = useState(false)
  const [fixError, setFixError] = useState<string | null>(null)
  const [showManual, setShowManual] = useState(false)
  const developerSettings = orgSlug
    ? `https://${encodeURIComponent(orgSlug)}.sentry.io/settings/developer-settings/`
    : 'https://sentry.io/settings/developer-settings/'

  const fixForMe = async () => {
    setFixing(true)
    setFixError(null)
    const res = await apiFetchMutate(SENTRY_SECRET_SETUP_PATH, { method: 'POST' })
    setFixing(false)
    // Already set means a secret was saved meanwhile: this panel is stale.
    if (res.ok || res.error?.code === 'SECRET_ALREADY_SET') {
      onSecretSaved()
      return
    }
    setFixError(res.error?.message ?? 'Could not set it up.')
    setShowManual(true)
  }

  const turnOnImport = async () => {
    setSaving(true)
    setError(null)
    const res = await apiFetchMutate('/v1/admin/integrations/platform/sentry', {
      method: 'PUT',
      body: JSON.stringify({ sentry_auto_import: true }),
    })
    setSaving(false)
    if (!res.ok) {
      setError(res.error?.message ?? 'Could not turn on automatic import.')
      return
    }
    setTurnedOn(true)
    onChanged()
  }

  return (
    <div className={`mx-3 mb-2 rounded-sm px-3 py-2 text-2xs space-y-2 ${CHIP_TONE.warn}`} data-testid="mushi-sentry-secret-missing">
      {/* Text walls round 3 regression: an error line stays on screen; the why opens behind the (i). */}
      <div className="flex items-center gap-1.5">
        <strong>Sentry alerts are being dropped.</strong>
        <HelpNote label="Why">
          Sentry sends them to this app, but Mushi Mushi has no webhook secret to check them with, so it rejects each one.
        </HelpNote>
      </div>
      {canManage ? (
        <>
          <div className="space-y-1.5">
            <HelpNote>
              Mushi Mushi can set this up for you using your Sentry token. It makes a new secret for the integration
              that sends these alerts.
            </HelpNote>
            <span className="inline-flex flex-wrap items-center gap-2">
              <Btn kind="save" glyph="wrench" size="sm" onClick={() => void fixForMe()} loading={fixing}>
                Fix it for me
              </Btn>
              {!showManual && (
                <Btn kind="open" size="sm" variant="ghost" onClick={() => setShowManual(true)}>
                  Do it by hand
                </Btn>
              )}
            </span>
            {fixError && (
              <p role="alert" className="leading-snug font-semibold" data-testid="mushi-sentry-secret-fix-error">
                {fixError} You can still do it by hand:
              </p>
            )}
          </div>
          {showManual && (
            <ol className="list-decimal pl-4 space-y-1.5 leading-snug" data-testid="mushi-sentry-secret-manual">
              <li>
                {autoImportOn || turnedOn ? (
                  <span>Automatic import is on: new issues arrive every 15 minutes without the webhook.</span>
                ) : (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span>Nothing to change in Sentry:</span>
                    <Btn kind="save" size="sm" onClick={() => void turnOnImport()} loading={saving}>
                      Turn on automatic import
                    </Btn>
                  </span>
                )}
              </li>
              <li>
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>
                    For alerts within seconds, copy the <strong>Client Secret</strong> of the integration that sends
                    them:
                  </span>
                  <a href={developerSettings} target="_blank" rel="noreferrer noopener" className="font-semibold underline hover:no-underline">
                    Open Sentry Developer Settings ↗
                  </a>
                  <Btn kind="open" size="sm" variant="ghost" onClick={onPasteSecret}>
                    Paste the secret
                  </Btn>
                </span>
              </li>
            </ol>
          )}
        </>
      ) : (
        <p>Ask a team owner or admin to save the secret or turn on automatic import.</p>
      )}
      {error && <ErrorAlert title="Not saved" message={error} />}
    </div>
  )
}
