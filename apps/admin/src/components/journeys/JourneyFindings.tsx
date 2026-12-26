/**
 * FILE: apps/admin/src/components/journeys/JourneyFindings.tsx
 * PURPOSE: The Journey optimizer's findings list (filter by kind or by the
 *          page selected on the map, copy one or all as agent prompts), the
 *          worst of them, which the page leads with, and the most common
 *          paths, ranked with bars.
 */

import { useMemo, useState, type ReactNode } from 'react'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { ProblemRows } from '../problems/ProblemRows'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Btn, FilterChip, Section, Tooltip } from '../ui'
import { KIND_LABEL, KIND_SENTENCE, KIND_SOURCE, SEVERITY_LABEL, allFindingsPrompt, firstPages, percent, rankedPaths, type JourneyFinding, type JourneyMap } from '../../lib/journeys'
import { VISITS_OFF } from '../../lib/promiseHealth'
import { BarCell } from '../signal/BarCell'

export function FindingsSection({ findings, worstId = null, selected, appUrl, hasScan = true, movesMeasured = true, counted = true }: { findings: JourneyFinding[]; /** The one the page already leads with: in the list of a picked page, not in the list of all. */ worstId?: string | null; selected: string | null; appUrl: string | null; hasScan?: boolean; /** False: page changes are not arriving, so nobody looked for pages people leave from or circle back to. */ movesMeasured?: boolean; /** False: "Count visits" is off and no visits are in the window. */ counted?: boolean }) {
  const [kind, setKind] = useState<'all' | JourneyFinding['kind']>('all')
  const listed = useMemo(() => findings.filter((f) => selected != null || f.id !== worstId), [findings, selected, worstId])
  const kinds = useMemo(() => [...new Set(listed.map((f) => f.kind))], [listed])
  const shown = listed.filter((f) => (selected ? f.pages.includes(selected) : kind === 'all' || f.kind === kind))
  // One prompt for all of them has the first one in it too.
  const inPrompt = !selected && kind === 'all' ? findings : shown
  const allPrompt = useMemo(() => allFindingsPrompt(inPrompt, appUrl), [inPrompt, appUrl])
  if (worstId && listed.length === 0) return null

  return (
    <Section
      title={selected ? `Problems on ${selected}` : worstId ? 'What else to improve' : 'What to improve'}
      action={inPrompt.length > 1 ? <CopyPromptButton text={allPrompt} label={`Copy all ${inPrompt.length} as one prompt`} testId="journey-copy-all" /> : undefined}
    >
      {/* A picked page is a filter already: chips counting every page would disagree with the list. */}
      {kinds.length > 1 && !selected && (
        <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Filter by kind">
          <FilterChip label="All" count={listed.length} active={kind === 'all'} onClick={() => setKind('all')} />
          {kinds.map((k) => (
            <Tooltip key={k} content={KIND_SENTENCE[k]}>
              <FilterChip label={KIND_LABEL[k]} count={listed.filter((f) => f.kind === k).length} active={kind === k} onClick={() => setKind(k)} />
            </Tooltip>
          ))}
        </div>
      )}
      {/* A finger has no hover: the picked chip says its sentence. */}
      {kind !== 'all' && !selected && <p className="mb-2 text-sm text-fg-secondary" data-testid="journey-kind-sentence">{KIND_SENTENCE[kind]}</p>}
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

const SEVERITY_SIGN: Record<JourneyFinding['severity'], 'danger' | 'warn' | 'info'> = { high: 'danger', medium: 'warn', low: 'info' }
const SOURCE_WORDS = { visits: 'seen in real visits', scan: 'found by the site scan', watch: 'found by the live-site watch' } as const

/** The worst problem in the way of people: the page's answer, with the page's one filled button. */
export function WorstFinding({ finding: f, onShow }: { finding: JourneyFinding; /** Shows its page on the map. */ onShow?: () => void }) {
  return (
    <Section title="Where people get stuck">
      <ProblemRows
        testId="journey-worst"
        problems={[
          {
            id: f.id,
            tone: SEVERITY_SIGN[f.severity],
            title: f.title,
            detail: `${f.detail} ${f.suggestion}`,
            action: (variant) => (
              <span className="flex flex-wrap items-center gap-2">
                <CopyPromptButton text={f.prompt} variant={variant === 'primary' ? 'primary' : 'tonal'} label="Copy the prompt to fix it" testId="journey-worst-copy" />
                {onShow ? <Btn kind="quiet" variant="ghost" onClick={onShow}>Show it on the map</Btn> : null}
              </span>
            ),
          },
        ]}
      />
    </Section>
  )
}

function FindingRow({ finding: f }: { finding: JourneyFinding }) {
  return (
    <li className="flex min-w-0 items-start gap-3 py-2.5 first:pt-1 max-sm:flex-wrap">
      <span className="pt-0.5" title={SEVERITY_LABEL[f.severity]}>
        <StatusGlyph tone={SEVERITY_SIGN[f.severity]} />
        <span className="sr-only">{SEVERITY_LABEL[f.severity]}</span>
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium text-fg">{f.title}</p>
        <p className="text-fg-secondary">
          {f.detail} <span className="text-fg">{f.suggestion}</span>
        </p>
        <details className="text-fg-secondary">
          <summary className="inline-flex min-h-8 cursor-pointer items-center hover:text-fg hover:underline max-sm:min-h-11">
            {KIND_LABEL[f.kind]}, {SOURCE_WORDS[KIND_SOURCE[f.kind]]}. Show the prompt
          </summary>
          <pre className="mushi-code-block mushi-code-body max-h-56 overflow-auto whitespace-pre-wrap rounded-md px-3 py-2 text-xs">{f.prompt}</pre>
        </details>
      </div>
      <span className="shrink-0 max-sm:pl-7">
        <CopyPromptButton text={f.prompt} label="Copy prompt" />
      </span>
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
