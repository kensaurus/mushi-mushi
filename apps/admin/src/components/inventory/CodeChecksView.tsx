/**
 * FILE: apps/admin/src/components/inventory/CodeChecksView.tsx
 * PURPOSE: What the checks of the app's map found, one group per check, beside the finding being read: what
 *          is wrong, where, what the check says to do, and Dismiss. A check that found nothing says how it
 *          ended or that it never ran. `?finding=` opens one.
 */

import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { LINK_ACCENT } from '../../lib/chipTone'
import { findingMark, isSuspected, SUSPECTED_HINT } from '../../lib/findingEvidence'
import { gateLabel, ruleLabel } from '../../lib/gateLabels'
import { PANE_FROM_REM } from '../../lib/pageLayout'
import { usePaneList, withParam } from '../../lib/usePaneList'
import { useWideBody } from '../../lib/useWideBody'
import { DismissFindingButton } from '../gates/DismissFindingButton'
import { StatusPill } from '../signal/StatusMark'
import { PaneBody } from '../split/PaneBody'
import { PaneItem } from '../split/PaneItem'
import { PaneGroup } from '../split/PaneList'
import { Btn, RelativeTime } from '../ui'
import { codeCheckGroups, fixWords, gateRunState, severityOf, tabSearch, type MapFinding } from './inventoryView'
import type { MapAction } from './mapActions'

/** The checks of the app's map. Other checks' findings are on Full-stack audit. */
export const APP_MAP_GATES = ['dead_handler', 'mock_leak', 'api_contract', 'crawl', 'status_claim'] as const

export interface GateRun {
  id: string
  gate: string
  status: string
  commit_sha?: string | null
  started_at?: string
}

const FIRST = 40

export function CodeChecksView({ projectId, head, instead, firstStep, findings, others, runs, actions, onDismissed }: {
  projectId: string
  head: ReactNode
  instead: ReactNode
  /** With no map: what is missing and the one step. Null with one. */
  firstStep: ReactNode
  /** Open findings of the map's own checks. */
  findings: readonly MapFinding[]
  /** How many more the risk and setup checks have. */
  others: number
  /** Newest first. */
  runs: readonly GateRun[]
  actions: readonly MapAction[]
  onDismissed: () => void
}) {
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [all, setAll] = useState<ReadonlySet<string>>(new Set())
  const groups = codeCheckGroups(findings).map((g) => ({ ...g, rows: all.has(g.gate) ? g.findings : g.findings.slice(0, FIRST) }))
  const quiet = APP_MAP_GATES.filter((g) => !groups.some((x) => x.gate === g))
  // The old "Out of sync" tab led to what the crawl found.
  const picked = params.get('finding') ?? (params.get('tab') === 'drift' ? (groups.find((g) => g.gate === 'crawl')?.rows[0]?.id ?? null) : null)
  const opened = params.get('finding')
  const show = (id: string | null) => setParams((now) => withParam(withParam(now, 'tab', 'gates'), 'finding', id), { replace: wide !== false || id === null || opened !== null, preventScrollReset: true })
  const inHand = usePaneList<MapFinding>({ rows: groups.flatMap((g) => g.rows), idOf: (f) => f.id, picked, scopeKey: projectId, onPick: show, wide, noun: 'finding' })
  const latest = (gate: string) => runs.find((r) => r.gate === gate)
  const after = (gate: string) => {
    const run = latest(gate)
    const state = run ? gateRunState(run.status) : { mark: 'idle' as const, word: 'Not run yet' }
    return (
      <span className="ml-auto flex items-center gap-3 font-normal text-fg-secondary">
        <StatusPill status={state.mark} label={state.word} strike={false} />
        {run?.started_at ? <span className="whitespace-nowrap tabular-nums text-fg-muted max-sm:hidden"><RelativeTime value={run.started_at} /></span> : null}
      </span>
    )
  }

  const elsewhere = others > 0 ? (
    <p className="px-4 py-3 text-sm text-fg-secondary" data-testid="inventory-other-findings">
      {others} more {others === 1 ? 'finding' : 'findings'} from the risk and setup checks:{' '}
      <Link to="/fullstack-audit" className={LINK_ACCENT}>Front to back check</Link>
    </p>
  ) : null

  return (
    <PaneBody
      bodyRef={bodyRef}
      wide={wide}
      instead={instead ?? (firstStep && findings.length === 0 ? <>{firstStep}{elsewhere}</> : null)}
      id="inventory"
      listName="finding list"
      listRef={inHand.listRef}
      listTestId="inventory-code-groups"
      head={
        <>
          {head}
          {inHand.missing ? <p className="border-b border-rule-subtle px-4 py-3 text-sm text-fg-secondary">The finding in this link is no longer open.</p> : null}
        </>
      }
      list={
        <>
          {groups.map((g) => (
            <PaneGroup key={g.gate} title={gateLabel(g.gate)} count={g.findings.length} after={after(g.gate)}>
              <ul aria-label={`${gateLabel(g.gate)} findings`}>
                {g.rows.map((f) => {
                  const mark = findingMark({ severity: severityOf(f.severity), evidence: f.evidence })
                  return (
                    <PaneItem
                      key={f.id}
                      id={f.id}
                      name={f.message}
                      at={f.created_at}
                      current={wide === true && inHand.rowId === f.id}
                      to={{ search: tabSearch(params, 'gates', { finding: f.id }) }}
                      onPick={() => inHand.pick(f.id)}
                      data-testid="inventory-finding-row"
                    >
                      <StatusPill status={mark.status} label={mark.word} title={isSuspected(f) ? SUSPECTED_HINT : undefined} />
                      {f.rule_id ? <span>{ruleLabel(f.rule_id)}</span> : null}
                      {f.file_path ? <code className="min-w-0 truncate">{where(f)}</code> : null}
                    </PaneItem>
                  )
                })}
              </ul>
              {g.rows.length < g.findings.length ? (
                <div className="border-b border-rule-subtle px-4 py-1.5">
                  <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setAll((s) => new Set(s).add(g.gate))}>
                    Show {g.findings.length - FIRST} more
                  </Btn>
                </div>
              ) : null}
            </PaneGroup>
          ))}
          <div data-testid="inventory-gate-status">
            {quiet.map((g) => <PaneGroup key={g} title={gateLabel(g)} count={0} after={after(g)}>{null}</PaneGroup>)}
          </div>
          {elsewhere}
        </>
      }
      label="The selected finding"
      itemId={inHand.rowId}
      pane={inHand.row ? (
        <FindingPane finding={inHand.row} gone={inHand.gone} projectId={projectId} run={runs.find((r) => r.id === inHand.row?.gate_run_id)} action={actions.find((a) => a.nodeId !== null && a.nodeId === inHand.row?.node_id)} onDismissed={(id) => { inHand.settled(id); show(null); onDismissed() }} />
      ) : (
        <p className="max-w-reading text-sm text-fg-secondary" data-testid="inventory-no-findings">
          No open findings from the user-story and route checks.
        </p>
      )}
      back={opened && !inHand.missing ? { label: 'Back to findings', noun: 'finding', onBack: () => show(null), onPrevious: inHand.onPrevious, onNext: inHand.onNext } : null}
    />
  )
}

const where = (f: MapFinding) => `${f.file_path}${f.line == null ? '' : `:${f.line}`}`

function FindingPane({ finding: f, gone, projectId, run, action, onDismissed }: { finding: MapFinding; gone: boolean; projectId: string; run?: GateRun; action?: MapAction; onDismissed: (id: string) => void }) {
  const [params] = useSearchParams()
  const mark = findingMark({ severity: severityOf(f.severity), evidence: f.evidence })
  const fix = fixWords(f.suggested_fix)
  // A crawl finding's `file_path` is the page it opened, not a file in the repo.
  const inRepo = Boolean(f.file_path) && f.gate !== 'crawl'
  return (
    <article className="flex min-w-0 flex-col gap-4 text-sm" data-testid="inventory-finding">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-secondary">
          <StatusPill status={mark.status} label={mark.word} />
          <span>{f.gate ? gateLabel(f.gate) : 'Check'}</span>
        </p>
        <h3 className="max-w-reading text-lg leading-7 font-semibold text-fg text-pretty wrap-break-word">{f.message}</h3>
        {isSuspected(f) ? <p className="max-w-reading text-fg-secondary">{SUSPECTED_HINT}</p> : null}
        {gone ? <p role="status" className="text-fg-secondary">This finding is no longer open.</p> : null}
      </header>
      {fix ? (
        <section aria-label="What to do" className="flex flex-col gap-1">
          <h4 className="font-semibold text-fg">What to do</h4>
          <p className="max-w-reading text-fg wrap-break-word">{fix}</p>
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {inRepo ? (
          <Btn
            external
            kind="open"
            size="sm"
            variant="ghost"
            // GitHub's code search needs /search?q=…; `noopener` so a hostile finding cannot reach this window.
            onClick={() => window.open(`https://github.com/search?q=${encodeURIComponent(`${f.file_path}${f.line ? ` line ${f.line}` : ''}`)}&type=code`, '_blank', 'noopener,noreferrer')}
          >
            Open file
          </Btn>
        ) : null}
        {gone ? null : <DismissFindingButton projectId={projectId} findingId={f.id} onDismissed={() => onDismissed(f.id)} />}
      </div>
      <dl
        // mushi-mushi-allowlist: label column / value column, so the values start at one x
        className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5">
        {f.file_path ? <><dt className="text-fg-secondary">{inRepo ? 'File' : 'Page'}</dt><dd className="text-fg"><code className="wrap-anywhere">{where(f)}</code></dd></> : null}
        {action ? (
          <>
            <dt className="text-fg-secondary">Action</dt>
            <dd><Link to={{ search: tabSearch(params, 'tree', { action: action.id }) }} className={LINK_ACCENT}>{action.title}</Link></dd>
          </>
        ) : null}
        {f.rule_id ? <><dt className="text-fg-secondary">Rule</dt><dd className="text-fg">{ruleLabel(f.rule_id)} <code className="text-xs text-fg-secondary">{f.rule_id}</code></dd></> : null}
        {f.created_at ? <><dt className="text-fg-secondary">Found</dt><dd className="text-fg"><RelativeTime value={f.created_at} />{run?.commit_sha ? <> on commit <code>{run.commit_sha.slice(0, 7)}</code></> : null}</dd></> : null}
      </dl>
    </article>
  )
}
