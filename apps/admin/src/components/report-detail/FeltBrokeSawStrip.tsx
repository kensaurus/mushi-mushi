/**
 * FILE: apps/admin/src/components/report-detail/FeltBrokeSawStrip.tsx
 * PURPOSE: The bug page's "Felt · Broke · Saw" strip (ADR 0131, promise N7: join what the user
 *          felt with what the system saw). Since the owner's North Star spec (2026-12-14, R1/T9) it
 *          is the first thing under the bug's status and title, above Severity, Category and the fix
 *          tools. Three short columns:
 *            Felt   who it speaks for (a user, your team; "Observed" by an agent, a monitor or
 *                   check: reporter_kind, words from reporterLabel.ts), the reporter's own words
 *                   quoted when a person wrote them, what they were trying to do and what they said
 *                   happened;
 *            Broke  how the experience broke: the breakdown (a first read names only its family until
 *                   first reads agree often enough, then the code once checked; a check's finding
 *                   reads "Would show as: …"; a replaced first read says it changed, review r7 S4),
 *                   then the diagnosis layer by layer (screen, API, server, database, hosting), each
 *                   hypothesis ○ not tested or ● confirmed (only by the check that found it, failing
 *                   before the fix and passing after: a model's own verdict never fills it), each
 *                   with one line on what would prove it wrong (G7, falsifierLine: from the stored
 *                   test and prediction only, else "No falsifier stated yet");
 *            Saw    the evidence rung (G6, evidenceRung.ts): ○ not reproduced, ◐ reproduced, ● a test
 *                   failed before the fix and passed after it; then the evidence per claim, one short
 *                   line each (P1-C, lib/evidenceClaims.ts): what happened (ADR 0133), how it broke,
 *                   and is it fixed (ADR 0139: Live, Confirmed); then which kinds of sign the report
 *                   has (words, a picture, a trace; an absent trace says whether logs came at all) and
 *                   links to the evidence panels further down (Sentry, replay, network, console). A
 *                   claim not settled yet is muted with a dotted underline, the same mark as a first
 *                   read in the Bugs list.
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
  NO_FALSIFIER_LINE,
  breakdownWords,
  falsifierLine,
  feltIntentLine,
  firstReadChange,
  hasBreakdown,
  hypothesisMark,
  modelVerdictHint,
  traceAbsence,
  type ExperienceView,
} from '../../lib/experienceView'
import { bugTale } from '../../lib/bugTale'
import { feltHeading } from '../../lib/reporterLabel'
import { inlineMarkdown } from '../../lib/inlineMarkdown'
import { ProvenanceTag } from '../reports/ProvenanceTag'
import { SIGN_HINT, SIGN_KINDS, SIGN_LABEL, reportEvidence, writtenByPerson } from '../../lib/assessment'
import { EVIDENCE_RUNG, RUNG_KEY_LINE, evidenceRung } from '../../lib/evidenceRung'
import { clipAtWord } from '../../lib/clipText'
import { InfoHint } from '../ui/fields'
import { evidenceClaims, type ClaimsReport } from '../../lib/evidenceClaims'
import { BreakdownCorrection } from './BreakdownCorrection'
import { Sign } from '../signal/Sign'

export interface FeltBrokeSawReport extends ClaimsReport {
  id?: string
  eb_primary?: string | null
  eb_secondary?: string | null
  experience?: ExperienceView | null
  reporter_feeling?: string | null
  user_intent?: string | null
  stage1_classification?: unknown
  sentry_event_id?: string | null
  sentry_issue_url?: string | null
  sentry_trace_id?: string | null
  screenshot_url?: string | null
  console_logs?: unknown[] | null
  network_logs?: unknown[] | null
  backend_spans?: unknown[] | null
  custom_metadata?: Record<string, unknown> | null
  /** Who wrote it, as stored (end_user, operator, tester, agent, machine): the Felt column's subject. */
  reporter_kind?: string | null
  sdk_package?: string | null
  /** ADR 0143: how it is known and how sure it is; absent from an older server. */
  known_by?: string | null
  evidence_level?: string | null
  detector?: string | null
}

/** The guard fields the rung reads (lib/bugGuards.ts GuardRow): an active guard is a fail-to-pass proof. */
type StripGuard = { state: string; testPath?: string | null }

/** How much of the reporter's own words the Felt column quotes; the whole text is on hover and in Description. */
const QUOTE_MAX = 160
/** A cut inside `code` leaves one backtick behind: it goes too. */
const wholeMarks = (text: string) => (text.split('`').length % 2 === 0 ? text.replace(/`(?=[^`]*$)/, '') : text)

const MARK_TONE = { ok: 'text-ok', off: 'text-fg-muted' } as const

/** The evidence panels this report has, as in-page links. */
function evidenceLinks(r: FeltBrokeSawReport): Array<{ href: string; label: string }> {
  const links: Array<{ href: string; label: string }> = []
  if (r.screenshot_url) links.push({ href: '#report-screenshot', label: 'Screenshot' })
  if (r.sentry_event_id || r.sentry_issue_url || r.sentry_trace_id) links.push({ href: '#report-sentry', label: 'Sentry' })
  const meta = r.custom_metadata ?? {}
  // The same test as the page's Session replay row, so the link never points at a row that is not there.
  if ((Array.isArray(meta.replayEvents) && meta.replayEvents.length > 0) || (typeof meta.replayPath === 'string' && meta.replayPath !== '')) links.push({ href: '#report-replay', label: 'Replay' })
  if ((r.network_logs?.length ?? 0) > 0 || (r.backend_spans?.length ?? 0) > 0) links.push({ href: '#report-network', label: 'Network and trace' })
  if ((r.console_logs?.length ?? 0) > 0) links.push({ href: '#report-console-logs', label: 'Console' })
  return links
}

/**
 * One part (Felt, Broke, Saw): a "label: value" row, or a column once each of the three gets 220 px
 * (3 × 220 + 2 × 24 px gaps = 44.25rem). The strip's own width decides, so a narrow pane reads like a phone.
 */
/** The label as in the bug's facts right above; a column's heading once there are three. */
const PART_LABEL = 'text-xs text-fg-muted @min-[44.25rem]:text-2xs @min-[44.25rem]:font-semibold @min-[44.25rem]:text-fg-secondary'

// mushi-mushi-allowlist: the label column is the Bugs panel's 5.5rem, so values line up the same way
const PART_ROW = 'grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 @min-[44.25rem]:block [&>dd]:col-start-2 [&>dd:empty]:hidden'

export function FeltBrokeSawStrip({
  report,
  onChanged,
  guards,
}: {
  report: FeltBrokeSawReport
  onChanged?: () => void
  /** This bug's guards (GET …/reports/:id/guards), read once by the page for this and BugGuardLine. */
  guards?: ReadonlyArray<StripGuard> | null
}) {
  if (!hasBreakdown(report)) return null
  // Review r7 S4: a first read names only its family until first reads agree often enough, and a
  // check's finding reads "Would show as: …" with its own mark.
  const bd = breakdownWords(report)!
  const primary = bd.words
  const secondary = !bd.familyOnly && report.eb_secondary && report.eb_secondary !== report.eb_primary ? ebLabel(report.eb_secondary) : null
  const family = isEbCode(report.eb_primary) ? EB_FAMILY_LABEL[EB_FAMILY[report.eb_primary]] : null
  const changed = firstReadChange(report)
  const trace = report.experience?.layer_trace ?? []
  const line = feltIntentLine(report.experience?.intent?.trim() || report.user_intent?.trim() || null)
  // The page's head says what was tried; the breakdown often copies that sentence.
  const tried = bugTale(report)?.tried
  const intent = line && tried && line.text.replace(/\s+/g, ' ').includes(tried) ? null : line
  const feeling = report.reporter_feeling ? (REPORTER_FEELING_LABEL[report.reporter_feeling] ?? null) : null
  const links = evidenceLinks(report)
  const evidence = reportEvidence(report)
  const claims = evidenceClaims(report)
  const byPerson = report.experience?.source === 'person'
  const rung = evidenceRung(report, guards)
  const felt = feltHeading(report.reporter_kind, report.known_by)
  const words = report.description?.trim() || null
  const quote = words && writtenByPerson(report) ? wholeMarks(clipAtWord(words, QUOTE_MAX)) : null

  return (
    <section aria-label="Felt, broke, saw" data-testid="felt-broke-saw" className="@container">
      {/* Values at 14 px; a label, and the marks' key under Broke, stay 12 px (ADR 0147 §2). In a narrow
          strip each part is a "label: value" row, as in the Bugs panel; three columns when there is room. */}
      <dl className="grid gap-x-6 gap-y-2 text-xs @min-[44.25rem]:grid-cols-3 [&>*]:min-w-0">
        <div className={PART_ROW} data-testid="fbs-felt">
          <dt className={`${PART_LABEL} whitespace-nowrap`} data-testid="fbs-felt-heading">{felt.label}</dt>
          <dd className="flex flex-wrap items-center gap-x-2 text-fg-secondary" data-testid="fbs-felt-by">
            {felt.by}
            <ProvenanceTag report={report} />
          </dd>
          {quote && (
            <dd className="text-fg" data-testid="fbs-quote" title={quote !== words ? words ?? undefined : undefined}>
              “{inlineMarkdown(quote)}”
            </dd>
          )}
          {intent && (
            <dd className="text-fg" data-testid="fbs-intent">
              {intent.lead && <span className="text-fg-secondary">{intent.lead}</span>}
              {inlineMarkdown(intent.text)}
            </dd>
          )}
          {feeling && (
            <dd className="text-fg">
              <span className="text-fg-secondary">They picked </span>“{feeling}”
            </dd>
          )}
        </div>

        <div className={PART_ROW} data-testid="fbs-broke">
          <dt className={PART_LABEL}>Broke</dt>
          <dd
            className="font-semibold text-fg"
            data-testid="fbs-breakdown"
            data-mark={bd.mark}
            data-family-only={bd.familyOnly || undefined}
            title={bd.familyOnly ? FAMILY_ONLY_HINT : family ? `${family}${secondary ? `, also: ${secondary}` : ''}` : undefined}
          >
            {bd.mark !== 'checked' && (
              <Sign char={BREAKDOWN_MARK[bd.mark].glyph} className="mr-1 text-fg-muted" />
            )}
            {primary}
            {bd.mark !== 'checked' && <span className="sr-only">, {BREAKDOWN_MARK[bd.mark].label.toLowerCase()}</span>}
            {secondary && <span className="font-normal text-fg-secondary"> · {secondary}</span>}
            {byPerson && <span className="font-normal text-fg-secondary" data-testid="fbs-by-person"> · set by a person</span>}
          </dd>
          {changed && (
            <dd className="text-fg-secondary" data-testid="fbs-first-read-changed" title={changed.why ?? undefined}>
              {changed.text}
            </dd>
          )}
          {report.id && onChanged ? (
            <dd>
              <BreakdownCorrection reportId={report.id} current={report.eb_primary} onChanged={onChanged} />
            </dd>
          ) : null}
          {trace.length === 0 ? (
            <dd className="text-fg-secondary">No layer traced yet.</dd>
          ) : (
            <dd>
              <ul className="divide-y divide-rule-subtle">
                {trace.map((h, i) => {
                  const markId = hypothesisMark(h, report)
                  const mark = HYPOTHESIS_MARK[markId]
                  const how = [modelVerdictHint(h), h.predicts && `Predicts: ${h.predicts}`, h.test && `Test: ${h.test}`].filter(Boolean).join('\n')
                  const falsifier = falsifierLine(h)
                  return (
                    <li key={`${h.layer}-${i}`} className="min-w-0 py-0.5" data-testid="fbs-layer" data-mark={markId}>
                      <span className="flex min-w-0 items-baseline gap-1.5">
                        <span className={`shrink-0 ${MARK_TONE[mark.tone]}`} title={mark.label} aria-label={mark.label} role="img">
                          <Sign char={mark.glyph} />
                        </span>
                        <span className="shrink-0 font-semibold text-fg">{LAYER_LABEL[h.layer] ?? h.layer}</span>
                        <span className="min-w-0 truncate text-fg-secondary" title={how ? `${h.hypothesis}\n${how}` : h.hypothesis}>
                          {h.hypothesis}
                        </span>
                      </span>
                      {/* G7: what would prove it wrong, one line; the whole of it on hover. */}
                      <span
                        className="block truncate pl-4 text-fg-secondary"
                        title={falsifier ?? undefined}
                        data-testid="fbs-falsifier"
                        data-stated={falsifier ? 'true' : 'false'}
                      >
                        {falsifier ?? NO_FALSIFIER_LINE}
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

        <div className={PART_ROW} data-testid="fbs-saw">
          {/* The rung key is the heading's tooltip, not a line under the list (text walls round 3). */}
          <dt className={`flex items-center gap-1 self-start ${PART_LABEL}`}>
            Saw
            <span data-testid="fbs-rung-key" className="inline-flex">
              <InfoHint content={RUNG_KEY_LINE} />
            </span>
          </dt>
          <dd className="font-semibold text-fg" data-testid="fbs-rung" data-rung={rung.rung} title={rung.hint}>
            <Sign char={EVIDENCE_RUNG[rung.rung].glyph} className="mr-1" />
            {EVIDENCE_RUNG[rung.rung].label}
          </dd>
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
