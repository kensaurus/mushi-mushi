/**
 * FILE: apps/admin/src/components/judge/BlindLabelSection.tsx
 * PURPOSE: The Judge page's "Label blind" (ADR 0138): one report at a time, shown as Stage 1's
 *          extract only (what Stage 2 reads), never the description, Jev's answer or Stage 2's.
 *          The person picks how the experience broke; 200 labels (not "Can't tell") are one
 *          condition to let the System One model act. About 20 a week is the suggested pace.
 *
 *          R4-2 (the lead's decision, on the owner's delegation, 2026-12-10): a label counts only
 *          after "Verify it's you" (a fresh passkey check). "Save without verifying" keeps it,
 *          never counted, and the report comes back so it can be labelled again with the check.
 */

import { useState } from 'react'
import { Btn, Section } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { LABEL_CHOICES, counterLine, extractRows, type NextLabelResponse, type PersonLabelCode, type SaveLabelResponse } from '../../lib/personLabels'
import { proofReasonWords, withPersonProof } from '../../lib/personProof'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'

export function BlindLabelSection({ projectId }: { projectId: string | null }) {
  const q = usePageData<NextLabelResponse>(projectId ? `/v1/admin/projects/${projectId}/breakdown-labels/next` : null)
  const toast = useToast()
  const [saving, setSaving] = useState<PersonLabelCode | null>(null)
  const proof = useVerifyItsYou()
  /** Reports labelled here without the check: they come back, and the line says why. */
  const [unverifiedHere, setUnverifiedHere] = useState<ReadonlySet<string>>(() => new Set())
  if (!projectId || !q.data) return null
  const { item, remaining, counts } = q.data

  const save = async (code: PersonLabelCode) => {
    if (!item) return
    setSaving(code)
    const label = LABEL_CHOICES.find((c) => c.code === code)?.label ?? code
    const res = await withPersonProof(
      proof.ask,
      { title: "Verify it's you: label", action: 'label reports', items: [`${label}, for this report`], gate: false },
      (withProof) =>
        apiFetchMutate<SaveLabelResponse>(`/v1/admin/projects/${projectId}/breakdown-labels`, {
          method: 'POST',
          body: JSON.stringify({ report_id: item.reportId, code, ...(withProof ? { personProof: true } : {}) }),
        }),
    )
    setSaving(null)
    if (!res) return
    if (!res.ok && res.error?.code === 'ALREADY_LABELLED' && unverifiedHere.has(item.reportId)) {
      toast.info('Already saved without verifying.', 'Label it again and verify to count it.')
      return
    }
    if (!res.ok && res.error?.code !== 'ALREADY_LABELLED') {
      toast.error('The label was not saved.', 'Try again in a moment.')
      return
    }
    const data = res.ok ? (res.data as SaveLabelResponse | undefined) : undefined
    if (data && data.verified === false) {
      setUnverifiedHere((prev) => new Set(prev).add(item.reportId))
      toast.info('Saved, not counted as yours.', data.proof ? proofReasonWords(data.proof) : 'Label it again and verify to count it.')
    }
    q.reload()
  }

  const rows = item?.extract ? extractRows(item.extract) : []
  return (
    <Section title="Label blind">
      <p className="mb-2 text-xs text-fg-muted" data-testid="blind-label-counter">
        <span className="font-medium text-fg">{counterLine(counts)}</span>
        {' · '}You labelled {counts.mineThisWeek} this week (about {counts.perWeek} a week helps)
        {' · '}{remaining} left here
        {counts.unverified ? (
          <span data-testid="blind-label-unverified">{` · ${counts.unverified} not counted (not verified)`}</span>
        ) : null}
      </p>
      {proof.dialog}
      {!item ? (
        <p className="text-sm text-fg-secondary" data-testid="blind-label-empty">
          Nothing to label in this app now. Reports arrive here once both Stage 2 and the System One model have read them.
        </p>
      ) : (
        <div className="space-y-2" data-testid="blind-label-item">
          <p className="text-xs text-fg-muted">How did the experience break for this person? You see only what the reporter said, as Stage 2 reads it.</p>
          {unverifiedHere.has(item.reportId) ? (
            <p className="text-xs font-medium text-fg" data-testid="blind-label-again">
              You labelled this one without verifying. Label it again and verify to count it.
            </p>
          ) : null}
          <dl className="space-y-0.5 text-sm">
            {rows.map((r) => (
              <div key={r.label}>
                <dt className="inline text-fg-secondary">{r.label}: </dt>
                <dd className="inline">{r.text}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Breakdown">
            {LABEL_CHOICES.map((c) => (
              <Btn
                key={c.code}
                kind="quiet"
                variant="ghost"
                size="sm"
                title={c.hint}
                disabled={saving !== null}
                loading={saving === c.code}
                onClick={() => void save(c.code)}
              >
                {c.label}
              </Btn>
            ))}
          </div>
        </div>
      )}
    </Section>
  )
}
