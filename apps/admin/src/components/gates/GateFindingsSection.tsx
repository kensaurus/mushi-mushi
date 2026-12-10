/**
 * FILE: apps/admin/src/components/gates/GateFindingsSection.tsx
 * PURPOSE: The open findings of the newest run per gate, with file, line,
 *          message and rule, on every plan (ADR 0018). A `spend_cap_unset`
 *          finding gets the one-click "Apply suggested caps" button; every
 *          finding gets "Dismiss" with a required reason.
 *
 *          States are explicit: loading, a failed read (with retry), a gate
 *          that never ran ("not checked yet", never a pass), a run that
 *          errored, and nothing open.
 *
 *          The open error / warning totals lead (the same numbers the
 *          Full-stack audit stats count), checks with open findings follow,
 *          and checks with nothing open collapse into one disclosure.
 *          The route includes every check's latest run, so a full page of
 *          runs is not reported as a missing check. A full page of findings
 *          (500) still makes the counted totals a floor.
 *          A check's disclosure names that check's open count. When the list
 *          is capped, it says how many of that count are shown, so it never
 *          disagrees with the "N open" badge.
 *
 * Data: GET /v1/admin/inventory/:projectId/findings[?gate=]
 */

import { Link, useLocation } from 'react-router-dom'
import { ListRows, Loading, formatRelative } from '../ui'
import { PageLoadError } from '../PageLoadError'
import { GateFindingCard } from '../inventory/GateFindingCard'
import { ApplySuggestedCapsButton } from './ApplySuggestedCapsButton'
import { DismissFindingButton } from './DismissFindingButton'
import { CopyFixPromptButton, CopyPromptButton, checkFindingsFixPrompt } from './CopyFixPromptButton'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { StatusWord } from '../ui/StatusWord'
import type { StatusWordState } from '../../lib/statusWords'
import { usePageData } from '../../lib/usePageData'
import { LINK_ACCENT } from '../../lib/chipTone'
import {
  findingsReadTruncated,
  groupFindingsByCheck,
  latestOpenFindings,
  latestRunPerGate,
  spendCapSuggestion,
  type CheckGroup,
  type GateFindingsPayload,
} from '../../lib/gateFindings'
import { gateInfo, gateLabel, ruleLabel, type GateId } from '../../lib/gateLabels'
import { consoleDate } from '../../lib/format'

interface Props {
  projectId: string
  /** Only this gate; all gates when omitted. */
  gate?: GateId
  /** What "never ran" means for this list, in plain English. */
  neverRunText: string
  /** Show at most this many findings (the rest are counted). */
  limit?: number
  /** Change it to read the findings again, e.g. after "Run audit". */
  refreshKey?: number
  /**
   * Exact open totals counted on the server (fullstack-audit/stats). The list
   * route stops at 500 findings, so totals counted from a full page are a
   * floor; when these are given they are shown instead, with no "at least".
   */
  totals?: { errors: number; warnings: number } | null
  /**
   * Checks whose findings another card on the same page lists in full (the
   * audit's Known holes card): shown here as one line with the open count
   * and a link, so the same findings are never listed twice.
   */
  shownElsewhere?: Partial<Record<string, { label: string; to: string }>>
  /**
   * The page's own status already shows these totals ("▲ 2 errors ◆ 5 warnings"): the list
   * does not say them a second time (2026-11-18).
   */
  totalsShownAbove?: boolean
}

type Severity = 'error' | 'warn' | 'info'

/**
 * Exported for tests. A check's open findings by severity in words, worst first: "1 error ·
 * 1 warning · 2 notes". "4 open" beside a header of "2 errors · 5 warnings" did not add up: the
 * header counts errors and warnings, "open" counted notes too (2026-11-18).
 * @internal Exported for tests.
 */
export function severityParts(findings: ReadonlyArray<{ severity?: string | null }>): string {
  const n: Record<Severity, number> = { error: 0, warn: 0, info: 0 }
  for (const f of findings) n[f.severity === 'error' || f.severity === 'warn' ? f.severity : 'info']++
  const words: Array<[Severity, string, string]> = [
    ['error', 'error', 'errors'],
    ['warn', 'warning', 'warnings'],
    ['info', 'note', 'notes'],
  ]
  return words
    .filter(([k]) => n[k] > 0)
    .map(([k, one, many]) => `${n[k].toLocaleString()} ${n[k] === 1 ? one : many}`)
    .join(' · ')
}

/**
 * Exported for tests. What a check looks at, without repeating its title: "App hole checks,
 * daily (04:05 UTC): store listings…" under the title "App hole checks" → "Daily (04:05 UTC):
 * store listings…" (2026-11-18).
 * @internal Exported for tests.
 */
export function checksLine(title: string, checks: string): string {
  const base = title.replace(/ checks$/i, '')
  for (const head of [title, base]) {
    if (!checks.toLowerCase().startsWith(head.toLowerCase())) continue
    const after = checks.slice(head.length)
    const rest = after.replace(/^[,:]? +/, '')
    if (rest === after || rest.length === 0) continue
    return rest.charAt(0).toUpperCase() + rest.slice(1)
  }
  return checks
}

export function GateFindingsSection({ projectId, gate, neverRunText, limit = 50, refreshKey = 0, totals = null, shownElsewhere = {}, totalsShownAbove = false }: Props) {
  const path = `/v1/admin/inventory/${encodeURIComponent(projectId)}/findings${gate ? `?gate=${gate}` : ''}`
  const { data, loading, error, errorCode, reload } = usePageData<GateFindingsPayload>(path, { deps: [projectId, gate ?? '', refreshKey] })

  if (error) return <PageLoadError error={error} code={errorCode} resource="the findings" endpoint={path} onRetry={reload} />
  if (loading && !data) return <Loading text="Reading the findings…" />
  if (!data) return null

  // The route appends every check's latest run past the newest 50, so a full
  // page of runs is not a missing check. Only a full page of findings (500)
  // cuts the list short, and then an all-clear cannot be claimed.
  const truncated = findingsReadTruncated(data)
  const latestByGate = latestRunPerGate(data.runs)
  if (latestByGate.size === 0) {
    return <p className="text-xs text-fg-muted">{neverRunText} This is not a pass.</p>
  }

  const findings = latestOpenFindings(data)
  const errored = [...latestByGate.values()].filter((r) => r.status === 'error')
  const groups = groupFindingsByCheck(data)
  // A failing, errored or stale run stays a card even with nothing open: it is not a pass.
  const isQuiet = (g: CheckGroup) => g.open === 0 && g.status !== 'error' && g.status !== 'fail' && !g.stale
  const open = groups.filter((g) => !isQuiet(g))
  const quiet = groups.filter(isQuiet)
  const allPass = quiet.every((g) => g.status === 'pass')
  const errors = totals?.errors ?? findings.filter((f) => f.severity === 'error').length
  const warnings = totals?.warnings ?? findings.filter((f) => f.severity === 'warn').length
  // Counted from a cut-short list only when no exact totals came in.
  const floor = truncated && !totals
  const withFindings = groups.filter((g) => g.findings.some((f) => f.severity === 'error' || f.severity === 'warn')).length

  return (
    <div className="flex flex-col gap-2">
      {errored.map((r) => (
        <p key={r.id} className="text-xs text-danger" role="status">
          The last {gateLabel(r.gate)} run could not finish, so its result is unknown.
        </p>
      ))}
      {findings.length === 0 && errored.length === 0 && !truncated && (
        <p className="text-xs text-fg-muted">The newest run of each check found nothing open.</p>
      )}
      {errors + warnings > 0 && !(totalsShownAbove && totals) && (
        <p className="text-xs text-fg-secondary" data-testid="gate-findings-totals">
          {/* Past the 500-finding cap the list is cut short, so its totals are a floor. */}
          {floor ? 'At least ' : ''}
          <span className={errors > 0 ? 'font-semibold text-danger' : ''}>{errors.toLocaleString()} error{errors === 1 ? '' : 's'}</span>
          {' · '}
          <span className={warnings > 0 ? 'font-semibold text-warn' : ''}>{warnings.toLocaleString()} warning{warnings === 1 ? '' : 's'}</span>
          {' open'}
          {/* A full findings page can omit one check's findings, so the check count is only given when the read is complete. */}
          {truncated ? '' : ` in ${withFindings} check${withFindings === 1 ? '' : 's'}`}
          {floor ? ' (only the newest 500 findings were read, so there may be more)' : ''}
        </p>
      )}
      {/* One level of card: the checks are rows divided by a rule inside the page's section, not cards in a card. */}
      <div className="flex flex-col divide-y divide-edge-subtle">
        {open
          .filter((g) => !shownElsewhere[g.gate])
          .map((g) => (
            <CheckGroupCard key={g.gate} projectId={projectId} group={g} limit={limit} onChanged={reload} />
          ))}
      </div>
      {/* A check another card lists in full: one line that points there, with its counts, under the card's own
          name, never a second card named almost the same ("Known holes in dependencies" over "Known holes in your
          dependencies", 2026-11-18). */}
      {open
        .filter((g) => shownElsewhere[g.gate])
        .map((g) => (
          <p key={g.gate} className="text-xs text-fg-secondary" data-check={g.gate} data-testid="gate-shown-elsewhere">
            {severityParts(g.findings) || `${g.open.toLocaleString()} open`} more ·{' '}
            <Link to={shownElsewhere[g.gate]!.to} className={LINK_ACCENT}>
              {shownElsewhere[g.gate]!.label} →
            </Link>
          </p>
        ))}
      {quiet.length > 0 && (
        <details className="py-1" data-testid="gate-checks-passing">
          <summary className="cursor-pointer text-xs text-fg-muted hover:text-fg">
            {quiet.length} check{quiet.length === 1 ? '' : 's'} {allPass ? 'OK' : 'with nothing open'}
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {quiet.map((g) => (
              <QuietCheckRow key={g.gate} group={g} />
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/**
 * A check's state in the console's one set of status words (lib/statusWords.ts, consistency pass
 * 2026-12-06). It said "Failing", "Passing", "Needs a look" and "Could not finish", and a check
 * last run two months ago still read "Passing". Old or unfinished is "Not checked": no proof
 * either way. @internal Exported for tests.
 */
export function checkWord(g: Pick<CheckGroup, 'status' | 'stale' | 'open'>): StatusWordState {
  if (g.stale || g.status === 'error') return 'not_checked'
  if (g.status === 'fail') return 'blocks'
  if (g.status === 'warn' || g.open > 0) return 'needs_you'
  if (g.status === 'pass') return 'ok'
  return 'not_checked'
}

const WORD_GLYPH: Record<StatusWordState, SignalTone> = { ok: 'ok', needs_you: 'warn', blocks: 'danger', not_checked: 'off', running: 'off' }

/** What follows the word: the open counts, or why there are none. An unfinished run says so above. */
function checkReason(g: CheckGroup): string {
  if (g.open > 0) return severityParts(g.findings)
  if (g.status === 'error') return ''
  if (g.status === 'fail') return 'failed with no finding listed'
  return 'nothing open'
}

/**
 * Label for a check's findings disclosure. Small groups say "Findings".
 * Larger ones name the open count. A capped list says how many of that
 * count are on the page, so "230 open" is never paired with "Show the 50 findings".
 */
function findingsDisclosureLabel(open: number, shown: number): string {
  if (open <= 3) return 'Findings'
  const total = open.toLocaleString()
  if (shown < open) return `Show ${shown.toLocaleString()} of ${total} findings`
  return `Show the ${total} findings`
}

/**
 * One check: what it looks at, when it last ran and against which commit,
 * whether that result is old, its open findings by rule, and where to work
 * on them. Small groups open by default; large ones show the rule summary.
 */
function CheckGroupCard({ projectId, group: g, limit, onChanged }: { projectId: string; group: CheckGroup; limit: number; onChanged: () => void }) {
  const info = gateInfo(g.gate)
  const word = checkWord(g)
  const reason = checkReason(g)
  const days = g.ranAt ? Math.floor((Date.now() - Date.parse(g.ranAt)) / 86_400_000) : null
  const shown = g.findings.slice(0, limit)
  // A link to this check (/fullstack-audit#check-<gate>) opens its findings.
  const location = useLocation()
  const linkedHere = location.hash === `#check-${g.gate}`
  // On Full-stack audit a link to this same card would only scroll to itself.
  const pageIsHere = info?.page?.to === `${location.pathname}#check-${g.gate}`
  return (
    <div className="space-y-2 py-3 first:pt-0 scroll-mt-4" data-check={g.gate} id={`check-${g.gate}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
            <StatusGlyph tone={WORD_GLYPH[word]} />
            {gateLabel(g.gate)}
          </h3>
          {info && <p className="text-xs text-fg-secondary">{checksLine(gateLabel(g.gate), info.checks)}</p>}
        </div>
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs" data-testid="gate-check-counts">
            <StatusWord state={word} />
            {reason && <span className="font-semibold text-fg-secondary">{reason}</span>}
          </span>
          {/* The check's action first, before its list (2026-11-19): one prompt for every open finding. */}
          {g.open > 1 && (
            <CopyPromptButton text={checkFindingsFixPrompt(g.findings)} label={`Fix all ${g.open}: copy prompt`} testId="copy-check-fix-all" />
          )}
        </span>
      </div>
      <p className="text-2xs text-fg-muted">
        Last run {g.ranAt ? <span title={consoleDate(g.ranAt, { time: true })}>{formatRelative(g.ranAt)}</span> : 'at an unknown time'}
        {g.commitSha ? <> on commit <code className="font-mono">{g.commitSha.slice(0, 7)}</code></> : null}
        {g.stale && days != null && (
          <span className="text-warn"> · {days} days old: run it again before acting on it</span>
        )}
      </p>
      {g.rules.length > 0 && (
        <p className="text-2xs text-fg-secondary">
          {g.rules.slice(0, 5).map((r) => `${ruleLabel(r.rule)} × ${r.count}`).join(' · ')}
          {g.rules.length > 5 ? ` · ${g.rules.length - 5} more rules` : ''}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {info?.page && !pageIsHere && (
          <Link to={info.page.to} className={`text-xs ${LINK_ACCENT}`}>
            {info.page.label} →
          </Link>
        )}
      </div>
      {g.open > 0 && (
        <details open={g.open <= 3 || linkedHere}>
          <summary className="cursor-pointer text-xs text-fg-muted hover:text-fg">
            {findingsDisclosureLabel(g.open, shown.length)}
          </summary>
          <div className="mt-1 flex flex-col">
            <ListRows aria-label={`${gateLabel(g.gate)} findings`}>
            {shown.map((f) => {
              const caps = spendCapSuggestion(f)
              return (
                <GateFindingCard
                  key={f.id}
                  f={f}
                  inGroup
                  action={
                    <>
                      <CopyFixPromptButton finding={f} />
                      {caps && <ApplySuggestedCapsButton projectId={projectId} values={caps} />}
                      <DismissFindingButton projectId={projectId} findingId={f.id} onDismissed={onChanged} />
                    </>
                  }
                />
              )
            })}
            </ListRows>
            {g.findings.length > shown.length && (
              <p className="text-2xs text-fg-faint">
                {g.findings.length - shown.length} more not shown. MCP <code className="font-mono">list_gate_findings</code> lists all of them.
              </p>
            )}
          </div>
        </details>
      )}
    </div>
  )
}

/** A check whose recent newest run has nothing open: one line with when it ran. */
function QuietCheckRow({ group: g }: { group: CheckGroup }) {
  const info = gateInfo(g.gate)
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2 text-xs" data-check={g.gate}>
      <span className="flex items-center gap-1.5 text-fg" title={info?.checks}>
        <StatusGlyph tone={g.status === 'pass' ? 'ok' : 'off'} />
        {gateLabel(g.gate)}
      </span>
      <span className="text-2xs text-fg-muted">
        {g.ranAt ? <span title={consoleDate(g.ranAt, { time: true })}>{formatRelative(g.ranAt)}</span> : 'Unknown run time'}
      </span>
    </li>
  )
}
