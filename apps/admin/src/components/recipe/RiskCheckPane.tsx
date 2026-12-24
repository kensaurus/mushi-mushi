/**
 * FILE: apps/admin/src/components/recipe/RiskCheckPane.tsx
 * PURPOSE: The risk check in hand (App blueprint): what is wrong, what the check prevents, and the fix:
 *          one prompt for all of it, and one per finding. The dependency check has its table of upgrades
 *          instead (DependencyHolesTable). A check that never ran is never shown as passing.
 */

import { useState, type ReactNode } from 'react'
import { SUSPECTED_HINT } from '../../lib/findingEvidence'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { StatusPill } from '../signal/StatusMark'
import { Btn, RelativeTime } from '../ui'
import { Details } from '../ui/Details'
import { HelpNote } from '../ui/HelpNote'
import { DependencyHolesTable } from './DependencyHolesTable'
import { fixAllHolesPrompt, holesSplit, holesSplitWords, type HoleRow } from './dependencyHoles'
import { DEPENDENCY_RULE } from './recipeVerdict'
import { checkFixPrompt, findingPlace, riskCheckCause, riskCheckMark, type RiskCheck } from './riskChecks'

export function PanePart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2 border-t border-rule-subtle pt-3">
      <h4 className="text-sm font-semibold text-fg">{title}</h4>
      {children}
    </section>
  )
}

export function RiskCheckPane({ check, holes, locked, running, onRun }: {
  check: RiskCheck
  /** Open dependency holes as rows (dev-only included, worst first); null while unread. */
  holes: HoleRow[] | null
  /** Why the checks cannot be run from here; null when they can. */
  locked: string | null
  running: boolean
  onRun: () => void
}) {
  const mark = riskCheckMark(check)
  const found = check.state === 'finding'
  const upgrades = found && check.ruleId === DEPENDENCY_RULE && holes && holes.length > 0 ? holes : null
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="risk-check" data-rule={check.ruleId}>
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={mark.status} label={mark.label} />
          {check.checkedAt ? <span>Checked <RelativeTime value={check.checkedAt} /></span> : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-anywhere">{check.title}</h3>
        <p className="max-w-reading text-sm text-fg wrap-break-word">{[riskCheckCause(check), upgrades ? shipWords(upgrades) : ''].filter(Boolean).join(' ')}</p>
        {check.prevents ? <p className="max-w-reading text-sm text-fg-secondary"><span className="font-medium">What it prevents:</span> {check.prevents}</p> : null}
        {mark.label === 'Suspected' ? <HelpNote label="What suspected means" className="text-sm">{SUSPECTED_HINT}</HelpNote> : null}
      </header>

      {check.state === 'error' ? (
        <>
          {locked ? <p className="text-sm text-fg-secondary">{locked}</p> : (
            <div>
              <Btn kind="run" size="sm" variant="primary" onClick={onRun} loading={running} disabled={running}>
                Run again
              </Btn>
            </div>
          )}
          <Details summary="Details">
            <p className="text-sm text-fg wrap-anywhere">{check.reason}</p>
          </Details>
        </>
      ) : upgrades ? (
        <div>
          <CopyPromptButton variant="primary" text={fixAllHolesPrompt(upgrades)} label="Fix all: copy prompt" title="One prompt for your editor that makes every upgrade below" testId="copy-fix-all-holes" />
        </div>
      ) : found && check.findings.length > 0 ? (
        <div>
          <CopyPromptButton variant="primary" text={checkFixPrompt(check)} label={check.findings.length > 1 ? 'Copy one prompt for all' : 'Copy fix prompt'} testId="copy-check-prompt" />
        </div>
      ) : null}

      {upgrades ? (
        <PanePart title="Upgrades to make">
          <DependencyHolesTable rows={upgrades} />
        </PanePart>
      ) : found && check.findings.length > 0 ? (
        <PanePart title="What it found">
          <Findings findings={check.findings} />
        </PanePart>
      ) : null}
    </article>
  )
}

/** "2 ship to your users, 2 are development-only." Empty when every one ships. */
export function shipWords(rows: readonly HoleRow[]): string {
  const words = holesSplitWords(holesSplit(rows))
  return words ? `${words}.` : ''
}

const SHOWN = 20

/** Each finding in full, with its place, its fix and, where there are several, a prompt of its own. */
function Findings({ findings }: { findings: RiskCheck['findings'] }) {
  const [all, setAll] = useState(false)
  const shown = all ? findings : findings.slice(0, SHOWN)
  return (
    <>
      <ul className="flex flex-col" data-testid="radar-findings">
        {shown.map((f) => {
          const place = findingPlace(f)
          return (
            <li key={f.id} className="flex flex-col items-start gap-1 border-b border-rule-subtle py-2.5 text-sm first:pt-0 last:border-b-0">
              <span className="max-w-reading text-fg wrap-anywhere">{f.message}</span>
              {place ? <code className="text-fg-secondary wrap-anywhere">{place}</code> : null}
              {f.fix ? <span className="max-w-reading text-fg-secondary wrap-anywhere"><span className="font-medium">Fix:</span> {f.fix}</span> : null}
              {f.fix && findings.length > 1 ? <CopyPromptButton text={`${f.message}\n\nFix: ${f.fix}`} label="Copy fix prompt" testId="copy-finding-prompt" /> : null}
            </li>
          )
        })}
      </ul>
      {findings.length > SHOWN ? (
        <Btn kind="open" glyph="none" size="sm" variant="ghost" className="self-start" onClick={() => setAll((on) => !on)}>
          {all ? 'Show fewer' : `Show ${findings.length - SHOWN} more`}
        </Btn>
      ) : null}
    </>
  )
}
