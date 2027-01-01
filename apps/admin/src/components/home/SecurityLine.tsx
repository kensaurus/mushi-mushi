/**
 * FILE: apps/admin/src/components/home/SecurityLine.tsx
 * PURPOSE: Home's first tile (owner's review r5, 2026-12-17; a tile since ADR 0147): how many security
 *          findings are open, how sure they are, what is being done, and one link to the list, worst
 *          first. Words, tone and steps: lib/securityLine.ts. A failed read says so, because silence
 *          here would read as "no security findings".
 */

import { Link } from 'react-router-dom'
import { KpiTile, KpiTilePlaceholder } from '../ui'
import { StackedShareBar } from '../charts/StackedShareBar'
import { StatusGlyph } from '../signal/StatusGlyph'
import { usePageData, type PageDataState } from '../../lib/usePageData'
import { stateWord } from '../../lib/facts'
import { securityEvidence, securityLinePath, securityListPath, securitySteps, securityTone, securityUnit, unsortedListPath, unsortedWords, type SecurityLineData } from '../../lib/securityLine'

/** Asked by the page beside its own read, so the first line is not the last to arrive. */
export function useSecurityLine(projectId: string | null): PageDataState<SecurityLineData> {
  return usePageData<SecurityLineData>(securityLinePath(projectId))
}

/**
 * Home's first tile, always in the first place (ADR 0147; owner's review r5: open security findings
 * come before everything). Its bar is how sure they are; what is being done is in the (i).
 */
export function SecurityLine({ read, projectId }: { read: Pick<PageDataState<SecurityLineData>, 'data' | 'error'>; projectId: string }) {
  const d = read.data
  if (!d) {
    return read.error ? (
      <KpiTile mark={<StatusGlyph tone="off" />} label={LABEL} value={null} unread="Could not be read just now. There may be some open." data-testid="home-security-unread" />
    ) : (
      <KpiTilePlaceholder label={LABEL} />
    )
  }
  const unsorted = unsortedWords(d)
  const unsortedLink = unsorted ? (
    <Link
      to={unsortedListPath(projectId)}
      className="inline-flex min-h-6 items-center text-2xs text-link hover:underline max-sm:min-h-10"
      data-testid="home-security-unsorted"
      title="Nothing stored says which audit found these, so they are not in the count above yet."
    >
      {unsorted}
    </Link>
  ) : null
  if (d.open === 0) {
    // Audit filings nobody sorted yet: never a quiet 0 (Solo Boss, 2026-12-17).
    return (
      <KpiTile
        mark={<StatusGlyph tone={unsorted ? 'warn' : 'ok'} />}
        label={LABEL}
        value={unsorted ? null : 0}
        unread="None counted yet"
        unit="open"
        data-testid={unsorted ? 'home-security-unsorted-only' : 'home-security-clear'}
      >
        {unsortedLink}
      </KpiTile>
    )
  }
  const steps = securitySteps(d)
  return (
    <KpiTile
      mark={<StatusGlyph tone={securityTone(d)} />}
      label={LABEL}
      help={[steps.map((s) => s.label).join(', '), securityEvidence(d).replace(/\.$/, '')].filter(Boolean).join('. ')}
      value={d.open.toLocaleString('en-US')}
      unit={securityUnit(d)}
      to={securityListPath(projectId)}
      linkLabel="Worst first"
      data-testid="home-security-line"
    >
      <StackedShareBar ariaLabel="How sure they are" segments={EVIDENCE_PARTS.filter((p) => d[p.key] > 0).map((p) => ({ ...p, value: d[p.key] }))} />
      {unsortedLink}
    </KpiTile>
  )
}

const LABEL = 'Possible security problems'

const EVIDENCE_PARTS = [
  { key: 'reproduced', label: 'reproduced', barClass: 'bg-part-red-1', textClass: 'text-part-red-1', glyph: '▲' },
  { key: 'verified', label: stateWord('verified'), barClass: 'bg-part-red-2', textClass: 'text-part-red-2', glyph: '◆' },
  { key: 'suspected', label: 'suspected', barClass: 'bg-part-red-3', textClass: 'text-part-red-3', glyph: '●', unsure: true },
  { key: 'notRated', label: 'not rated', barClass: 'bg-part-grey-3', textClass: 'text-part-grey-3', glyph: '○', unsure: true },
] as const
