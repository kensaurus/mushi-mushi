/**
 * FILE: apps/admin/src/components/portfolio/SuspectedTag.tsx
 * PURPOSE: The word "Suspected" after a finding's title, when the finding was inferred and not
 *          checked (lib/findingEvidence.ts). Quiet on purpose: muted text, no box, the meaning in
 *          the tooltip. Nothing for a checked finding.
 */

import { SUSPECTED_HINT, SUSPECTED_WORD } from '../../lib/findingEvidence'

export function SuspectedTag({ evidence }: { evidence?: 'checked' | 'suspected' }) {
  if (evidence !== 'suspected') return null
  return (
    <span className="shrink-0 text-2xs text-fg-muted" title={SUSPECTED_HINT} data-testid="suspected-tag">
      {SUSPECTED_WORD}
    </span>
  )
}
