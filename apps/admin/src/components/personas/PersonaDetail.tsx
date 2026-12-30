/**
 * FILE: apps/admin/src/components/personas/PersonaDetail.tsx
 * PURPOSE: The persona studio's two halves (ADR 0073): a persona as one line of the list, and the
 *          chosen one with room beside it: how its tests went, who it is, the window its visitor gets
 *          and the words the visitor reads. Edit is quiet and Delete waits in the menu.
 */

import type { ReactNode } from 'react'
import { Btn, Sparkline } from '../ui'
import { Details } from '../ui/Details'
import { formatRelative } from '../ui/metrics'
import { MoreActionsMenu } from '../signal/MoreActionsMenu'
import { Sign } from '../signal/Sign'
import { StatusMark } from '../signal/StatusMark'
import { formatSeconds } from '../../lib/freshEyes'
import {
  DEVICE_LABEL,
  EXPERTISE_LABEL,
  formatUsd,
  languageName,
  lastResult,
  NEED_LABEL,
  personaViewport,
  sortNeeds,
  ttfvSeries,
  type Persona,
} from '../../lib/personas'
import { PersonaAvatar } from './PersonaAvatar'
import { VisitorDots } from './TestDots'
import { ViewportSketch } from './ViewportSketch'

/** A last test in two or three words, for the list's state column; the whole sentence is on hover and in the pane. */
const SHORT: Readonly<Record<string, string>> = {
  'Waiting for your computer': 'Waiting',
  'A test is running': 'Running',
  'The last test did not run': 'Did not run',
  'No finished test yet': 'None finished',
  'Looked around only': 'Looked around',
}

/** The mark beside a result: half filled where only some visitors reached the goal, as "Partly checked" is on Promises. */
function ResultMark({ status }: { status: ReturnType<typeof lastResult>['status'] }) {
  return status === 'partly' ? <Sign char="◐" textless className="size-3! shrink-0 text-fg" /> : <StatusMark status={status} className="shrink-0" />
}

export function PersonaResult({ persona }: { persona: Persona }) {
  const result = lastResult(persona.runs ?? [])
  const first = result.text.split(' · ')[0]!
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-sm text-fg-secondary" title={result.text}>
      <ResultMark status={result.status} />
      <span className="truncate">{SHORT[first] ?? first.replace('Reached the goal', 'Goal')}</span>
    </span>
  )
}

/** The device, and the language when it is not English: the pane names both. */
export const personaHolds = (p: Persona) => (p.locale.toLowerCase().startsWith('en') ? DEVICE_LABEL[p.device] : `${DEVICE_LABEL[p.device]} · ${languageName(p.locale)}`)

/** One persona on a narrow screen: a row to press; the persona then has the page. */
export function PersonaRow({ persona, onPick }: { persona: Persona; onPick: () => void }) {
  return (
    <li className="border-b border-rule-subtle" data-pane-row={persona.id} data-testid="persona-row">
      <button
        type="button"
        onClick={onPick}
        className="group flex min-h-14 w-full min-w-0 items-center gap-3 px-4 py-2 text-left hover:bg-surface-overlay/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50"
      >
        <PersonaAvatar persona={persona} size="md" decorative />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-semibold text-pretty text-fg">{persona.name}</span>
          <span className="text-xs text-fg-secondary">{personaHolds(persona)}</span>
          <PersonaResult persona={persona} />
        </span>
        <span aria-hidden="true" className="shrink-0 text-fg-muted">
          ›
        </span>
      </button>
    </li>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-fg-secondary">{label}</dt>
      <dd className="text-sm text-fg">{children}</dd>
    </div>
  )
}

export function PersonaDetail({ persona, gone = false, canEdit, leads, onEdit, onDelete }: { persona: Persona; /** Deleted elsewhere while it was read here. */ gone?: boolean; canEdit: boolean; /** Testing is the page's filled button: Add a test person is not shown, or is off. */ leads: boolean; onEdit: () => void; onDelete: () => void }) {
  const runs = persona.runs ?? []
  const series = ttfvSeries(runs)
  const needs = sortNeeds(persona.accessibility)
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="persona-detail">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="group flex min-w-0 flex-1 basis-64 items-center gap-3">
          <PersonaAvatar persona={persona} size="lg" />
          <div className="min-w-0">
            <h3 className="text-xl leading-7 font-semibold tracking-tight text-pretty text-fg">{persona.name}</h3>
            <p className="text-sm text-fg-secondary">{persona.goal ? `Came to ${persona.goal}` : 'Tries the goal you type on the test page'}</p>
          </div>
        </div>
        {gone ? (
          <p role="status" className="basis-full text-sm text-fg-secondary">
            This persona was deleted. Its past tests keep it.
          </p>
        ) : canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Btn kind="open" variant={leads ? 'primary' : 'ghost'} className="max-sm:w-full" to={`/first-user-test?persona=${encodeURIComponent(persona.id)}`}>
            Test with this person
          </Btn>
          <Btn kind="save" glyph="edit" variant="ghost" onClick={onEdit} aria-label={`Edit ${persona.name}`}>
            Edit
          </Btn>
          <MoreActionsMenu label={persona.name} testId="persona-more" actions={[{ key: 'delete', label: 'Delete', onSelect: onDelete, danger: true, testId: 'persona-delete' }]} />
        </div>
        ) : null}
      </div>

      <section aria-label="Its tests" className="flex flex-col gap-2 border-t border-rule-subtle pt-4" data-testid="persona-history">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h4 className="text-sm font-semibold text-fg">Its tests</h4>
          {series.length > 1 && (
            <span className="flex items-center gap-2 text-xs text-fg-secondary">
              Time to first value
              <span className="text-accent-foreground">
                <Sparkline values={series} width={120} height={24} ariaLabel={`Time to first value over ${series.length} tests, oldest to newest: ${series.map((s) => formatSeconds(s)).join(', ')}`} />
              </span>
            </span>
          )}
        </div>
        {runs.length === 0 ? (
          <p className="text-sm text-fg-secondary">No tests yet. The first one shows here when it ends.</p>
        ) : (
          <>
            <p className="text-base text-fg">{lastResult(runs).text}</p>
            <VisitorDots runs={runs} />
            <Details summary={`All ${runs.length === 1 ? 'results' : `${runs.length} results`}`} testId="persona-results">
              <ul className="divide-y divide-rule-subtle">
                {runs.map((r) => {
                  const result = lastResult([r])
                  return (
                    <li key={r.local_run_id} className="flex min-h-9 flex-wrap items-center gap-x-2 text-sm text-fg">
                      <ResultMark status={result.status} />
                      <span className="min-w-0 flex-1">{result.text}</span>
                      <span className="shrink-0 text-xs text-fg-secondary">{formatRelative(r.started_at)}</span>
                    </li>
                  )
                })}
              </ul>
            </Details>
          </>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-4 border-t border-rule-subtle pt-4">
        <ViewportSketch device={persona.device} accessibility={persona.accessibility} />
        <dl className="grid min-w-0 flex-1 basis-72 grid-cols-2 gap-x-6 gap-y-3 @3xl:grid-cols-3" aria-label="Who they are">
          <Fact label="Screen">{personaViewport(persona).label}</Fact>
          <Fact label="Reads">
            {languageName(persona.locale)} ({persona.locale})
          </Fact>
          <Fact label="Knows apps like this">{EXPERTISE_LABEL[persona.expertise]}</Fact>
          <Fact label="Needs">{needs.length > 0 ? needs.map((n) => NEED_LABEL[n]).join(', ') : 'Nothing special'}</Fact>
          <Fact label="Patience">Gives up after ~{persona.patienceSteps} steps</Fact>
          <Fact label="AI cost">At most {formatUsd(persona.costCapUsd)} a test</Fact>
        </dl>
      </div>

      <section aria-label="What the visitor reads" className="flex flex-col gap-1 border-t border-rule-subtle pt-4">
        <h4 className="text-sm font-semibold text-fg">What the visitor reads</h4>
        <p className="max-w-prose text-sm leading-relaxed text-fg-secondary">{persona.brief}</p>
      </section>
    </div>
  )
}
