/**
 * FILE: apps/admin/src/components/home/SecurityLine.tsx
 * PURPOSE: The first line on Home while a security finding is open (owner's review r5, 2026-12-17),
 *          above Sign-offs: how many, how sure, what is being done, and one link to the list, worst
 *          first. Words, tone and steps: lib/securityLine.ts. Nothing open shows nothing; a failed
 *          read says so, because silence here would read as "no security findings".
 */

import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { StatusPill } from '../signal/StatusMark'
import { StatusGlyph } from '../signal/StatusGlyph'
import { usePageData, type PageDataState } from '../../lib/usePageData'
import { securityEvidence, securityHeadline, securityLinePath, securityListPath, securitySteps, securityTone, unsortedListPath, unsortedWords, type SecurityLineData } from '../../lib/securityLine'

/** Asked by the page beside its own read, so the first line is not the last to arrive. */
export function useSecurityLine(projectId: string | null): PageDataState<SecurityLineData> {
  return usePageData<SecurityLineData>(securityLinePath(projectId))
}

export function SecurityLine({ read, projectId }: { read: Pick<PageDataState<SecurityLineData>, 'data' | 'error'>; projectId: string }) {
  const d = read.data
  if (!d) {
    return read.error ? (
      <p className="text-sm text-fg-secondary" role="status" data-testid="home-security-unread">
        Could not read this app’s security findings just now. There may be some open.
      </p>
    ) : null
  }
  const unsorted = unsortedWords(d)
  if (d.open === 0 && !unsorted) return null
  // Nothing counted, but audit filings nobody sorted yet: never a quiet 0 (Solo Boss, 2026-12-17).
  if (d.open === 0) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-sm text-fg" data-testid="home-security-unsorted-only">
        <span className="font-medium text-warn-foreground">
          <span aria-hidden>◷ </span>Security findings: none counted yet
        </span>
        <Link to={unsortedListPath(projectId)} className="inline-flex min-h-6 items-center text-link hover:underline max-sm:min-h-10">
          {unsorted}
        </Link>
      </p>
    )
  }
  const tone = securityTone(d)
  return (
    <section aria-labelledby="home-security-title" className={`border-t-2 pt-3 ${tone === 'danger' ? 'border-danger' : 'border-warn'}`} data-testid="home-security-line" data-tone={tone}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 max-w-3xl">
          <h2 id="home-security-title" className="flex items-center gap-1.5 text-base font-semibold text-fg">
            <StatusGlyph tone={tone} />
            {securityHeadline(d)}
          </h2>
          <p className="mt-0.5 text-sm tabular-nums text-fg-secondary" data-testid="home-security-evidence">
            {securityEvidence(d)}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="home-security-steps">
            {securitySteps(d).map((s) => (
              <StatusPill key={s.id} status={s.status} label={s.label} title={s.title} strike={false} />
            ))}
          </div>
          {unsorted ? (
            <Link to={unsortedListPath(projectId)} className="mt-1 inline-flex min-h-6 items-center gap-1 text-sm text-link hover:underline max-sm:min-h-10" data-testid="home-security-unsorted" title="Nothing stored says which audit found these, so they are not in the count above yet.">
              {unsorted}
            </Link>
          ) : null}
        </div>
        <Btn kind="open" size="sm" to={securityListPath(projectId)} data-testid="home-security-open">
          See them, worst first
        </Btn>
      </div>
    </section>
  )
}
