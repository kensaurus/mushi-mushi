/**
 * FILE: apps/admin/src/components/journeys/JourneyFindings.tsx
 * PURPOSE: The Journey optimizer's findings list (filter by kind or by the
 *          page selected on the map, copy one or all as agent prompts) and
 *          the most common paths, ranked with bars.
 */

import { useMemo, useState, type ReactNode } from 'react'
import { Badge, CopyButton, FilterChip, Section } from '../ui'
import { KIND_LABEL, KIND_SOURCE, SEVERITY_LABEL, SEVERITY_TONE, allFindingsPrompt, firstPages, percent, rankedPaths, type JourneyFinding, type JourneyMap } from '../../lib/journeys'
import { VISITS_OFF } from '../../lib/promiseHealth'
import { BarCell } from '../signal/BarCell'

export function FindingsSection({ findings, selected, appUrl, hasScan = true, movesMeasured = true, counted = true }: { findings: JourneyFinding[]; selected: string | null; appUrl: string | null; hasScan?: boolean; /** False: page changes are not arriving, so nobody looked for pages people leave from or circle back to. */ movesMeasured?: boolean; /** False: "Count visits" is off and no visits are in the window. */ counted?: boolean }) {
  const [kind, setKind] = useState<'all' | JourneyFinding['kind']>('all')
  const kinds = useMemo(() => [...new Set(findings.map((f) => f.kind))], [findings])
  const shown = findings.filter((f) => (selected ? f.pages.includes(selected) : kind === 'all' || f.kind === kind))
  const allPrompt = useMemo(() => allFindingsPrompt(shown, appUrl), [shown, appUrl])

  return (
    <Section
      title={selected ? `Problems on ${selected}` : 'What to improve'}
      action={shown.length > 1 ? <CopyButton value={allPrompt} label={`Copy all ${shown.length} as one prompt`} copiedLabel="Copied all" size="md" data-testid="journey-copy-all" /> : undefined}
    >
      {/* A picked page is a filter already: chips counting every page would disagree with the list. */}
      {kinds.length > 1 && !selected && (
        <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Filter by kind">
          <FilterChip label="All" count={findings.length} active={kind === 'all'} onClick={() => setKind('all')} />
          {kinds.map((k) => (
            <FilterChip key={k} label={KIND_LABEL[k]} count={findings.filter((f) => f.kind === k).length} active={kind === k} onClick={() => setKind(k)} />
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="max-w-prose text-sm text-fg-secondary" data-testid="journey-findings-empty">
          {findings.length > 0
            ? selected ? 'No problems found on this page.' : 'Nothing here for this filter.'
            : // Never "no problems" before the site was scanned: only visit problems were looked for (fresh-eyes 2026-11-18).
              !counted
              ? `${hasScan ? 'The site scan found no problems.' : 'The site is not scanned yet.'} Not measured: ${VISITS_OFF}.`
              : !movesMeasured
              ? `Not checked: which pages people leave, and where they go back and forth. That needs the pages of whole visits. ${hasScan ? 'The site scan found no problems.' : 'The site is not scanned yet.'}`
              : hasScan
                ? 'No problems found.'
                : 'No problems in visits so far. Scan the site to check its pages too.'}
        </p>
      ) : (
        <ul className="divide-y divide-rule-subtle" data-testid="journey-findings">
          {shown.map((f) => (
            <FindingRow key={f.id} finding={f} />
          ))}
        </ul>
      )}
    </Section>
  )
}

function FindingRow({ finding: f }: { finding: JourneyFinding }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="py-3 first:pt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={SEVERITY_TONE[f.severity]}>{SEVERITY_LABEL[f.severity]}</Badge>
        <Badge tone="neutral">{KIND_LABEL[f.kind]}</Badge>
        <span className="text-xs text-fg-secondary">from {KIND_SOURCE[f.kind] === 'visits' ? 'real visits' : KIND_SOURCE[f.kind] === 'scan' ? 'the site scan' : 'the live-site watch'}</span>
      </div>
      <p className="mt-1.5 text-sm font-medium text-fg">{f.title}</p>
      <p className="mt-0.5 text-sm text-fg-secondary">{f.detail}</p>
      <p className="mt-1 text-sm text-fg">
        <span className="font-medium">What to change: </span>
        {f.suggestion}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <CopyButton value={f.prompt} label="Copy prompt for your coding agent" copiedLabel="Prompt copied" size="md" />
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex min-h-11 items-center text-sm text-fg-secondary underline sm:min-h-8">
          {open ? 'Hide prompt' : 'Show prompt'}
        </button>
      </div>
      {open && <pre className="mushi-code-block mushi-code-body mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-md px-3 py-2 text-2xs">{f.prompt}</pre>}
    </li>
  )
}

/** A ranked row: what, its bar on the scale of all visits, how many and what share. */
function RankedRow({ children, name, visits, share, total, bar = true }: { children: ReactNode; name: string; visits: number; share: number | null; total: number; /** Off for a sum of many pages: beside single pages its bar would read as the biggest one. */ bar?: boolean }) {
  return (
    <li className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-0.5 py-1.5">
      <span className="sr-only">{`${name}: ${visits} visits${share != null ? `, ${percent(share)} of all visits` : ''}`}</span>
      <span className="flex min-w-0 grow-999 basis-40 flex-wrap items-center gap-x-1 text-sm text-fg" aria-hidden="true">
        {children}
      </span>
      <span className="flex shrink-0 grow items-center gap-3 text-sm tabular-nums" aria-hidden="true">
        {bar ? <BarCell value={visits} max={total} tone="heat" label={name} widthClass="min-w-24 grow" className="flex grow" /> : <span className="min-w-24 grow" />}
        <span className="w-10 text-right font-semibold text-fg">{visits}</span>
        <span className="w-9 text-right text-fg-secondary">{share != null ? percent(share) : ''}</span>
      </span>
    </li>
  )
}

/**
 * The most common paths, most visits first (owner, 2026-11-18). Each bar is on the scale of all visits:
 * a share looks like a share, and 2 of 1,492 is a sliver. Until 2026-12-24 the busiest path was a full
 * bar; changed that day by the lead agent, with the redesign of this page.
 */
export function FlowsSection({ flows, totalSessions }: { flows: Array<{ pages: string[]; sessions: number }>; totalSessions: number }) {
  const ranked = rankedPaths(flows, totalSessions)
  return (
    <Section title="Top paths">
      {ranked.length === 0 ? (
        <p className="text-sm text-fg-secondary">Paths appear once at least two visits take the same route.</p>
      ) : (
        <ol className="divide-y divide-rule-subtle" aria-label="Most common paths, most visits first" data-testid="journey-top-paths">
          {ranked.map((f) => (
            <RankedRow key={f.pages.join('>')} name={f.pages.join(' then ')} visits={f.sessions} share={f.share} total={totalSessions}>
              {f.pages.map((p, j) => (
                <span key={`${p}-${j}`} className="flex min-w-0 items-center gap-1">
                  {j > 0 && <span className="text-fg-secondary">→</span>}
                  <span className="truncate" title={p}>
                    {p}
                  </span>
                </span>
              ))}
            </RankedRow>
          ))}
        </ol>
      )}
    </Section>
  )
}

/** Where visits start: known even when page changes are not arriving, so it stands where the map would. */
export function FirstPagesSection({ map, action, note }: { map: JourneyMap; action?: ReactNode; /** Why there is no map yet. */ note?: string }) {
  const { pages, more } = firstPages(map)
  return (
    <Section title="Where visits start" action={action}>
      <ol className="divide-y divide-rule-subtle" aria-label="First pages, most visits first" data-testid="journey-first-pages">
        {pages.map((p) => (
          <RankedRow key={p.path} name={p.path} visits={p.visits} share={p.share} total={map.stats.sessions}>
            <span className="truncate" title={p.path}>
              {p.path}
            </span>
          </RankedRow>
        ))}
        {more.visits > 0 && (
          <RankedRow name={`${more.pages} more pages`} visits={more.visits} share={more.visits / map.stats.sessions} total={map.stats.sessions} bar={false}>
            <span className="text-fg-secondary">
              {more.pages} more {more.pages === 1 ? 'page' : 'pages'}
            </span>
          </RankedRow>
        )}
      </ol>
      {note && (
        <p className="mt-2 border-t border-rule-subtle pt-3 text-sm text-fg-secondary" data-testid="journey-no-map">
          {note}
        </p>
      )}
    </Section>
  )
}
