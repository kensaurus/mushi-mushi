/**
 * FILE: apps/admin/src/components/promises/PromiseTargetsDrawer.tsx
 * PURPOSE: The owner sets N6's verified-person targets (owner's review r4, 2026-12-15, P1-6 and §6.1).
 *          "Fix decisions made by a verified person 0% of 20" had no target, so it read as a neutral
 *          blue number. A target is the owner's call, never an agent's or the console's: until the
 *          owner saves one, the number reads Needs you, "no target set by the owner". The review's
 *          recommendation (100% for high-risk fixes, 80% for the rest) is prefilled as a suggestion
 *          and saved only when the owner presses Save.
 *
 *          PUT /v1/admin/projects/:id/promise-targets { high, other } (shares 0..1). Owner only: the
 *          server refuses anyone else, and the page shows this only when the answer says
 *          `canSetTargets`.
 *
 *          Promises is a status page (IA rule 5: it sets nothing up), so the form lives in a
 *          "Set up N6 targets" drawer; the page shows only whether they are set.
 */

import { saveSetting, type SettingMarks } from '../../lib/settingMarks'
import { SettingMarkChip } from '../settings/SettingMarkChip'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { useState } from 'react'
import { Btn } from '../ui'
import { Drawer } from '../Drawer'
import { Input } from '../ui/forms'
import { apiFetch } from '../../lib/supabase'
import type { PromiseHealthData } from '../../lib/promiseHealth'

/** The review's recommendation (r4 §6.1): suggested, never saved on its own. */
const SUGGESTED = { high: 100, other: 80 } as const

/** The owner's saved target for one N6 number, as a whole percent; null when not set (or not sent). */
function savedPercent(data: PromiseHealthData, metricId: string): number | null {
  const m = data.promises.find((p) => p.promise === 'N6')?.metrics.find((x) => x.id === metricId)
  return typeof m?.ownerTarget === 'number' ? Math.round(m.ownerTarget * 100) : null
}

function parsePercent(v: string): number | null {
  const n = Number(v.trim())
  return v.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null
}

export function PromiseTargetsDrawer({ projectId, data, onSaved, marks }: { projectId: string; data: PromiseHealthData; onSaved: () => void; marks?: SettingMarks | null }) {
  const proof = useVerifyItsYou()
  const [open, setOpen] = useState(false)
  const savedHigh = savedPercent(data, 'high_risk_fine_read')
  const savedOther = savedPercent(data, 'decisions_by_person')
  const [high, setHigh] = useState(String(savedHigh ?? SUGGESTED.high))
  const [other, setOther] = useState(String(savedOther ?? SUGGESTED.other))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const h = parsePercent(high)
  const o = parsePercent(other)
  const unset = savedHigh == null || savedOther == null
  const save = async () => {
    if (h == null || o == null || busy) return
    setBusy(true)
    setMessage(null)
    const res = await saveSetting(proof.ask, `N6 targets: ${h}% for high-risk fixes, ${o}% for the rest`, () =>
      apiFetch(`/v1/admin/projects/${projectId}/promise-targets`, {
        method: 'PUT',
        body: JSON.stringify({ high: h / 100, other: o / 100 }),
      }),
    )
    setBusy(false)
    if (!res) return
    if (!res.ok) {
      setMessage(res.error?.message ?? 'The targets were not saved.')
      return
    }
    setMessage('Saved.')
    onSaved()
  }
  return (
    <section aria-label="Your targets for verified decisions" className="layout-section" data-testid="promise-targets">
      <p className="flex flex-wrap items-center gap-2 text-sm text-fg">
        <span className={unset ? 'font-medium text-warn-foreground' : 'text-fg-secondary'}>
          <span aria-hidden>{unset ? '◷ ' : '✓ '}</span>
          {unset ? 'N6 targets: not set by you yet, so those numbers read Needs you' : `N6 targets: ${savedHigh}% for high-risk fixes, ${savedOther}% for the rest`}
        </span>
        <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid="promise-targets-open">
          Set up N6 targets
        </Btn>
        {unset ? null : <SettingMarkChip marks={marks} keys={['promise_target_high', 'promise_target_other']} />}
      </p>
      {proof.dialog}
      <Drawer padded open={open} onClose={() => setOpen(false)} title="Set up N6 targets" ariaLabel="Set up N6 targets">
      <p className="mb-2 text-xs text-fg-secondary">
        {unset
          ? 'Until you save them, these two numbers read Needs you. The values below are a suggestion: 100% for high-risk fixes, 80% for the rest.'
          : 'Your saved targets. Change them any time; the numbers are held to them from the next read.'}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Input
          label="High-risk fixes said fine after opening the diff (%)"
          type="number"
          inputMode="numeric"
          min={0}
          max={100}
          value={high}
          onChange={(e) => setHigh(e.target.value)}
          error={h == null ? 'A whole percent from 0 to 100' : undefined}
          containerClassName="w-72 max-w-full"
          data-testid="promise-target-high"
        />
        <Input
          label="Fix decisions made by a verified person (%)"
          type="number"
          inputMode="numeric"
          min={0}
          max={100}
          value={other}
          onChange={(e) => setOther(e.target.value)}
          error={o == null ? 'A whole percent from 0 to 100' : undefined}
          containerClassName="w-72 max-w-full"
          data-testid="promise-target-other"
        />
        <Btn kind="save" size="sm" loading={busy} disabled={h == null || o == null} onClick={() => void save()} data-testid="promise-targets-save">
          Save targets
        </Btn>
      </div>
      {message ? (
        <p className="mt-1 text-xs text-fg-secondary" role="status">
          {message}
        </p>
      ) : null}
      </Drawer>
    </section>
  )
}
