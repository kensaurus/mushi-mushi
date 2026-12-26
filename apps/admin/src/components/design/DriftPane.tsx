/**
 * FILE: apps/admin/src/components/design/DriftPane.tsx
 * PURPOSE: The drift check (Design system): the score of the newest scan and what it covered, a new scan,
 *          the score over time, how it is made per rule, and what happens when it is too high. No score
 *          reads "Not scored" with the reason, never 0: that would claim a codebase that follows the design.
 *          The rules and the settings are changed in drawers. Owners and admins can also send the newest
 *          scan's findings to an agent, since the automatic fix only acts on new ones.
 *
 * Data: POST /v1/admin/projects/:id/design/dispatch-findings → DesignFindingsDispatchResult
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { LINK_ACCENT } from '../../lib/chipTone'
import { pluralizeWithCount } from '../../lib/format'
import type { DesignActionSettingsView, DesignFindingsDispatchResult, DesignPlaneResponse, DevianceBreakdownEntry, DevianceRun } from '../../lib/recipeTypes'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT } from '../../lib/statusWords'
import { apiFetchMutate } from '../../lib/supabase'
import type { PageDataState } from '../../lib/usePageData'
import { ConfirmDialog } from '../ConfirmDialog'
import { StatusPill } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { Btn, DataTableCell, DataTableHead, ErrorAlert, RelativeTime } from '../ui'
import { HelpNote } from '../ui/HelpNote'
import { driftState, staleDays } from './designStates'
import { ruleLabel } from './designTokens'
import { DriftActionsDrawer } from './DriftActionsDrawer'
import { DriftTrend, driftChecks } from './DriftTrend'

/** Files sent per click; the server allows 1–20. */
const FILES_PER_SEND = 5

/** One plain sentence for what a send did. */
function describeFindingsDispatch(r: DesignFindingsDispatchResult): string {
  if (r.action === 'no_scan') return 'There is no finished scan yet. Run a scan first.'
  if (r.action === 'budget_reached') return `Nothing sent: ${r.reason ?? "the app's auto-fix limits are reached for today"}`
  const sent = r.sent ?? []
  const left = r.remainingFiles ?? 0
  const tokenFiles = r.skipped?.tokenDefinition ?? 0
  const skippedNote = tokenFiles > 0 ? ` ${tokenFiles} finding${tokenFiles === 1 ? '' : 's'} in token files were left out.` : ''
  if (sent.length === 0) return `Nothing to send: every file with findings already has an open report.${skippedNote}`
  const refused = sent.filter((s) => s.refused)
  const queued = sent.length - refused.length
  const parts = [`Sent ${queued} file${queued === 1 ? '' : 's'} to the agent.`]
  if (refused.length > 0) parts.push(`${refused.length} not started: ${refused[0].refused?.message ?? 'refused'}.`)
  if (left > 0) parts.push(`${left} more file${left === 1 ? '' : 's'} left.`)
  return parts.join(' ') + skippedNote
}

function notScoredReason(run: DevianceRun | null): string {
  if (!run) return 'No drift check has run for this app.'
  if (run.error) return run.error
  if (run.status === 'running') return 'The scan is still running.'
  if (run.scannedFiles === 0) return 'The scan matched no files, so there was nothing to judge.'
  return 'No enabled rule had anything to judge.'
}

/** What the score does by itself, in one sentence. */
function actionsSentence(s: DesignActionSettingsView): string {
  if (!s.failCi && !s.autofix) return 'Nothing happens by itself when the score rises.'
  const does = [s.failCi ? 'your CI check fails' : null, s.autofix ? 'a fix starts for new drift' : null].filter(Boolean).join(' and ')
  return `Above ${s.threshold}, ${does}.`
}

interface DriftPaneProps {
  projectId: string
  deviance: DesignPlaneResponse['deviance']
  rules: DesignPlaneResponse['rules']
  /** Files with stored findings: what can be sent to an agent. */
  files: number
  running: boolean
  /** Left out for someone who may only look at the app. */
  onRun?: () => void
  /** The scan is the page's next step. */
  runFirst: boolean
  settings: PageDataState<DesignActionSettingsView>
  onRules: () => void
  /** How the last scan started here ended, where the page's own line is out of sight (a phone). */
  notice: string | null
}

export function DriftPane({ projectId, deviance, rules, files, running, onRun, runFirst, settings, onRules, notice }: DriftPaneProps) {
  const [changing, setChanging] = useState(false)
  const run = deviance.latest
  const word = driftState(run, running)
  const old = staleDays(run)
  const score = run && typeof run.score === 'number' && Number.isFinite(run.score) ? Math.round(run.score) : null
  const checks = driftChecks(deviance.trend)
  const on = rules.filter((r) => r.enabled).length
  const own = rules.filter((r) => r.fromManifest).length
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="design-drift">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={STATUS_WORD_MARK[word.state]} label={STATUS_WORD_TEXT[word.state]} />
          {run?.completedAt ? (
            <span>
              Scanned <RelativeTime value={run.completedAt} />
              {run.commitSha ? <> on commit <code title={run.commitSha}>{run.commitSha.slice(0, 7)}</code></> : null}
            </span>
          ) : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg">Drift check</h3>
        <p className="max-w-reading text-sm text-fg-secondary">How much of your code uses colours, sizes or fonts that are not in your design.</p>
      </header>

      <div className="flex min-w-0 flex-col gap-1.5" data-testid="deviance-score">
        {score === null ? (
          <>
            <p className="text-lg font-semibold text-fg">Not scored</p>
            <p className="max-w-reading text-sm text-fg-secondary wrap-anywhere">{notScoredReason(run)}</p>
          </>
        ) : (
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-fg-secondary">
            <span className="text-3xl font-semibold tabular-nums text-fg">{score}</span>
            of 100, lower is better
          </p>
        )}
        {run && run.scannedFiles > 0 ? (
          <p className="text-sm tabular-nums text-fg-secondary">
            {run.scannedFiles.toLocaleString()} of {run.matchedFiles.toLocaleString()} files read, {run.scannedLines.toLocaleString()} lines, {pluralizeWithCount(run.storedFindings, 'finding')} stored
          </p>
        ) : null}
        {run?.truncated ? <p className="max-w-reading text-sm text-fg" role="note">The scan stopped early at its size limit, so the score covers only the files it read.</p> : null}
        {old !== null ? <p className="max-w-reading text-sm text-fg">This result is {pluralizeWithCount(old, 'day')} old: run the check again before acting on it.</p> : null}
        {notice ? <p role="status" className="max-w-reading text-sm text-fg">{notice}</p> : null}
      </div>

      <div className="flex flex-wrap items-start gap-2">
        {onRun ? (
          <Btn kind="run" size="sm" variant={runFirst ? 'primary' : 'ghost'} onClick={onRun} loading={running} disabled={running} title={running ? 'A check is already running' : 'Read your token files again, then look for code that uses values outside them'}>
            Check for drift
          </Btn>
        ) : null}
        {settings.data?.canEdit && files > 0 ? <SendFindings projectId={projectId} autofixOn={settings.data.autofixEnabled} /> : null}
      </div>

      {checks.length > 1 && checks.some((c) => c.score !== null) ? (
        <PanePart title="The last checks">
          <DriftTrend checks={deviance.trend} />
        </PanePart>
      ) : null}

      {run && run.breakdown.length > 0 ? (
        <PanePart title="How the score is made">
          <Breakdown rows={run.breakdown} />
          <HelpNote label="What the columns mean">
            Density is findings per 1,000 lines. For contrast it is the share of pairs that fail. A penalty of 100% is the most one rule can add.
          </HelpNote>
        </PanePart>
      ) : null}

      <PanePart title="Drift rules">
        <p className="max-w-reading text-sm text-fg-secondary">
          {on} of {pluralizeWithCount(rules.length, 'rule')} {on === 1 ? 'is' : 'are'} on. {own === 0 ? 'All are the Mushi Mushi defaults.' : `${own} ${own === 1 ? 'comes' : 'come'} from your mushi.recipe.json.`}
        </p>
        <span><Btn kind="open" size="sm" variant="ghost" onClick={onRules}>See the drift rules</Btn></span>
      </PanePart>

      <PanePart title="When the score is too high">
        {settings.data ? (
          <>
            <p className="max-w-reading text-sm text-fg-secondary">{actionsSentence(settings.data)}</p>
            {settings.data.autofix && !settings.data.autofixEnabled ? (
              <p className="max-w-reading text-sm text-fg" role="note">
                Autofix is off for this app, so no fix starts. <Link to="/integrations/config" className={LINK_ACCENT}>Turn it on in Integrations</Link>
              </p>
            ) : null}
            <span><Btn kind="open" size="sm" variant="ghost" onClick={() => setChanging(true)}>{settings.data.canEdit ? 'Change what happens' : 'See what happens'}</Btn></span>
          </>
        ) : settings.error ? (
          <ErrorAlert title="These settings could not be read" message={settings.error} onRetry={settings.reload} />
        ) : (
          <p role="status" className="text-sm text-fg-secondary">Reading the settings</p>
        )}
      </PanePart>
      {changing ? <DriftActionsDrawer projectId={projectId} score={score} settings={settings} onClose={() => setChanging(false)} /> : null}
    </article>
  )
}

const SEVERITY_WORD = { error: 'Error', warn: 'Warning', info: 'Note' } as const

function Breakdown({ rows }: { rows: readonly DevianceBreakdownEntry[] }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr>
          <DataTableHead>Rule</DataTableHead>
          <DataTableHead align="right">Found</DataTableHead>
          <DataTableHead align="right">Density</DataTableHead>
          <DataTableHead align="right">Penalty</DataTableHead>
        </tr>
      </thead>
      <tbody>
        {rows.map((b) => (
          <tr key={b.rule} className="border-t border-rule-subtle align-baseline">
            <DataTableCell>
              <span className="block text-sm text-fg">{ruleLabel(b.rule)}</span>
              <span className="block text-sm text-fg-secondary">{!b.enabled ? 'Off' : !b.applicable ? 'Nothing to judge' : SEVERITY_WORD[b.severity]}</span>
            </DataTableCell>
            <DataTableCell align="right"><span className="text-sm tabular-nums">{b.count.toLocaleString()}</span></DataTableCell>
            <DataTableCell align="right"><span className="text-sm tabular-nums">{b.density === null ? 'None' : b.density.toFixed(2)}</span></DataTableCell>
            <DataTableCell align="right"><span className="text-sm tabular-nums">{Math.round(b.penalty * 100)}%</span></DataTableCell>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function SendFindings({ projectId, autofixOn }: { projectId: string; autofixOn: boolean }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ ok: boolean; text: string } | null>(null)
  const send = async () => {
    setBusy(true)
    setDone(null)
    try {
      const res = await apiFetchMutate<DesignFindingsDispatchResult>(`/v1/admin/projects/${projectId}/design/dispatch-findings`, { method: 'POST', body: JSON.stringify({ maxFiles: FILES_PER_SEND }) })
      setDone(res.ok && res.data ? { ok: true, text: describeFindingsDispatch(res.data) } : { ok: false, text: res.error?.message ?? 'The findings could not be sent.' })
    } finally {
      setBusy(false)
      setAsking(false)
    }
  }
  return (
    <>
      <Btn kind="send" size="sm" variant="ghost" onClick={() => setAsking(true)} disabled={busy || !autofixOn} title={autofixOn ? "Send the latest scan's findings to an agent" : 'Turn on Autofix first'}>
        Send findings to agent
      </Btn>
      {done?.ok ? <p role="status" className="basis-full text-sm text-fg">{done.text}</p> : null}
      {done && !done.ok ? <div className="basis-full"><ErrorAlert title="The findings were not sent" message={done.text} /></div> : null}
      {asking ? (
        <ConfirmDialog
          confirmKind="send"
          title="Send design findings to an agent?"
          body={`Mushi Mushi opens one report for each of up to ${FILES_PER_SEND} files from the latest scan and starts a fix for each. Token files are never sent. Autofix's spend and per-day caps apply.`}
          confirmLabel="Send findings"
          loading={busy}
          onConfirm={send}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </>
  )
}
