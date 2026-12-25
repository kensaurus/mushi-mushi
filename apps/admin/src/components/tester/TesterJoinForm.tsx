/**
 * FILE: apps/admin/src/components/tester/TesterJoinForm.tsx
 * PURPOSE: Becoming a tester: the country, the terms and the button. The join page and the guide use
 *          the same form, so both ask the same and say the same.
 *
 *          enroll() refreshes every useTesterStatus() on success, so the portal swaps the join page
 *          for the tester pages without a reload.
 */

import { useMemo, useState } from 'react'
import { Btn, Callout, SelectField } from '../ui'
import { countryOptions } from '../../lib/countries'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useTesterStatus } from '../../lib/useTesterStatus'

const TERMS_URL = 'https://kensaur.us/mushi-mushi/docs/legal/terms#15-mushi-bounties-tester-program'
const TICK = 'mt-0.5 size-4 shrink-0 rounded-sm border-edge accent-brand'

export function TesterJoinForm({ askTips = false, onJoined }: {
  /** Also ask whether tips by e-mail are welcome. */
  askTips?: boolean
  onJoined: () => void
}) {
  const { enroll } = useTesterStatus()
  const countries = useMemo(countryOptions, [])
  const [country, setCountry] = useState('')
  const [terms, setTerms] = useState(false)
  const [tips, setTips] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)

  const join = async () => {
    setBusy(true)
    setRefusal(null)
    try {
      const res = await enroll({ marketingOptIn: tips, acceptedTerms: terms, country })
      if (res.ok) onJoined()
      // The server says why: no country, or a country Bounties is not open to yet.
      else setRefusal(res.message ?? 'Could not activate your tester profile. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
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
      <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
        <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} className={TICK} />
        <span>
          I agree to the{' '}
          <a href={TERMS_URL} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
            Mushi Mushi Bounties tester terms
          </a>
        </span>
      </label>
      {askTips ? (
        <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
          <input type="checkbox" checked={tips} onChange={(e) => setTips(e.target.checked)} className={TICK} />
          <span>Send me occasional tips on writing reports that get accepted (optional)</span>
        </label>
      ) : null}
      {refusal ? (
        <Callout tone="danger" role="alert">
          <p className="text-sm text-fg">{refusal}</p>
        </Callout>
      ) : null}
      <Btn kind="save" variant="primary" loading={busy} onClick={join} disabled={!terms || !country} className="max-sm:w-full">
        Activate my tester profile
      </Btn>
    </div>
  )
}
