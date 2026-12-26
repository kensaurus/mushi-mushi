/**
 * FILE: apps/admin/src/components/research/ResearchSnippetCard.tsx
 * PURPOSE: Single Firecrawl result with "Attach to bug": the bug is picked
 *          by its title (ReportPicker), never by a pasted id (console
 *          journeys 2026-10-27). The picker opens on demand, so a page of
 *          results does not read the bug list once per result.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import { ReportPicker, type PickableReport } from '../reports/ReportPicker'
import type { Snippet } from './types'

interface Props {
  snippet: Snippet
  /** Saves the finding on the picked bug; resolves true when it was attached. */
  onAttach: (report: PickableReport) => Promise<boolean>
  /** False for a viewer: the result is there to read. */
  mayAttach?: boolean
}

export function ResearchSnippetCard({ snippet, onAttach, mayAttach = true }: Props) {
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<PickableReport | null>(null)
  const [busy, setBusy] = useState(false)

  const attach = async () => {
    if (!picked) return
    setBusy(true)
    const ok = await onAttach(picked)
    setBusy(false)
    if (ok) {
      setPicking(false)
      setPicked(null)
    }
  }

  return (
    <li className="py-3 text-sm">
      <a href={snippet.url} target="_blank" rel="noopener noreferrer" className={`font-medium wrap-anywhere ${LINK_ACCENT}`}>
        {snippet.title ?? snippet.url}
      </a>
      <p className="truncate text-fg-secondary" title={snippet.url}>{snippet.url}</p>
      {snippet.snippet && <p className="mt-1 mb-2 line-clamp-3 max-w-reading text-fg">{snippet.snippet}</p>}

      {snippet.attached_to_report_id ? (
        <p className="text-fg-secondary">
          Saved on bug{' '}
          <Link to={`/reports/${snippet.attached_to_report_id}`} className={LINK_ACCENT}>{snippet.attached_to_report_id.slice(0, 8)}</Link>
        </p>
      ) : !mayAttach ? null : !picking ? (
        <Btn kind="open" size="sm" variant="ghost" onClick={() => setPicking(true)}>
          Attach to bug
        </Btn>
      ) : (
        <div className="space-y-2" data-testid="research-attach">
          <ReportPicker label="Which bug does this help?" value={picked} onChange={setPicked} disabled={busy} />
          <div className="flex flex-wrap items-center gap-2">
            <Btn kind="save" size="sm" variant="ghost" onClick={() => void attach()} disabled={!picked} loading={busy}>
              Attach to this bug
            </Btn>
            <Btn kind="quiet"
              size="sm"
              variant="ghost"
              onClick={() => {
                setPicking(false)
                setPicked(null)
              }}
              disabled={busy}
            >
              Cancel
            </Btn>
          </div>
        </div>
      )}
    </li>
  )
}
