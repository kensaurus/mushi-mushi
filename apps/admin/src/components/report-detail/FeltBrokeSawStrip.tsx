/**
 * FILE: apps/admin/src/components/report-detail/FeltBrokeSawStrip.tsx
 * PURPOSE: The bug page's "Felt · Broke · Saw" strip (ADR 0131, promise N7: join what the user
 *          felt with what the system saw). Three short columns under the triage bar:
 *            Felt   what the person was trying to do, what they said happened, and how the
 *                   experience broke, in plain words;
 *            Broke  the diagnosis layer by layer (screen, API, server, database, hosting), each
 *                   hypothesis with a mark: tested and it held, tested and ruled out, or not tested;
 *            Saw    links to the evidence panels further down (Sentry, replay, network, console).
 *          Hidden when the report has no breakdown. Codes never show.
 */

import { EB_FAMILY, EB_FAMILY_LABEL, REPORTER_FEELING_LABEL, ebLabel, isEbCode } from '../../lib/experienceBreakdown'
import { HYPOTHESIS_MARK, LAYER_LABEL, hasBreakdown, hypothesisMark, type ExperienceView } from '../../lib/experienceView'

export interface FeltBrokeSawReport {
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
}

const MARK_TONE = { ok: 'text-ok', danger: 'text-danger', off: 'text-fg-muted' } as const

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

export function FeltBrokeSawStrip({ report }: { report: FeltBrokeSawReport }) {
  if (!hasBreakdown(report)) return null
  const primary = ebLabel(report.eb_primary)!
  const secondary = report.eb_secondary && report.eb_secondary !== report.eb_primary ? ebLabel(report.eb_secondary) : null
  const family = isEbCode(report.eb_primary) ? EB_FAMILY_LABEL[EB_FAMILY[report.eb_primary]] : null
  const intent = report.experience?.intent?.trim() || report.user_intent?.trim() || null
  const feeling = report.reporter_feeling ? (REPORTER_FEELING_LABEL[report.reporter_feeling] ?? null) : null
  const trace = report.experience?.layer_trace ?? []
  const links = evidenceLinks(report)

  return (
    <section aria-label="Felt, broke, saw" className="layout-section mb-3" data-testid="felt-broke-saw">
      <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-3 [&>*]:min-w-0">
        <div data-testid="fbs-felt">
          <dt className="text-2xs font-semibold text-fg-secondary">Felt</dt>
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
          <dd className="font-semibold text-fg" title={family ? `${family}${secondary ? `, also: ${secondary}` : ''}` : undefined}>
            {primary}
            {secondary && <span className="font-normal text-fg-secondary"> · {secondary}</span>}
          </dd>
        </div>

        <div data-testid="fbs-broke">
          <dt className="text-2xs font-semibold text-fg-secondary">Broke</dt>
          {trace.length === 0 ? (
            <dd className="text-fg-secondary">No layer traced yet.</dd>
          ) : (
            <dd>
              <ul className="divide-y divide-rule-subtle">
                {trace.map((h, i) => {
                  const mark = HYPOTHESIS_MARK[hypothesisMark(h)]
                  const how = [h.predicts && `Predicts: ${h.predicts}`, h.test && `Test: ${h.test}`].filter(Boolean).join('\n')
                  return (
                    <li key={`${h.layer}-${i}`} className="flex min-w-0 items-baseline gap-1.5 py-0.5" data-testid="fbs-layer" data-mark={hypothesisMark(h)}>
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
        </div>

        <div data-testid="fbs-saw">
          <dt className="text-2xs font-semibold text-fg-secondary">Saw</dt>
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
