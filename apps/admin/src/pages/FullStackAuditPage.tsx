// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/FullStackAuditPage.tsx
 * PURPOSE: /fullstack-audit — every check Mushi Mushi runs on this app, worst first, beside the one in hand
 *          with its open findings (the newest run per check, ADR 0018), and the app's own database. The
 *          counts are the server's exact ones, the same the sidebar shows. "Run audit" reads the linked
 *          Supabase project (advisors, RLS, recent API errors) and starts the old checks again; its answer
 *          is a row of its own. A partial read is "Incomplete", and a check that never ran is no pass.
 *
 * Data: GET /v1/admin/inventory/:id/findings, GET /v1/admin/fullstack-audit/stats,
 *       GET /v1/admin/projects/:id/vulnerabilities and …/db-advisors; POST …/audit, POST …/vulnerabilities/scan
 * Address: ?item= the row in hand (a check's id, "dependency-holes", "database-health" or "audit"). The old
 *          #check-<id>, #dependency-holes and #database-health still open theirs.
 */

import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { holesWord, KnownHolesPane, type KnownHolesView } from '../components/code-health/KnownHolesPane'
import { AuditResultPane, auditVerdict, type AuditResult } from '../components/fullstack-audit/AuditResultPane'
import { CheckPane } from '../components/fullstack-audit/CheckPane'
import { checkReason, checkWord, HOLES_GATE, isQuiet } from '../components/fullstack-audit/checkWords'
import { DatabaseHealthPane, databaseState, type DbHealthPayload } from '../components/fullstack-audit/DatabaseHealthPane'
import type { FullstackAuditStats } from '../components/fullstack-audit/FullstackAuditStatsTypes'
import { CopyFixPromptButton } from '../components/gates/CopyFixPromptButton'
import { NoAppState } from '../components/NoAppState'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PhoneLead } from '../components/phone/PhoneBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { StateMarks } from '../components/signal/StateMarks'
import { RunLine } from '../components/signal/RunLine'
import { StatusPill } from '../components/signal/StatusMark'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { PaneBody } from '../components/split/PaneBody'
import { PaneItem } from '../components/split/PaneItem'
import { PaneGroup } from '../components/split/PaneList'
import { Btn, ErrorAlert } from '../components/ui'
import { apiErrorText } from '../lib/apiErrorText'
import { pluralizeWithCount } from '../lib/format'
import { findingsReadTruncated, groupFindingsByCheck, latestOpenFindings, latestRunPerGate, type CheckGroup, type GateFindingsPayload } from '../lib/gateFindings'
import { gateLabel } from '../lib/gateLabels'
import { describeApiError } from '../lib/humanizeApiError'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT, type StatusWordState } from '../lib/statusWords'
import { apiFetch, apiFetchMutate, invalidateApiCache } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { useEntitlements } from '../lib/useEntitlements'
import { useFollowRun, type FollowState } from '../lib/useFollowRun'
import { usePageData } from '../lib/usePageData'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'

/** The dependency check: its own pane lists the upgrades, so its findings are never listed twice. */
const HOLES = 'dependency-holes'
const DATABASE = 'database-health'
const AUDIT = 'audit'

type GroupId = 'look' | 'backend' | 'quiet'

interface Row {
  id: string
  group: GroupId
  name: string
  at: string | null
  state: StatusWordState
  words: string
  check?: CheckGroup
}

/** Worst first: what blocks, then the rest that needs a look, then what has no answer. */
const RANK: Record<StatusWordState, number> = { blocks: 0, needs_you: 1, not_checked: 2, running: 3, ok: 4 }

/** With no result after this long, the page says so. */
const FOLLOW_MS = 5 * 60_000

/**
 * Exported for tests; page modules are knip entries, so it carries no tag. The checks whose newest
 * run ended in `error`, by name. The stats' failedGateCount counts `fail` runs, which are failing
 * checks with findings, not unfinished ones (2026-11-18).
 */
export function unfinishedChecks(payload: GateFindingsPayload | null | undefined): string[] {
  if (!payload) return []
  return [...latestRunPerGate(payload.runs).values()].filter((r) => r.status === 'error').map((r) => gateLabel(r.gate))
}

/**
 * Exported for tests; page modules are knip entries, so it carries no tag. The page's first sentence, from
 * the server's exact counts (fullstack-audit/stats), never from the capped findings list. `look`: the checks
 * the list marks as needing a person; the counts leave out findings below a warning, so it is asked for too.
 */
export function auditSentence(stats: FullstackAuditStats, unfinished: readonly string[] = [], everRan = true, look: readonly string[] = []): string {
  if (stats.topPriority === 'unknown') {
    return `Mushi Mushi could not count the open findings${stats.readError ? `: ${stats.readError.replace(/\.$/, '')}.` : '.'} The list below may still load.`
  }
  if (!everRan) return 'No check has run for this app yet. That is not a pass.'
  const { errorCount: errors, warnCount: warnings, failedGateCount: failing } = stats
  const stuck = unfinished.length > 0 ? ` ${pluralizeWithCount(unfinished.length, 'check')} could not finish: ${unfinished.join(', ')}.` : ''
  if (errors + warnings === 0) {
    const nothing = look.length > 0 ? `${pluralizeWithCount(look.length, 'check')} ${look.length === 1 ? 'needs' : 'need'} you: ${look.join(', ')}.` : 'Nothing is open in the newest run of each check.'
    return `${failing > 0 ? `${pluralizeWithCount(failing, 'check')} failing.` : nothing}${stuck}`
  }
  const parts = [errors > 0 ? pluralizeWithCount(errors, 'error') : null, warnings > 0 ? pluralizeWithCount(warnings, 'warning') : null].filter(Boolean)
  return `${parts.join(' and ')} ${errors + warnings === 1 ? 'is' : 'are'} open.${stuck}`
}

/** A link from before `?item=`: "#check-schema_drift", "#dependency-holes". */
function itemFromHash(hash: string): string | null {
  const id = hash.slice(1)
  if (id === HOLES || id === DATABASE) return id
  if (!id.startsWith('check-')) return null
  const gate = id.slice('check-'.length)
  return gate === HOLES_GATE ? HOLES : gate
}

export function FullStackAuditPage() {
  const projectId = useActiveProjectId()
  if (projectId) return <Audit key={projectId} projectId={projectId} />
  return (
    <Frame>
      <div className={PANE_PAD}>
        <NoAppState purpose="run a full-stack audit on it" />
      </div>
    </Frame>
  )
}

/** The page's top line, and what fills the window under it. */
function Frame({ actions, children }: { actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-full-stack-audit">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="Front to back check"
          strip={null}
          helpTitle="Front to back check"
          helpWhatIsIt="Every check Mushi Mushi runs on this app (API contract, unused endpoints, schema drift, design tokens, setup and hole checks) with its open findings, plus a one-click read of your linked Supabase backend."
          helpUseCases={[
            'Spot broken API contracts before users hit them',
            'Identify backend endpoints never called by the frontend (orphan features)',
            'Detect schema changes that break active API dependencies',
            'See RLS gaps and DB advisor warnings in one view',
          ]}
          helpHowToUse="Set the Supabase project ref in Settings → General, then add a scoped, read-only Supabase access token under Settings → AI keys → Supabase. Then click Run audit."
        >
          <PhoneLead>{actions}</PhoneLead>
        </PageHeaderBar>
      </div>
      {children}
    </div>
  )
}

function Audit({ projectId }: { projectId: string }) {
  const toast = useToast()
  const { canEditProject } = useEntitlements()
  const locked = canEditProject ? null : 'Viewers have read-only access. Ask a team owner or admin.'
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [quietOpen, setQuietOpen] = useState<boolean | null>(null)
  const [auditing, setAuditing] = useState(false)
  const [starting, setStarting] = useState(false)
  const [result, setResult] = useState<AuditResult | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  const base = `/v1/admin/projects/${projectId}`
  const findingsPath = `/v1/admin/inventory/${encodeURIComponent(projectId)}/findings`
  const findings = usePageData<GateFindingsPayload>(findingsPath)
  const stats = usePageData<FullstackAuditStats>(`/v1/admin/fullstack-audit/stats?project_id=${projectId}`)
  const holes = usePageData<KnownHolesView>(`${base}/vulnerabilities`)
  const database = usePageData<DbHealthPayload | null>(`${base}/db-advisors`)

  const groups = useMemo(() => (findings.data ? groupFindingsByCheck(findings.data) : []), [findings.data])
  const all = useMemo(() => {
    const checks = groups.map((g): Row => {
      const isHoles = g.gate === HOLES_GATE
      return {
        id: isHoles ? HOLES : g.gate,
        group: isQuiet(g) ? 'quiet' : 'look',
        name: isHoles ? 'Known holes in your dependencies' : gateLabel(g.gate),
        at: g.ranAt,
        state: checkWord(g),
        words: checkReason(g),
        check: g,
      }
    })
    if (findings.data && holes.data && !groups.some((g) => g.gate === HOLES_GATE)) {
      const state = holesWord(holes.data)
      checks.push({ id: HOLES, group: state === 'ok' ? 'quiet' : 'look', name: 'Known holes in your dependencies', at: holes.data.lastRun?.checkedAt ?? null, state, words: holes.data.lastRun ? '' : holes.data.available ? 'It runs every day at 05:25 UTC' : 'Not set up on this server yet' })
    }
    const rows = checks.filter((r) => r.group === 'look').sort((a, b) => RANK[a.state] - RANK[b.state])
    if (result) rows.push({ id: AUDIT, group: 'backend', name: 'Audit result', at: result.audit_at, state: auditVerdict(result).state, words: auditVerdict(result).words })
    const db = database.error ? { state: 'not_checked' as const, words: 'It could not be read' } : database.loading && !database.data ? { state: 'running' as const, words: 'Reading your Supabase project' } : databaseState(database.data)
    rows.push({ id: DATABASE, group: 'backend', name: 'Database health', at: null, ...db })
    return [...rows, ...checks.filter((r) => r.group === 'quiet')]
  }, [groups, findings.data, holes.data, result, database.data, database.error, database.loading])

  const inAddress = params.get('item')
  const picked = inAddress ?? itemFromHash(location.hash)
  // The folded group opens for the row a link names, until the person folds it again.
  const isOpen = quietOpen ?? all.some((r) => r.group === 'quiet' && r.id === picked)
  const rows = all.filter((r) => r.group !== 'quiet' || isOpen)

  // Both reads first: otherwise the first row, and what the pane shows, changes under the person's eyes.
  const read = useRef(false)
  if ((findings.data || findings.error) && (stats.data || stats.error)) read.current = true

  // On a phone the pane has the page, so the browser's Back returns to the list.
  const show = (id: string | null) => setParams((now) => withParam(now, 'item', id), { replace: wide !== false || id === null || picked !== null, preventScrollReset: true })
  const inHand = usePaneList<Row>({ rows: read.current ? rows : [], idOf: (r) => r.id, picked, scopeKey: projectId, onPick: show, wide, noun: 'row' })
  const row = wide === false && (picked === null || inHand.missing) ? null : inHand.row

  const reloadFindings = () => {
    // The sidebar and the list read the same counts, so both go together.
    invalidateApiCache(findingsPath)
    invalidateApiCache('/v1/admin/fullstack-audit/stats')
    findings.reload()
    stats.reload()
  }

  // ── What was started here is followed until its result is in ──
  const waiting = result
    ? (result.gate_refresh?.triggered ?? []).filter((gate) => {
        const ranAt = groups.find((g) => g.gate === gate)?.ranAt
        return !ranAt || Date.parse(ranAt) < Date.parse(result.audit_at)
      })
    : []
  const gatesRun = useFollowRun({ mark: result ? (waiting.length > 0 ? 'waiting' : 'done') : undefined, read: reloadFindings, limitMs: FOLLOW_MS })
  const holesAt = holes.data ? (holes.data.lastRun?.checkedAt ?? null) : undefined
  const holesRun = useFollowRun({
    mark: holesAt,
    read: () => {
      holes.reload()
      reloadFindings()
    },
    limitMs: FOLLOW_MS,
  })
  const checking = holesRun.state === 'running'

  const runAudit = async () => {
    setAuditing(true)
    setFailure(null)
    try {
      const res = await apiFetch<AuditResult>(`${base}/audit`, { method: 'POST', body: '{}' })
      if (res.ok && res.data) {
        setResult(res.data)
        if (res.data.gate_refresh?.triggered?.length) gatesRun.start('waiting')
        reloadFindings()
        show(AUDIT)
      } else setFailure(describeApiError(res.error, 'The audit failed').hint)
    } catch {
      setFailure('The audit could not run. Check your connection and try again.')
    } finally {
      setAuditing(false)
    }
  }
  const checkHoles = async () => {
    setStarting(true)
    try {
      const res = await apiFetchMutate<{ queued: boolean }>(`${base}/vulnerabilities/scan`, { method: 'POST', body: '{}' })
      // 409 RUN_IN_PROGRESS: a check is already running, so there is one to follow.
      if (res.ok || res.error?.code === 'RUN_IN_PROGRESS') holesRun.start(holesAt)
      else toast.error('The check could not start', apiErrorText(res.error, 'Try again in a moment.'))
    } catch {
      toast.error('The check could not start', 'Check your connection and try again.')
    } finally {
      setStarting(false)
    }
  }

  const everRan = findings.data ? groups.length > 0 : true
  const top = findings.data ? latestOpenFindings(findings.data)[0] ?? null : null
  // The pane's own button covers the top finding once its check is in hand.
  const topInHand = top !== null && row?.check?.gate === top.gate
  const truncated = findings.data ? findingsReadTruncated(findings.data) : false
  const named = (state: FollowState) => [...(gatesRun.state === state ? waiting.map(gateLabel) : []), ...(holesRun.state === state ? ['Known holes in your dependencies'] : [])]
  const running = named('running')
  const late = named('late')

  const instead = !read.current ? (
    <PanelSkeleton rows={5} label="Loading the checks" inCard={false} />
  ) : !findings.data && !stats.data ? (
    <ErrorAlert title="The checks could not be read" message={findings.error ?? undefined} onRetry={reloadFindings} />
  ) : null

  const runButton = (variant: 'primary' | 'ghost') => !canEditProject ? null : (
    <Btn kind="run" size="sm" variant={variant} onClick={() => void runAudit()} loading={auditing} disabled={auditing} title="Read your linked backend and start the old checks again">
      {auditing ? 'Running audit…' : 'Run audit'}
    </Btn>
  )

  const strip = 'border-b border-rule-subtle px-4 py-3'
  const head = (
    <div className="layout-nested flex shrink-0 flex-col bg-surface-raised">
      {stats.data ? (
        <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule-subtle px-4 py-1.5 text-sm" data-testid="audit-status">
          <p className="ground-word min-w-0 flex-1 basis-64 text-fg">{auditSentence(stats.data, unfinishedChecks(findings.data), everRan, all.filter((r) => r.group === 'look' && (r.state === 'blocks' || r.state === 'needs_you')).map((r) => r.name))}</p>
          {everRan ? null : runButton('primary')}
          {/* The check in hand has the filled button of its own; on a phone's list this is the only one. */}
          {top && !topInHand ? <CopyFixPromptButton finding={top} variant={row ? 'tonal' : 'primary'} label="Copy fix prompt for the top finding" /> : null}
          {/* The words stand in the list below; a mark opens its check there. */}
          {everRan ? <StateMarks counts={false} label="Checks of this app" marks={[...all].sort((a, b) => RANK[a.state] - RANK[b.state]).map((r) => ({ id: r.id, label: r.name, status: STATUS_WORD_MARK[r.state], word: STATUS_WORD_TEXT[r.state], onOpen: () => { if (r.group === 'quiet') setQuietOpen(true); inHand.pick(r.id) } }))} /> : null}
        </div>
      ) : (
        <div className={strip}><ErrorAlert title="The open findings could not be counted" message={stats.error ?? undefined} onRetry={stats.reload} /></div>
      )}
      {canEditProject ? null : <div className="border-b border-rule-subtle px-4 py-2"><ReadOnlyLine /></div>}
      {failure ? <div className={strip}><ErrorAlert title="The audit failed" message={failure} onRetry={() => void runAudit()} /></div> : null}
      <RunLine
        testId="audit-running"
        className="border-b border-rule-subtle px-4 py-2"
        state={running.length > 0 ? 'running' : late.length > 0 ? 'late' : gatesRun.state === 'ended' || holesRun.state === 'ended' ? 'ended' : 'idle'}
        running={`Running: ${running.join(', ')}. The results show here by themselves.`}
        ended={{ status: 'idle', text: 'The checks have ended. Their results are below.' }}
        late={`No new result after 5 minutes: ${late.join(', ')}. Run it again, or look later.`}
      />
      {findings.error ? <div className={strip}><ErrorAlert title="The findings could not be read" message={findings.error} onRetry={findings.reload} /></div> : null}
      {truncated ? <p className={`${strip} text-sm text-fg-secondary`}>Only the newest 500 findings were read, so a check may have more than its row says.</p> : null}
      {inHand.missing ? (
        <p className={`${strip} text-sm text-fg-secondary`} data-testid="audit-item-missing">
          {picked === AUDIT ? `An audit result shows only right after the run.${canEditProject ? ' Press Run audit for a new one.' : ''}` : 'The check in this link has no result for this app.'}
        </p>
      ) : null}
    </div>
  )

  const quiet = all.filter((r) => r.group === 'quiet')
  const titles: ReadonlyArray<{ id: GroupId; title: string }> = [
    { id: 'look', title: 'Checks to look at' },
    { id: 'backend', title: 'Your backend' },
    { id: 'quiet', title: quiet.every((r) => r.state === 'ok') ? 'Checks OK' : 'Checks with nothing to fix' },
  ]
  const list = titles.map((g) => {
    const inGroup = all.filter((r) => r.group === g.id)
    if (inGroup.length === 0) return null
    const folds = g.id === 'quiet'
    return (
      <PaneGroup key={g.id} strong title={g.title} count={inGroup.length} open={!folds || isOpen} onToggle={folds ? () => setQuietOpen(!isOpen) : undefined} data-testid={`audit-${g.id}`}>
        <ul aria-label={g.title}>
          {inGroup.map((r) => (
            <PaneItem
              key={r.id}
              id={r.id}
              name={r.name}
              at={r.at}
              current={wide === true && inHand.rowId === r.id}
              to={{ search: withParam(params, 'item', r.id).toString() }}
              onPick={() => inHand.pick(r.id)}
              data-testid="audit-row"
            >
              <StatusPill status={STATUS_WORD_MARK[r.state]} label={STATUS_WORD_TEXT[r.state]} className="text-sm! text-fg!" />
              <span className="min-w-0 flex-1 basis-40 truncate" title={r.words}>{r.words}</span>
            </PaneItem>
          ))}
        </ul>
      </PaneGroup>
    )
  })

  const pane = !row ? null : row.id === HOLES ? (
    holes.data ? (
      <KnownHolesPane
        projectId={projectId}
        view={holes.data}
        locked={locked}
        checking={starting || checking}
        onCheck={() => void checkHoles()}
        onChanged={() => { holes.reload(); reloadFindings() }}
      />
    ) : holes.error ? (
      <ErrorAlert title="The known holes could not be read" message={holes.error} onRetry={holes.reload} />
    ) : (
      <PanelSkeleton rows={4} label="Reading the known holes" inCard={false} />
    )
  ) : row.id === DATABASE ? (
    database.error ? (
      <ErrorAlert title="Database health could not be read" message={database.error} onRetry={database.reload} />
    ) : database.loading && !database.data ? (
      <PanelSkeleton rows={4} label="Reading your Supabase project" inCard={false} />
    ) : (
      <DatabaseHealthPane payload={database.data} readAt={database.lastFetchedAt} />
    )
  ) : row.id === AUDIT ? (
    result ? <AuditResultPane result={result} /> : null
  ) : row.check ? (
    <CheckPane key={row.id} projectId={projectId} group={row.check} onChanged={reloadFindings} />
  ) : null

  return (
    <Frame actions={everRan || !stats.data ? runButton('ghost') : null}>
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={instead}
        id="fullstack-audit"
        listName="check list"
        listRef={inHand.listRef}
        listTestId="audit-list"
        head={head}
        list={list}
        label="The selected check"
        itemId={row?.id ?? null}
        pane={pane}
        back={picked && !inHand.missing ? { label: 'Back to the checks', noun: 'row', onBack: () => show(null), onPrevious: inHand.onPrevious, onNext: inHand.onNext } : null}
      />
    </Frame>
  )
}
