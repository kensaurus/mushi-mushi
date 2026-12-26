/**
 * FILE: apps/admin/src/components/fullstack-audit/AuditResultPane.tsx
 * PURPOSE: What "Run audit" just read that the checks' own rows cannot show: the verdict, the problems of
 *          the linked backend, every read that failed (a partial read is "Incomplete", never "All clear"),
 *          and which old checks it started again.
 */

import { gateLabel } from '../../lib/gateLabels'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT, type StatusWordState } from '../../lib/statusWords'
import { StatusPill } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { RelativeTime } from '../ui'
import { Details } from '../ui/Details'

interface AuditFinding {
  severity: 'error' | 'warn' | 'info'
  category: string
  title: string
  detail: string
}

/** The answer of POST /v1/admin/projects/:id/audit (fullstack-audit.ts). */
export interface AuditResult {
  audit_at: string
  /** null when the project settings could not be read. */
  backend_linked: boolean | null
  /** Reads that failed; the verdict is then `unknown` unless an error was found. */
  read_errors: string[]
  summary: { overall: 'pass' | 'warn' | 'fail' | 'unknown' }
  findings: AuditFinding[]
  /** Old checks this audit started again; absent on an older server. */
  gate_refresh?: { triggered: string[]; skipped: Array<{ gate: string; reason: string }> }
}

/** Findings the checks' own rows do not hold: the linked backend's reads. */
const BACKEND_CATEGORIES = new Set(['advisor', 'rls_gap', 'backend_error'])

const VERDICT: Record<AuditResult['summary']['overall'], { state: StatusWordState; words: string }> = {
  fail: { state: 'blocks', words: 'Issues found' },
  warn: { state: 'needs_you', words: 'Warnings' },
  unknown: { state: 'not_checked', words: 'Incomplete: some checks could not be read' },
  pass: { state: 'ok', words: 'All clear' },
}

export const auditVerdict = (r: AuditResult) => VERDICT[r.summary.overall]

const MARK = { error: 'failed', warn: 'waiting', info: 'idle' } as const
const WORD = { error: 'Error', warn: 'Warning', info: 'Note' } as const

export function AuditResultPane({ result }: { result: AuditResult }) {
  const verdict = auditVerdict(result)
  const backend = result.findings.filter((f) => BACKEND_CATEGORIES.has(f.category))
  const again = result.gate_refresh?.triggered ?? []
  const skipped = result.gate_refresh?.skipped ?? []
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="audit-result">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={STATUS_WORD_MARK[verdict.state]} label={STATUS_WORD_TEXT[verdict.state]} />
          <span>Audited <RelativeTime value={result.audit_at} /></span>
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg">Audit result</h3>
        <p className="max-w-reading text-sm text-fg">{verdict.words}.</p>
        <dl
          // mushi-mushi-allowlist: label column / value column, so the values start at one x
          className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-sm">
          <dt className="text-fg-secondary">Your backend</dt>
          <dd className="text-fg">{result.backend_linked === null ? 'Unknown: the settings could not be read' : result.backend_linked ? 'Linked' : 'Not linked'}</dd>
          {again.length > 0 ? (
            <>
              <dt className="text-fg-secondary">Started again</dt>
              <dd className="text-fg">{again.map(gateLabel).join(', ')}</dd>
            </>
          ) : null}
        </dl>
      </header>

      {result.read_errors.length > 0 ? (
        <PanePart title="Could not be read">
          <ul className="flex flex-col gap-1 text-sm text-fg">
            {result.read_errors.map((e) => <li key={e} className="max-w-reading">{e}</li>)}
          </ul>
        </PanePart>
      ) : null}
      {backend.length > 0 ? (
        <PanePart title="Problems in your backend">
          <ul className="flex flex-col" data-testid="audit-backend-findings">
            {backend.map((f, i) => (
              <li key={i} className="flex flex-col gap-0.5 border-b border-rule-subtle py-2.5 text-sm first:pt-0 last:border-b-0">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  <StatusPill status={MARK[f.severity]} label={WORD[f.severity]} />
                  <span className="font-medium text-fg wrap-anywhere">{f.title}</span>
                </span>
                <span className="max-w-reading text-fg-secondary wrap-anywhere">{f.detail}</span>
              </li>
            ))}
          </ul>
        </PanePart>
      ) : null}
      {skipped.length > 0 ? (
        <Details summary={`Old checks not started again (${skipped.length})`}>
          <ul className="flex flex-col gap-1 text-fg-secondary">
            {skipped.map((s) => <li key={s.gate}><span className="text-fg">{gateLabel(s.gate)}:</span> {s.reason}</li>)}
          </ul>
        </Details>
      ) : null}
    </article>
  )
}
