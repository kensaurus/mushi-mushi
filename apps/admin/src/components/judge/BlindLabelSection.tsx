/**
 * FILE: apps/admin/src/components/judge/BlindLabelSection.tsx
 * PURPOSE: The Judge page's "Label blind" (ADR 0138): one report at a time, shown as Stage 1's
 *          extract only (what Stage 2 reads), never the description, Jev's answer or Stage 2's.
 *          The person picks how the experience broke; 200 labels (not "Can't tell") are one
 *          condition to let the System One model act. About 20 a week is the suggested pace.
 */

import { useState } from 'react'
import { Btn, Section } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { LABEL_CHOICES, counterLine, extractRows, type NextLabelResponse, type PersonLabelCode } from '../../lib/personLabels'

export function BlindLabelSection({ projectId }: { projectId: string | null }) {
  const q = usePageData<NextLabelResponse>(projectId ? `/v1/admin/projects/${projectId}/breakdown-labels/next` : null)
  const toast = useToast()
  const [saving, setSaving] = useState<PersonLabelCode | null>(null)
  if (!projectId || !q.data) return null
  const { item, remaining, counts } = q.data

  const save = async (code: PersonLabelCode) => {
    if (!item) return
    setSaving(code)
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/breakdown-labels`, { method: 'POST', body: JSON.stringify({ report_id: item.reportId, code }) })
    setSaving(null)
    if (!res.ok && res.error?.code !== 'ALREADY_LABELLED') {
      toast.error('The label was not saved.', 'Try again in a moment.')
      return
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
      </p>
      {!item ? (
        <p className="text-sm text-fg-secondary" data-testid="blind-label-empty">
          Nothing to label in this app now. Reports arrive here once both Stage 2 and the System One model have read them.
        </p>
      ) : (
        <div className="space-y-2" data-testid="blind-label-item">
          <p className="text-xs text-fg-muted">How did the experience break for this person? You see only what the reporter said, as Stage 2 reads it.</p>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-sm">
            {rows.map((r) => (
              <div key={r.label} className="contents">
                <dt className="text-fg-secondary">{r.label}</dt>
                <dd>{r.text}</dd>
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
