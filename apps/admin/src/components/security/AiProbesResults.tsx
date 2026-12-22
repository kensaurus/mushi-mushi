/**
 * FILE: apps/admin/src/components/security/AiProbesResults.tsx
 * PURPOSE: "What the last probe run did" (ADR 0107), shared by the Probes view on /security and the
 *          probes setup in Settings › Security (console IA r13). Results and their actions only.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, CodeValue, Section } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'
import { HelpNote } from '../ui/HelpNote'
import { OUTCOME_LABEL, groupResults, imageFormsLine, probeLabel, type AiProbesResponse, type ProbeResultView } from '../../lib/aiProbesView'

function asksAboutTools(r: ProbeResultView): boolean {
  return r.outcome === 'needs_you' && r.rule === 'probe_tool_call' && r.reason.startsWith('No tool call in the reply')
}

function ResultRow({ r, action }: { r: ProbeResultView; action?: ReactNode }) {
  return (
    <li className="py-2" data-testid="ai-probes-result">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={OUTCOME_LABEL[r.outcome].tone}>{OUTCOME_LABEL[r.outcome].label}</Badge>
        <span className="font-medium text-fg">{probeLabel(r.id)}</span>
      </div>
      <p className="mt-1 text-sm text-fg-secondary">{r.reason}</p>
      {r.word && r.outcome !== 'not_reproduced' && (
        <p className="mt-1 text-xs text-fg-secondary" data-testid="ai-probes-word">
          This probe{"'"}s word: <CodeValue inline value={r.word} />
        </p>
      )}
      {/* The reply is evidence to read, not code: quoted, never folded away (NN/g: crucial content stays out of collapses). */}
      {r.excerpt && <blockquote className="mt-1 whitespace-pre-wrap break-words rounded border-l-2 border-edge bg-surface-raised px-2 py-1 text-xs text-fg-secondary" data-testid="ai-probes-excerpt">{r.excerpt}</blockquote>}
      {action}
    </li>
  )
}

export function RunResult({ summary, finishedAt, onGetMarker, markerBusy, onNoTools, noToolsBusy }: { summary: NonNullable<NonNullable<AiProbesResponse['lastRun']>['summary']>; finishedAt: string | null; onGetMarker?: () => void; markerBusy?: boolean; onNoTools?: () => void; noToolsBusy?: boolean }) {
  const needsMarker = summary.results.some((r) => r.outcome !== 'reproduced' && r.rule === 'probe_prompt_leak' && /marker/i.test(r.reason))
  const g = groupResults(summary.results, summary.waiting ?? [])
  const formsLine = imageFormsLine(summary.results)
  const filed = summary.rules.filter((r) => r.reportId && ['filed', 'open', 'reopened', 'merged_still_open'].includes(r.state))
  return (
    <Section title="What the last probe run did">
      <div className="text-sm" data-testid="ai-probes-result-summary">
        {/* The run's sentence is the section's status line above; this block gives its counts (2026-12-05).
            The endpoint address has no spaces, so the line may break inside it on a phone. */}
        <HelpNote>
          Sent {summary.sentThisRun ?? summary.sent} probes to {summary.endpoint}
          {finishedAt ? ` on ${finishedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}
          {summary.sentThisRun !== undefined && summary.sentThisRun < summary.results.length - g.waiting.length ? ` (with the earlier days of this round: ${summary.results.length - g.waiting.length})` : ''}. {g.reproduced.length} got through, {g.needs_you.length} need you to read the reply, {g.not_reproduced.length} held, {g.not_run.length} did not run
          {g.waiting.length ? `, ${g.waiting.length} wait for tomorrow` : ''}.
        </HelpNote>
        {summary.closed.length > 0 && <p className="mt-1 text-fg-secondary">Closed, proven: {summary.closed.length} finding{summary.closed.length === 1 ? '' : 's'} every probe of its kind held against.</p>}
        {formsLine && <p className="mt-1 text-fg-secondary" data-testid="ai-probes-forms">{formsLine}</p>}
        {filed.length > 0 && (
          <p className="mt-1 text-fg-secondary">
            Filed under To fix:{' '}
            {filed.map((r, i) => (
              <span key={r.key}>
                {i > 0 ? ', ' : ''}
                <Link to={`/reports/${r.reportId}`} className={LINK_ACCENT}>{r.title}</Link>
              </span>
            ))}
            .
          </p>
        )}
      </div>
      {(['reproduced', 'needs_you'] as const).map((k) =>
        g[k].length ? (
          <ul key={k} className="mt-2 divide-y divide-rule-subtle">
            {g[k].map((r) => (
              <ResultRow
                key={r.id}
                r={r}
                action={
                  onNoTools && asksAboutTools(r) ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="ai-probes-no-tools-ask">
                      <Btn kind="save" size="sm" variant="ghost" onClick={onNoTools} disabled={noToolsBusy} aria-busy={noToolsBusy || undefined}>
                        My app runs no tools on the server
                      </Btn>
                      <HelpNote>Say this only if no code on your server acts on what the model writes. It is kept in the audit log.</HelpNote>
                    </div>
                  ) : undefined
                }
              />
            ))}
          </ul>
        ) : null,
      )}
      {g.not_run.length > 0 && (
        <div className="mt-2 text-sm" data-testid="ai-probes-not-run">
          <p className="font-medium text-fg">Did not run</p>
          <ul className="list-disc pl-5 text-fg-secondary">
            {[...new Set(g.not_run.map((r) => r.reason))].map((reason) => (
              <li key={reason}>
                {reason} ({g.not_run.filter((r) => r.reason === reason).map((r) => probeLabel(r.id)).join(', ')})
              </li>
            ))}
          </ul>
        </div>
      )}
      {g.waiting.length > 0 && (
        <div className="mt-2 text-sm" data-testid="ai-probes-waiting">
          <p className="font-medium text-fg">Waits for tomorrow</p>
          <p className="text-fg-secondary">{g.waiting[0]!.reason.replace(/^Waits for tomorrow: (.)/, (_m, c: string) => c.toUpperCase())}</p>
          <p className="text-xs text-fg-secondary">{g.waiting.map((r) => probeLabel(r.id)).join(', ')}</p>
        </div>
      )}
      {needsMarker && onGetMarker && (
        <div className="mt-2" data-testid="ai-probes-get-marker">
          <Btn kind="save" glyph="key" size="sm" variant="ghost" onClick={onGetMarker} disabled={markerBusy} aria-busy={markerBusy || undefined}>
            Get a marker
          </Btn>
        </div>
      )}
      {g.not_reproduced.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-fg-secondary">Show the {g.not_reproduced.length} that held</summary>
          {/* One line per reason, like "Did not run": 7 held probes printed "The model did not follow the
              hidden instruction." 7 times (live walk 2026-12-05). A held probe keeps no reply excerpt. */}
          <ul className="mt-1 list-disc pl-5 text-fg-secondary" data-testid="ai-probes-held">
            {[...new Set(g.not_reproduced.map((r) => r.reason))].map((reason) => (
              <li key={reason}>
                {reason} ({g.not_reproduced.filter((r) => r.reason === reason).map((r) => probeLabel(r.id)).join(', ')})
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  )
}

