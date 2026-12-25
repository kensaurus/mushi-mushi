/**
 * FullStackAuditPage — One-click PM Full-Stack Audit.
 *
 * The body is the open findings of every check (GateFindingsSection, the
 * newest run per gate, GET /v1/admin/inventory/:id/findings, ADR 0018): the
 * same rule the sidebar and readout counts use (GET /v1/admin/fullstack-audit/stats).
 *
 * "Run audit" (POST /v1/admin/projects/:id/audit) reads the linked Supabase
 * backend (advisors, RLS, recent API errors), restarts stale checks, and then
 * refreshes that one findings list. Its own card keeps only what the list
 * cannot show: the verdict, the backend problems, which checks were restarted,
 * and every read that failed (`read_errors`), so a partial read reads
 * "Incomplete", never "All clear".
 */

import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Btn, Callout, PageColumns, Section, ErrorAlert } from '../components/ui'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageLoadError } from '../components/PageLoadError'
import { apiFetch, invalidateApiCache } from '../lib/supabase'
import { describeApiError } from '../lib/humanizeApiError'
import { usePageData } from '../lib/usePageData'
import { FullStackAuditReadout } from '../components/fullstack-audit/FullStackAuditReadout'
import {
  EMPTY_FULLSTACK_AUDIT_STATS,
  type FullstackAuditStats,
} from '../components/fullstack-audit/FullstackAuditStatsTypes'
import { CHIP_TONE } from '../lib/chipTone'
import { gateLabel } from '../lib/gateLabels'
import { GateFindingsSection } from '../components/gates/GateFindingsSection'
import { CopyFixPromptButton } from '../components/gates/CopyFixPromptButton'
import { KnownHolesCard } from '../components/code-health/KnownHolesCard'
import { DatabaseHealthCard } from '../components/fullstack-audit/DatabaseHealthCard'
import { PageStatus, type PageStatusTone } from '../components/ui/page-status'
import { latestOpenFindings, latestRunPerGate, type GateFindingsPayload } from '../lib/gateFindings'
import { pluralizeWithCount, consoleDate } from '../lib/format'
import { StatusGlyph, TONE_INK, type SignalTone } from '../components/signal/StatusGlyph'

// ─── Local type definitions (mirrors fullstack-audit.ts response shapes) ─────

interface AuditFinding {
  severity: 'error' | 'warn' | 'info'
  category: string
  title: string
  detail: string
  fix_available?: boolean
}

interface AuditResult {
  audit_at: string
  /** null when the project settings could not be read. */
  backend_linked: boolean | null
  recent_backend_errors: number
  /** Reads that failed; the verdict is then `unknown` unless an error was found. */
  read_errors: string[]
  summary: {
    overall: 'pass' | 'warn' | 'fail' | 'unknown'
  }
  findings: AuditFinding[]
  /** Stale checks this audit restarted; absent on an older server. */
  gate_refresh?: { triggered: string[]; skipped: Array<{ gate: string; reason: string }> }
}

/** Audit findings the per-check list does not hold: the linked backend's own reads. */
const BACKEND_CATEGORIES = new Set(['advisor', 'rls_gap', 'backend_error'])

/** Verdict, when, backend link, backend problems and restarted checks, in one card. */
function AuditResultCard({ result }: { result: AuditResult }) {
  const { overall } = result.summary
  const tone =
    overall === 'fail'
      ? CHIP_TONE.danger
      : overall === 'warn' || overall === 'unknown'
        ? CHIP_TONE.warn
        : CHIP_TONE.ok
  const label =
    overall === 'fail'
      ? 'Issues found'
      : overall === 'warn'
        ? 'Warnings'
        : overall === 'unknown'
          ? 'Incomplete: some checks could not be read'
          : 'All clear'
  const backend = result.findings.filter((f) => BACKEND_CATEGORIES.has(f.category))
  const restarted = result.gate_refresh?.triggered ?? []

  return (
    <div className="space-y-2">
      <div className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-4 py-3 ${tone}`}>
        <p className="text-sm font-semibold">{label}</p>
        <p className="text-xs text-fg-faint">
          Audited {consoleDate(result.audit_at, { time: true })} ·{' '}
          {result.backend_linked === null
            ? 'Backend link unknown'
            : result.backend_linked
              ? 'Backend linked'
              : 'Backend not linked'}
        </p>
      </div>

      {result.read_errors.length > 0 && (
        <Callout tone="warn" label="Some checks could not be read">
          <ul className="flex list-disc flex-col gap-0.5 pl-4 text-xs text-fg-secondary" role="status">
            {result.read_errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </Callout>
      )}

      {backend.length > 0 && (
        // Rows with a status glyph, not a card per finding; past five they fold (2026-11-19).
        <details open={backend.length <= 5} className="space-y-1">
          <summary className="cursor-pointer text-xs font-medium text-fg-secondary hover:text-fg">Your backend ({backend.length})</summary>
          <ul className="flex flex-col divide-y divide-edge-subtle" data-testid="audit-backend-findings">
            {backend.map((f, i) => (
              <li key={i} className="flex items-start gap-2 py-1.5">
                <StatusGlyph tone={f.severity === 'error' ? 'danger' : f.severity === 'warn' ? 'warn' : 'off'} label={f.severity === 'error' ? 'Error' : f.severity === 'warn' ? 'Warning' : 'Note'} className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-fg">{f.title}</p>
                  <p className="text-xs text-fg-secondary">{f.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}

      {restarted.length > 0 && (
        <p className="text-xs text-fg-muted" role="status">
          Restarted {restarted.map(gateLabel).join(', ')}: their new results land in the list below when they finish.
        </p>
      )}
    </div>
  )
}

/**
 * Exported for tests; page modules are knip entries, so it carries no tag. The checks whose newest
 * run ended in `error` ("Could not finish" in the list), by name. The stats' failedGateCount counts
 * `fail` runs, which are failing checks with findings, not unfinished ones (2026-11-18: the banner
 * said "2 checks could not finish" over two checks that had run and failed).
 */
export function unfinishedChecks(payload: GateFindingsPayload | null | undefined): string[] {
  if (!payload) return []
  return [...latestRunPerGate(payload.runs).values()].filter((r) => r.status === 'error').map((r) => gateLabel(r.gate))
}

/**
 * Exported for tests; page modules are knip entries, so it carries no tag. The status, from the server's
 * exact counts (fullstack-audit/stats), never from the capped findings list. `sentence` is the plain
 * text (page context, screen readers); the banner draws it as marks.
 */
export function auditStatus(stats: FullstackAuditStats, unfinished: readonly string[] = []): { tone: PageStatusTone; sentence: string } {
  if (stats.topPriority === 'unknown') {
    return { tone: 'warn', sentence: `Mushi Mushi could not count the open findings${stats.readError ? `: ${stats.readError.replace(/\.$/, '')}.` : '.'} The list below may still load.` }
  }
  const { errorCount: errors, warnCount: warnings, failedGateCount: failing } = stats
  const stuck = unfinished.length > 0 ? ` ${pluralizeWithCount(unfinished.length, 'check')} could not finish: ${unfinished.join(', ')}.` : ''
  if (errors + warnings === 0) {
    return {
      tone: failing > 0 ? 'danger' : unfinished.length > 0 ? 'warn' : 'ok',
      sentence: `${failing > 0 ? `${pluralizeWithCount(failing, 'check')} failing.` : 'Nothing is open in the newest run of each check.'}${stuck}`,
    }
  }
  const parts = [errors > 0 ? pluralizeWithCount(errors, 'error') : null, warnings > 0 ? pluralizeWithCount(warnings, 'warning') : null].filter(Boolean)
  return {
    tone: errors > 0 || failing > 0 ? 'danger' : 'warn',
    sentence: `${parts.join(' and ')} ${errors + warnings === 1 ? 'is' : 'are'} open.${stuck}`,
  }
}

function Mark({ tone, n, word, testId }: { tone: SignalTone; n: number; word: string; testId: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap" data-testid={testId}>
      <StatusGlyph tone={tone} />
      <span className={`font-extrabold tabular-nums ${TONE_INK[tone]}`}>{n}</span>
      <span className="text-fg-secondary">{word}</span>
    </span>
  )
}

/** The banner as marks: ▲ errors, ◆ warnings, and each check that could not finish by name, hatched (unknown). */
function AuditMarks({ stats, unfinished }: { stats: FullstackAuditStats; unfinished: readonly string[] }) {
  const { errorCount: errors, warnCount: warnings, failedGateCount: failing } = stats
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="audit-marks">
      {errors > 0 && <Mark tone="danger" n={errors} word={errors === 1 ? 'error' : 'errors'} testId="audit-mark-errors" />}
      {warnings > 0 && <Mark tone="warn" n={warnings} word={warnings === 1 ? 'warning' : 'warnings'} testId="audit-mark-warnings" />}
      {errors + warnings === 0 && failing > 0 && <Mark tone="danger" n={failing} word="failing" testId="audit-mark-failing" />}
      {/* Unknown is not clear: no green mark beside a check that could not finish. */}
      {errors + warnings + failing === 0 && unfinished.length === 0 && <Mark tone="ok" n={0} word="open" testId="audit-mark-clear" />}
      {unfinished.length > 0 && (
        <span className="inline-flex flex-wrap items-center gap-1" data-testid="audit-unfinished">
          <Mark tone="off" n={unfinished.length} word="could not finish:" testId="audit-mark-unfinished" />
          {unfinished.map((name) => (
            <span key={name} className="ci-nodata rounded-sm border border-edge-subtle px-1.5 text-2xs whitespace-nowrap text-fg-secondary">
              {name}
            </span>
          ))}
        </span>
      )}
    </span>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export function FullStackAuditPage() {
  const { canEditProject } = useEntitlements()
  const projectId = useActiveProjectId()
  const statsPath = projectId ? `/v1/admin/fullstack-audit/stats?project_id=${projectId}` : null
  const {
    data: auditStatsData,
    loading: statsLoading,
    error: statsError,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
    reload: reloadStats,
  } = usePageData<FullstackAuditStats>(statsPath, { deps: [projectId] })
  const auditStats = auditStatsData ?? EMPTY_FULLSTACK_AUDIT_STATS
  const [result, setResult] = useState<AuditResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [findingsKey, setFindingsKey] = useState(0)
  // Same path as the list below, so the request is shared; it gives the top finding.
  const findingsPath = projectId ? `/v1/admin/inventory/${encodeURIComponent(projectId)}/findings` : null
  const { data: findingsData } = usePageData<GateFindingsPayload>(findingsPath, { deps: [projectId, findingsKey] })
  const topFinding = findingsData ? latestOpenFindings(findingsData)[0] ?? null : null
  // The aside's two reads, the same paths its cards read at the same moment (apiFetch folds them
  // into one request each). The aside shows once both have answered: shown one at a time, the
  // second pushed the first down the page as it loaded (C6 layout shift, 2026-12-10).
  const holesRead = usePageData<unknown>(projectId ? `/v1/admin/projects/${projectId}/vulnerabilities` : null)
  const dbRead = usePageData<unknown>(projectId ? `/v1/admin/projects/${projectId}/db-advisors` : null)
  const asideReady = !(holesRead.loading && !holesRead.data) && !(dbRead.loading && !dbRead.data)
  const unfinished = unfinishedChecks(findingsData)
  const status = auditStatsData ? auditStatus(auditStats, unfinished) : null
  const unknownCounts = auditStats.topPriority === 'unknown'
  // Code size links to #dependency-holes and other pages to #check-<gate>; React Router does
  // not scroll to hashes. The check cards exist only once the findings have loaded.
  const location = useLocation()
  useEffect(() => {
    const target = location.hash.slice(1)
    if (!projectId || (target !== 'dependency-holes' && !target.startsWith('check-'))) return
    document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    // #dependency-holes exists once the aside has filled.
  }, [location.hash, location.key, projectId, findingsData, asideReady])

  const runAudit = useCallback(async () => {
    if (!projectId) return
    setLoading(true)
    setError(null)
    try {
      const res = await apiFetch<AuditResult>(`/v1/admin/projects/${projectId}/audit`, {
        method: 'POST',
        body: '{}',
      })
      if (res.ok && res.data) {
        setResult(res.data)
        // The findings list and the counts are re-read, never duplicated here.
        invalidateApiCache(`/v1/admin/inventory/${projectId}/findings`)
        invalidateApiCache('/v1/admin/fullstack-audit/stats')
        setFindingsKey((k) => k + 1)
        reloadStats()
      } else {
        setError(describeApiError(res.error, 'The audit failed').hint)
      }
    } catch {
      setError('The audit could not run. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [projectId, reloadStats])

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-full-stack-audit">
      <PageHeaderBar
        title="Full-stack audit"

        helpTitle="Full-stack audit"
        helpWhatIsIt="Every check Mushi Mushi runs on this app (API contract, unused endpoints, schema drift, design tokens, setup and hole checks) with its open findings, plus a one-click read of your linked Supabase backend."
        helpUseCases={[
          'Spot broken API contracts before users hit them',
          'Identify backend endpoints never called by the frontend (orphan features)',
          'Detect schema changes that break active API dependencies',
          'See RLS gaps and DB advisor warnings in one view',
        ]}
        helpHowToUse="Set the Supabase project ref in Settings → General, then add a scoped, read-only Supabase access token under Settings → AI keys → Supabase. Then click Run audit."
      >
        {/* No app, no audit to run: the page leads with the setup step instead (review r4). */}
        <PhoneLead>
        {projectId && canEditProject ? (
          <Btn kind="run"
            variant={topFinding ? 'ghost' : 'primary'}
            size="sm"
            onClick={runAudit}
            disabled={loading}
            loading={loading}
          >
            {loading ? 'Running audit…' : 'Run audit'}
          </Btn>
        ) : null}
        </PhoneLead>
      </PageHeaderBar>

      {!projectId && (
        <NoAppState purpose="run a full-stack audit on it" />
      )}

      {projectId ? <ReadOnlyLine /> : null}

      {projectId && status ? (
        <PageStatus
          ariaLabel="Audit status"
          tone={status.tone}
          marked={!unknownCounts}
          sentence={unknownCounts ? status.sentence : <AuditMarks stats={auditStats} unfinished={unfinished} />}
          freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
          action={topFinding ? <CopyFixPromptButton finding={topFinding} variant="primary" label="Copy fix prompt for the top finding" /> : undefined}
          data-testid="audit-status"
        />
      ) : projectId && statsError ? (
        // The counts did not load: say so, with a retry, never a "Counting…" line that stays up.
        <PageLoadError resource="the audit counts" error={statsError} endpoint={statsPath ?? undefined} onRetry={reloadStats} />
      ) : projectId && statsLoading ? (
        // The status line's place, held while the counts load: it appearing later pushed the whole
        // page down (C6 layout shift, 2026-12-10).
        <PageStatus ariaLabel="Audit status" tone="neutral" sentence="Counting the open findings…" data-testid="audit-status-loading" />
      ) : null}

      {error && <ErrorAlert title="The audit failed" message={error} onRetry={projectId ? () => void runAudit() : undefined} />}

      {result && <AuditResultCard result={result} />}

      {/* Desktop (2026-12-10): the open findings in the main column; the dependency holes and the
          linked database's health beside them, instead of three long sections down the left. */}
      {projectId && (
      <PageColumns
        asideLabel="Dependencies and database"
        aside={
          <>
            {!asideReady && <p className="text-sm text-fg-muted" role="status">Reading your dependencies and database…</p>}
            {/* Mounted from the start, so each card's read is the page's one request; shown once both answered. */}
            <div className={asideReady ? 'flex min-w-0 flex-col gap-6' : 'hidden'} data-testid="audit-aside-cards">
              <div id="dependency-holes" className="scroll-mt-4">
                {/* Upgrades per package, with scan, dismiss and a fix prompt (vuln-watch, ADR 0038). Moved here from Code size. */}
                <KnownHolesCard projectId={projectId} />
              </div>
              <DatabaseHealthCard projectId={projectId} />
            </div>
          </>
        }
      >
        <Section
          title="Open findings by check"
          hint="The newest run of every check, with the file, line and rule behind each count."
        >
          <GateFindingsSection
            projectId={projectId}
            neverRunText="No check has run for this project yet."
            refreshKey={findingsKey}
            totals={auditStatsData && auditStats.topPriority !== 'unknown' ? { errors: auditStats.errorCount, warnings: auditStats.warnCount } : null}
            shownElsewhere={{ portfolio_radar_vulns: { label: 'Known holes in your dependencies, below', to: '#dependency-holes' } }}
            totalsShownAbove={!!status && !unknownCounts}
          />
        </Section>
      </PageColumns>
      )}

      {projectId ? (
        <PagePosture
          slots={[
            {
              priority: POSTURE_PRIORITY.guide,
              children: (
                <FullStackAuditReadout
                  stats={auditStats}
                  fetchedAt={statsFetchedAt}
                  isValidating={statsValidating}
                />
              ),
            },
          ]}
        />
      ) : null}
    </div>
  )
}
