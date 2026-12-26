/**
 * FILE: apps/admin/src/components/fullstack-audit/CheckPane.tsx
 * PURPOSE: The check in hand (Full-stack audit): how its newest run ended, what it looks at, and every
 *          open finding with its file and line, a fix prompt and Dismiss, on every plan (ADR 0018). A
 *          `spend_cap_unset` finding gets the one-click "Apply suggested caps". A run that could not
 *          finish, or an old one, is never a pass.
 */

import { useState } from 'react'
import { findingMark, isSuspected, SUSPECTED_HINT } from '../../lib/findingEvidence'
import { pluralizeWithCount } from '../../lib/format'
import { spendCapSuggestion, type CheckGroup } from '../../lib/gateFindings'
import { gateInfo, gateLabel, ruleLabel } from '../../lib/gateLabels'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT } from '../../lib/statusWords'
import { ApplySuggestedCapsButton } from '../gates/ApplySuggestedCapsButton'
import { checkFindingsFixPrompt, CopyFixPromptButton, CopyPromptButton } from '../gates/CopyFixPromptButton'
import { DismissFindingButton } from '../gates/DismissFindingButton'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { Btn, RelativeTime } from '../ui'
import { checksLine, checkWord, daysOld } from './checkWords'

type Finding = CheckGroup['findings'][number]

export function CheckPane({ projectId, group: g, onChanged }: { projectId: string; group: CheckGroup; onChanged: () => void }) {
  const info = gateInfo(g.gate)
  const word = checkWord(g)
  const days = daysOld(g)
  const parts = byRule(g.findings)
  const hasCaps = g.findings.some((f) => spendCapSuggestion(f) !== null)
  // The schema check's findings live here: a button to this same page would go nowhere.
  const owner = info?.page && !info.page.to.startsWith('/fullstack-audit') ? info.page : null
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="audit-check" data-check={g.gate}>
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={STATUS_WORD_MARK[word]} label={STATUS_WORD_TEXT[word]} />
          <span>
            Last run {g.ranAt ? <RelativeTime value={g.ranAt} /> : 'at an unknown time'}
            {g.commitSha ? <> on commit <code>{g.commitSha.slice(0, 7)}</code></> : null}
          </span>
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-anywhere">{gateLabel(g.gate)}</h3>
        {info ? <p className="max-w-reading text-sm text-fg-secondary">{checksLine(gateLabel(g.gate), info.checks)}</p> : null}
        {g.status === 'error' ? <p className="max-w-reading text-sm text-fg">This run could not finish, so its result is unknown.</p> : null}
        {g.stale && days !== null ? <p className="max-w-reading text-sm text-fg">This result is {pluralizeWithCount(days, 'day')} old: run it again before acting on it.</p> : null}
        {g.open === 0 && g.status === 'fail' ? <p className="max-w-reading text-sm text-fg">The run failed and listed no finding.</p> : null}
      </header>

      {g.open > 0 || owner ? (
        <div className="flex flex-wrap items-center gap-2">
          {g.open > 1 ? (
            <CopyPromptButton variant={hasCaps ? 'tonal' : 'primary'} text={checkFindingsFixPrompt(g.findings)} label={`Fix all ${g.open.toLocaleString()}: copy prompt`} testId="copy-check-fix-all" />
          ) : g.open === 1 ? (
            <CopyFixPromptButton variant={hasCaps ? 'tonal' : 'primary'} finding={g.findings[0]!} />
          ) : null}
          {owner ? <Btn kind="open" size="sm" variant="ghost" to={owner.to}>{owner.label}</Btn> : null}
        </div>
      ) : null}

      {parts.map((p) => (
        <PanePart key={p.key} title={p.title}>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
            <StatusPill status={p.mark} label={p.word} title={p.suspected ? SUSPECTED_HINT : p.rule ?? undefined} />
            <span>{pluralizeWithCount(p.findings.length, 'finding')}</span>
          </p>
          <FindingRows projectId={projectId} findings={p.findings} only={g.open === 1} onChanged={onChanged} />
        </PanePart>
      ))}
      {g.open === 0 && g.status !== 'error' && g.status !== 'fail' ? <p className="text-sm text-fg-secondary">Nothing was open in this run.</p> : null}
    </article>
  )
}

interface RulePart {
  key: string
  title: string
  rule: string | null
  mark: RunStatus
  word: string
  suspected: boolean
  findings: Finding[]
}

/** The findings under what they break, worst first. One rule at two severities is two parts. */
function byRule(findings: readonly Finding[]): RulePart[] {
  const parts = new Map<string, RulePart>()
  for (const f of findings) {
    const suspected = isSuspected(f)
    // The page counts errors, warnings and notes, so a finding says which of them it is.
    const word = suspected ? findingMark({ severity: 'info', evidence: f.evidence }).word : f.severity === 'error' ? 'Error' : f.severity === 'warn' ? 'Warning' : 'Note'
    const rule = f.rule_id ?? null
    const key = `${word}:${rule ?? ''}`
    const part = parts.get(key)
    if (part) part.findings.push(f)
    else parts.set(key, { key, title: rule ? ruleLabel(rule) : 'What it found', rule, mark: findingMark({ severity: f.severity === 'error' || f.severity === 'warn' ? f.severity : 'info', evidence: f.evidence }).status, word, suspected, findings: [f] })
  }
  return [...parts.values()]
}

const FIRST = 10

function FindingRows({ projectId, findings, only, onChanged }: {
  projectId: string
  findings: readonly Finding[]
  /** The check's one finding: its prompt is the pane's own button. */
  only: boolean
  onChanged: () => void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? findings : findings.slice(0, FIRST)
  return (
    <>
      <ul className="flex flex-col">
        {shown.map((f) => {
          const caps = spendCapSuggestion(f)
          return (
            <li key={f.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-rule-subtle py-2.5 text-sm first:pt-0 last:border-b-0" data-testid="gate-finding-row">
              <span className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
                <span className="max-w-reading text-fg wrap-anywhere">{f.message}</span>
                {f.file_path ? <code className="text-fg-secondary wrap-anywhere">{f.file_path}{f.line == null ? '' : `:${f.line}`}</code> : null}
              </span>
              <span className="flex flex-wrap items-center gap-2 empty:hidden">
                {caps ? <ApplySuggestedCapsButton projectId={projectId} values={caps} /> : null}
                {only ? null : <CopyFixPromptButton finding={f} />}
                <DismissFindingButton projectId={projectId} findingId={f.id} onDismissed={onChanged} />
              </span>
            </li>
          )
        })}
      </ul>
      {findings.length > FIRST ? (
        <Btn kind="open" glyph="none" size="sm" variant="ghost" className="self-start" onClick={() => setAll((on) => !on)}>
          {all ? 'Show fewer' : `Show ${(findings.length - FIRST).toLocaleString()} more`}
        </Btn>
      ) : null}
    </>
  )
}
