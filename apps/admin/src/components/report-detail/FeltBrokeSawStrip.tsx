/**
 * FILE: apps/admin/src/components/report-detail/FeltBrokeSawStrip.tsx
 * PURPOSE: The bug page's "Felt · Broke · Saw" strip (ADR 0131, promise N7: join what the user
 *          felt with what the system saw). Three short columns under the triage bar:
 *            Felt   who it speaks for (a user, your team; "Observed" by an agent, a monitor or
 *                   check: reporter_kind), what the person was trying to do, what they said
 *                   happened, and how the experience broke, in plain words. A first read names
 *                   only its family until first reads agree often enough, a check's finding reads
 *                   "Would show as: …", and a replaced first read says it changed (review r7 S4);
 *            Broke  the diagnosis layer by layer (screen, API, server, database, hosting), each
 *                   hypothesis ○ not tested or ● confirmed (only by the check that found it,
 *                   failing before the fix and passing after: a model's own verdict never fills it);
 *            Saw    the evidence per claim, one short line each (P1-C, lib/evidenceClaims.ts): what
 *                   happened (ADR 0133: Guess, One sign, Two kinds of evidence agree, Reproduced),
 *                   how it broke (a first read, the diagnosis, a person), and is it fixed (ADR
 *                   0139: Live, Confirmed); then which kinds of sign the report has (words, a
 *                   picture, a trace; an absent trace says whether logs came at all) and links to the evidence panels further down (Sentry,
 *                   replay, network, console). A claim not settled yet is muted with a dotted
 *                   underline, the same mark as a first read in the Bugs list.
 *          A model's own confidence is never shown as a number. "Not how it broke?" lets a person
 *          correct the breakdown (BreakdownCorrection); a person's label is marked as theirs.
 *          Hidden when the report has no breakdown. Codes never show.
 */

import { EB_FAMILY, EB_FAMILY_LABEL, REPORTER_FEELING_LABEL, ebLabel, isEbCode } from '../../lib/experienceBreakdown'
import {
  BREAKDOWN_MARK,
  BROKE_MARK_LINE,
  FAMILY_ONLY_HINT,
  HYPOTHESIS_MARK,
  LAYER_LABEL,
  breakdownWords,
  firstReadChange,
  hasBreakdown,
  hypothesisMark,
  modelVerdictHint,
  traceAbsence,
  type ExperienceView,
} from '../../lib/experienceView'
import { feltHeading } from '../../lib/reporterLabel'
import { SIGN_HINT, SIGN_KINDS, SIGN_LABEL, reportEvidence } from '../../lib/assessment'
import { evidenceClaims, type ClaimsReport } from '../../lib/evidenceClaims'
import { BreakdownCorrection } from './BreakdownCorrection'

export interface FeltBrokeSawReport extends ClaimsReport {
  id?: string
  eb_primary?: string | null
  eb_secondary?: string | null
  experience?: ExperienceView | null
  reporter_feeling?: string | null
  user_intent?: string | null
  sentry_event_id?: string | null
  sentry_issue_url?: string | null
  sentry_trace_id?: string | null
  screenshot_url?: string | null
  console_logs?: unknown[] | null
  network_logs?: unknown[] | null
  backend_spans?: unknown[] | null
  custom_metadata?: Record<string, unknown> | null
  /** Who wrote it, as stored (end_user, operator, agent, machine): the Felt column's subject. */
  reporter_kind?: string | null
  sdk_package?: string | null
}

const MARK_TONE = { ok: 'text-ok', off: 'text-fg-muted' } as const

/** The evidence panels this report has, as in-page links. */
function evidenceLinks(r: FeltBrokeSawReport): Array<{ href: string; label: string }> {
  const links: Array<{ href: string; label: string }> = []
  if (r.screenshot_url) links.push({ href: '#report-user-report', label: 'Screenshot' })
  if (r.sentry_event_id || r.sentry_issue_url || r.sentry_trace_id) links.push({ href: '#report-sentry', label: 'Sentry' })
  const meta = r.custom_metadata ?? {}
  if (Array.isArray(meta.replayEvents) || typeof meta.replayPath === 'string') links.push({ href: '#report-replay', label: 'Replay' })
  if ((r.network_logs?.length ?? 0) > 0 || (r.backend_spans?.length ?? 0) > 0) links.push({ href: '#report-network', label: 'Network and trace' })
  if ((r.console_logs?.length ?? 0) > 0) links.push({ href: '#report-console-logs', label: 'Console' })
  return links
}

export function FeltBrokeSawStrip({ report, onChanged }: { report: FeltBrokeSawReport; onChanged?: () => void }) {
  if (!hasBreakdown(report)) return null
  // Review r7 S4: a first read names only its family until first reads agree often enough, and a
  // check's finding reads "Would show as: …" with its own mark.
  const bd = breakdownWords(report)!
  const primary = bd.words
  const secondary = !bd.familyOnly && report.eb_secondary && report.eb_secondary !== report.eb_primary ? ebLabel(report.eb_secondary) : null
  const family = isEbCode(report.eb_primary) ? EB_FAMILY_LABEL[EB_FAMILY[report.eb_primary]] : null
  const changed = firstReadChange(report)
  const trace = report.experience?.layer_trace ?? []
  const intent = report.experience?.intent?.trim() || report.user_intent?.trim() || null
  const feeling = report.reporter_feeling ? (REPORTER_FEELING_LABEL[report.reporter_feeling] ?? null) : null
  const links = evidenceLinks(report)
  const evidence = reportEvidence(report)
  const claims = evidenceClaims(report)
  const byPerson = report.experience?.source === 'person'

  return (
    <section aria-label="Felt, broke, saw" className="layout-section mb-3" data-testid="felt-broke-saw">
      <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-3 [&>*]:min-w-0">
        <div data-testid="fbs-felt">
          <dt className="text-2xs font-semibold text-fg-secondary" data-testid="fbs-felt-heading">{feltHeading(report.reporter_kind)}</dt>
          {intent && (
            <dd className="text-fg">
              <span className="text-fg-secondary">Trying to </span>
              {intent}
            </dd>
          )}
          {feeling && (
            <dd className="text-fg">
              <span className="text-fg-secondary">They picked </span>“{feeling}”
            </dd>
          )}
          <dd
            className="font-semibold text-fg"
            data-testid="fbs-breakdown"
            data-mark={bd.mark}
            data-family-only={bd.familyOnly || undefined}
            title={bd.familyOnly ? FAMILY_ONLY_HINT : family ? `${family}${secondary ? `, also: ${secondary}` : ''}` : undefined}
          >
            {bd.mark !== 'checked' && (
              <span aria-hidden className="mr-1 font-normal text-fg-muted">{BREAKDOWN_MARK[bd.mark].glyph}</span>
            )}
            {primary}
            {bd.mark !== 'checked' && <span className="sr-only">, {BREAKDOWN_MARK[bd.mark].label.toLowerCase()}</span>}
            {secondary && <span className="font-normal text-fg-secondary"> · {secondary}</span>}
            {byPerson && <span className="font-normal text-fg-secondary" data-testid="fbs-by-person"> · set by a person</span>}
          </dd>
          {changed && (
            <dd className="text-2xs text-fg-secondary" data-testid="fbs-first-read-changed" title={changed.why ?? undefined}>
              {changed.text}
            </dd>
          )}
          {report.id && onChanged ? (
            <dd>
              <BreakdownCorrection reportId={report.id} current={report.eb_primary} onChanged={onChanged} />
            </dd>
          ) : null}
        </div>

        <div data-testid="fbs-broke">
          <dt className="text-2xs font-semibold text-fg-secondary">Broke</dt>
          {trace.length === 0 ? (
            <dd className="text-fg-secondary">No layer traced yet.</dd>
          ) : (
            <dd>
              <ul className="divide-y divide-rule-subtle">
                {trace.map((h, i) => {
                  const markId = hypothesisMark(h, report)
                  const mark = HYPOTHESIS_MARK[markId]
                  const how = [modelVerdictHint(h), h.predicts && `Predicts: ${h.predicts}`, h.test && `Test: ${h.test}`].filter(Boolean).join('\n')
                  return (
                    <li key={`${h.layer}-${i}`} className="flex min-w-0 items-baseline gap-1.5 py-0.5" data-testid="fbs-layer" data-mark={markId}>
                      <span className={`shrink-0 ${MARK_TONE[mark.tone]}`} title={mark.label} aria-label={mark.label} role="img">
                        {mark.glyph}
                      </span>
                      <span className="shrink-0 font-semibold text-fg">{LAYER_LABEL[h.layer] ?? h.layer}</span>
                      <span className="min-w-0 truncate text-fg-secondary" title={how ? `${h.hypothesis}\n${how}` : h.hypothesis}>
                        {h.hypothesis}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </dd>
          )}
          {trace.length > 0 && (
            <dd className="text-2xs text-fg-secondary" data-testid="fbs-broke-key">{BROKE_MARK_LINE}</dd>
          )}
        </div>

        <div data-testid="fbs-saw">
          <dt className="text-2xs font-semibold text-fg-secondary">Saw</dt>
          {claims.map((c) => (
            <dd key={c.id} className="text-fg" data-testid={`fbs-claim-${c.id}`} data-provisional={c.provisional || undefined}>
              <span className="text-fg-secondary">{c.label}: </span>
              <span
                className={c.provisional ? 'text-fg-secondary underline decoration-dotted underline-offset-2' : 'font-semibold'}
                title={c.hint ?? undefined}
              >
                {c.text}
              </span>
            </dd>
          ))}
          {evidence.contradiction && (
            <dd className="text-fg-secondary" data-testid="fbs-contradiction">The signs disagree: {evidence.contradiction}</dd>
          )}
          <dd className="flex flex-wrap gap-x-2" data-testid="fbs-signs">
            {SIGN_KINDS.map((k) => {
              const present = evidence.signs.includes(k)
              // ○ Trace says why (review r7): no logs came with it, or they came and show no error.
              const absent = !present && k === 'index' ? traceAbsence(report) : null
              return (
                <span
                  key={k}
                  data-sign={k}
                  data-present={present}
                  data-trace={absent?.state}
                  title={absent ? absent.hint : `${SIGN_HINT[k]}: ${present ? 'on this report' : 'none on this report'}`}
                  className={present ? 'text-fg' : 'text-fg-muted'}
                >
                  <span aria-hidden="true">{present ? '●' : '○'}</span> {SIGN_LABEL[k]}
                  {absent ? <span className="text-fg-secondary"> ({absent.short})</span> : null}
                  <span className="sr-only">{present ? ', on this report' : absent ? '' : ', none'}</span>
                </span>
              )
            })}
          </dd>
          {links.length === 0 ? (
            <dd className="text-fg-secondary">Only the report itself.</dd>
          ) : (
            <dd className="flex flex-wrap gap-x-3 gap-y-0.5">
              {links.map((l) => (
                <a key={l.href} href={l.href} className="text-link underline-offset-2 hover:underline">
                  {l.label}
                </a>
              ))}
            </dd>
          )}
        </div>
      </dl>
    </section>
  )
}
