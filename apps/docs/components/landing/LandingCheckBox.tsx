'use client'

/**
 * The hero's action while the free check is on (LandingHeroAction, ADR 0056 and
 * 0150): "Check your live app free". An address box that starts the free Production Check in place (no sign-up,
 * nothing to install) and then opens its report on /check, which polls it.
 *
 * It starts the check on submit rather than linking to a pre-filled /check
 * form, so a visitor presses one button, not two. /check itself only pre-fills
 * from a link (`urlFromSearch`) so a bot or link preview never spends a check;
 * this box spends one only on a person's submit.
 */
import { useState, type FormEvent } from 'react'
import { normalizeCheckUrl } from '@/lib/landing-copy'
import { landingCopy } from '@/lib/landing-copy-ja'
import { useLandingLang } from './landing-lang'
import { CHECK_OFF_CODE, startCheck } from '@/lib/production-check'
import { publicAssetPath } from '@/lib/public-asset-path'

export function LandingCheckBox() {
  const { LANDING_CHECK, UI } = landingCopy(useLandingLang())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const raw = String(new FormData(e.currentTarget).get('url') ?? '')
    const url = normalizeCheckUrl(raw)
    if (!url) {
      setError(LANDING_CHECK.emptyError)
      return
    }
    setError(null)
    setBusy(true)
    const r = await startCheck({ url, src: LANDING_CHECK.src })
    if (!r.ok) {
      setBusy(false)
      setError(r.code === CHECK_OFF_CODE ? LANDING_CHECK.offError : r.message)
      return
    }
    // A full load: /check reads the report id from the address on mount.
    // `cached=1` has it say the site was already checked in the last 24 hours.
    window.location.assign(publicAssetPath(`/check?id=${encodeURIComponent(r.data.id)}${r.data.cached ? '&cached=1' : ''}`))
  }

  return (
    // action/method: an Enter pressed before the page's script is ready still
    // lands on /check with the address filled in, instead of doing nothing.
    <form
      className="landing-check-box"
      action={publicAssetPath('/check')}
      method="get"
      onSubmit={onSubmit}
      noValidate
      aria-labelledby="landing-check-heading"
    >
      <h2 id="landing-check-heading" className="landing-check-box__heading">
        {LANDING_CHECK.heading}
      </h2>
      <label htmlFor="landing-check-url" className="sr-only">
        {LANDING_CHECK.inputLabel}
      </label>
      <div className="landing-check-box__row">
        <input
          id="landing-check-url"
          name="url"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={LANDING_CHECK.placeholder}
          className="landing-check-box__input"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'landing-check-error' : 'landing-check-note'}
        />
        <button
          type="submit"
          className="landing-check-box__button"
          disabled={busy}
          data-mushi-cta={LANDING_CHECK.id}
          data-mushi-location="hero"
        >
          {busy ? UI.checkBusy : LANDING_CHECK.button}
        </button>
      </div>
      {error ? (
        <p id="landing-check-error" role="alert" className="landing-check-box__error">
          {error}
        </p>
      ) : (
        <p id="landing-check-note" className="landing-check-box__note">
          {LANDING_CHECK.note}
        </p>
      )}
    </form>
  )
}
