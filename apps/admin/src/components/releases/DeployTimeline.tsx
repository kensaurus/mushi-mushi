/**
 * FILE: apps/admin/src/components/releases/DeployTimeline.tsx
 * PURPOSE: What is live, what went out in it, and did it work: the Releases page's first section
 *          (GET /v1/admin/releases/deploys, server _shared/deploy-timeline.ts).
 *
 *            - What is live: the newest deploy that worked, by its version or commit, and the PR it
 *              merged. A version a bug report carried sits under it, labelled "seen in a bug report".
 *            - Merged, not live yet: fixes with no deploy since, each opening its report.
 *            - Deploys: one row per deploy, OK or Needs you (a failed deploy run), its commit and PR,
 *              and the fixes it carried, each Live or Confirmed and opening its report.
 *
 * REGRESSION (lead's walk of the mushi-mushi console, 2026-12-10): the page said "Your app is at
 * 0.1.787" (a bug report five days old) and listed three seven-month-old test release notes, while
 * batch PRs #1452 to #1458 had shipped. Release notes now sit below, under their own heading.
 */

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { usePageData } from '../../lib/usePageData'
import { consoleDate, pluralizeWithCount } from '../../lib/format'
import { DEPLOY_FIRST_ROWS, olderDeploysLabel } from '../../lib/deployTimeline'
import { LINK_ACCENT } from '../../lib/chipTone'
import { CONFIRMED_BY_LINE, type ConfirmedBy } from '../../lib/assessment'
import { CONFIRMED_WORD, DONE_STATUS_HINT, LIVE_WORD } from '../../lib/doneWords'
import { appVersionLabel, liveDeployLabel, type LiveDeploy, type SeenInApp } from '../../lib/projectHome'
import { Badge, Btn, Card, ErrorAlert, ListRow, ListRows, RelativeTime, Skeleton } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import { HelpNote } from '../ui/HelpNote'
import { DeployFlag } from '../ground/placeMarks'
import { DeployAgeText } from '../release/DeployAgeText'

/** @internal Exported for tests. */
export const DEPLOYS_PATH = '/v1/admin/releases/deploys'
/** Fixes listed on a row before "N more". */
const FIRST_FIXES = 3

interface TimelineFix {
  reportId: string
  title: string
  state: 'live' | 'confirmed' | 'merged'
  /** For a confirmed fix: who proved it; absent from an older server. */
  confirmedBy?: ConfirmedBy
  prNumber: number | null
  prUrl: string | null
  at: string | null
}

/** @internal Exported for tests only. */
export interface DeployRow {
  commit: string
  at: string
  ok: boolean
  version: string | null
  workflow: string | null
  runUrl: string | null
  prNumber: number | null
  prUrl: string | null
  fixes: TimelineFix[]
  moreFixes: number
}

export interface DeployTimelineData {
  live: LiveDeploy | null
  seenInApp: SeenInApp | null
  deploys: DeployRow[]
  moreDeploys: number
  notLiveYet: TimelineFix[]
  /** The app has no live site (Home's "Fixes merged (no live site)"): merged fixes are done. Absent from an older server. */
  noLiveSite?: boolean
  /** With no live site: the fixes merged in the window. */
  merged?: TimelineFix[]
  repoUrl: string | null
  windowDays: number
  /** Reads the server could not do; the page names them instead of showing nothing. */
  unread?: string[]
}

/** The words for a fix (doneWords.ts, bug-state.ts): Live, Confirmed at E4, Merged with no deploy since. */
const FIX_WORD: Record<TimelineFix['state'], string> = { live: LIVE_WORD, confirmed: CONFIRMED_WORD, merged: 'Merged' }
const FIX_TONE: Record<TimelineFix['state'], 'ok' | 'info' | 'warn'> = { confirmed: 'ok', live: 'info', merged: 'warn' }
const FIX_HINT: Record<TimelineFix['state'], string> = {
  confirmed: `In production. ${DONE_STATUS_HINT.verified}`,
  live: 'In production. Nobody has confirmed it works for people yet.',
  merged: 'Merged. No deploy that contains it has been seen yet.',
}
/** With no live site a merged fix is done: no amber, no "waiting for a deploy". */
const MERGED_DONE_HINT = 'Merged. This app has no live site, so the fix is done.'

/** @internal Exported for tests. A link to a commit or PR on GitHub, or null when the repo is unknown. */
export function commitHref(repoUrl: string | null, sha: string): string | null {
  return repoUrl ? `${repoUrl}/commit/${sha}` : null
}

function prHref(repoUrl: string | null, n: number, url: string | null): string | null {
  return url ?? (repoUrl ? `${repoUrl}/pull/${n}` : null)
}

function Ext({ href, children, className = '' }: { href: string | null; children: ReactNode; className?: string }) {
  if (!href) return <span className={className}>{children}</span>
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`${LINK_ACCENT} ${className}`}>
      {children}
    </a>
  )
}

function FixLine({ fix, repoUrl, done = false }: { fix: TimelineFix; repoUrl: string | null; done?: boolean }) {
  return (
    <li className="flex min-w-0 items-center gap-2 text-xs" data-testid="release-deploy-fix">
      <Badge tone={done ? 'ok' : FIX_TONE[fix.state]} title={done ? MERGED_DONE_HINT : fix.confirmedBy ? `In production. ${CONFIRMED_BY_LINE[fix.confirmedBy]}` : FIX_HINT[fix.state]} className="shrink-0">
        {FIX_WORD[fix.state]}
      </Badge>
      <Link to={`/reports/${fix.reportId}`} className="min-w-0 truncate text-fg hover:underline" title={fix.title}>
        {fix.title}
      </Link>
      {fix.prNumber ? (
        <Ext href={prHref(repoUrl, fix.prNumber, fix.prUrl)} className="shrink-0 text-xs tabular-nums">
          #{fix.prNumber}
        </Ext>
      ) : null}
    </li>
  )
}

function FixList({ fixes, more = 0, repoUrl, done = false }: { fixes: TimelineFix[]; more?: number; repoUrl: string | null; done?: boolean }) {
  const [all, setAll] = useState(false)
  const shown = all ? fixes : fixes.slice(0, FIRST_FIXES)
  return (
    // Rows 24 px apart, so a tap between two links never opens the wrong bug (2.5.8 spacing).
    <ul className="mt-1 space-y-1">
      {shown.map((f) => (
        <FixLine key={f.reportId} fix={f} repoUrl={repoUrl} done={done} />
      ))}
      {!all && fixes.length > FIRST_FIXES ? (
        <li>
          <button type="button" onClick={() => setAll(true)} className={`text-xs ${LINK_ACCENT}`}>
            {pluralizeWithCount(fixes.length - FIRST_FIXES + more, 'more fix', 'more fixes')}
          </button>
        </li>
      ) : more > 0 ? (
        <li className="text-xs text-fg-muted">{pluralizeWithCount(more, 'more fix', 'more fixes')} in this deploy</li>
      ) : null}
    </ul>
  )
}

/**
 * One deploy, one line (2026-12-10, the lead on the owner's delegation): its state, what went out
 * (version or commit, and its PR), when and how many fixes, and a failed run's link at the right edge.
 * The fixes it carried open with the row; the newest deploy opens by itself.
 */
function DeployLine({ row, repoUrl, first, showWorkflow }: { row: DeployRow; repoUrl: string | null; first: boolean; /** Named only where the app has more than one. */ showWorkflow: boolean }) {
  const fixCount = row.fixes.length + row.moreFixes
  // A commit code is no name (six rows of them told a person nothing): the version, else the day and time; the code follows.
  const code = row.commit.slice(0, 7)
  const name = row.version ? appVersionLabel(row.version) : consoleDate(row.at, { time: true })
  const when = (
    // On a phone the age of a row that does not open starts under its title (flag cell + gap), not under the flag.
    <span className={`whitespace-nowrap tabular-nums ${row.ok && row.fixes.length === 0 ? 'max-sm:pl-13' : ''}`}>
      <DeployAgeText at={row.at} />
    </span>
  )
  return (
    <ListRow
      data-testid="release-deploy-row"
      data={{ ok: row.ok ? 'true' : 'false' }}
      defaultOpen={first}
      toggleLabel={`Fixes in the deploy ${name}`}
      mark={
        <span className="deploy-cell" data-ok={row.ok} title={row.ok ? 'Deployed to production.' : 'The deploy run failed: this commit did not go live.'}>
          <svg viewBox="-12 -30 26 34" width={22} height={28} aria-hidden="true"><DeployFlag x={row.ok ? -5 : 0} y={0} ok={row.ok} tall={fixCount > 0} i={0} /></svg>
          <span className="sr-only">{row.ok ? 'OK' : 'Needs you'}</span>
        </span>
      }
      title={
        // One line: in the row's actions the failed run's link took its width from every other row's title.
        <span className="flex min-w-0 max-w-full items-center gap-x-3 text-sm max-sm:flex-wrap">
          <span className="whitespace-nowrap tabular-nums">{name}</span>
          <Ext href={commitHref(repoUrl, row.commit)} className="whitespace-nowrap font-normal tabular-nums">{code}</Ext>
          {row.prNumber ? <Ext href={prHref(repoUrl, row.prNumber, row.prUrl)} className="whitespace-nowrap">PR #{row.prNumber}</Ext> : null}
          {row.ok ? null : row.runUrl ? (
            <Ext href={row.runUrl} className="whitespace-nowrap font-medium">
              Deploy failed: open the run
            </Ext>
          ) : (
            <span className="whitespace-nowrap font-medium text-danger-foreground">Deploy failed</span>
          )}
          {showWorkflow && row.workflow ? <span className="min-w-0 truncate font-normal text-fg-secondary" title={row.workflow}>{row.workflow}</span> : null}
        </span>
      }
      meta={
        row.ok ? (
          <>
            {when}
            {fixCount > 0 ? <span className="fix-count">{pluralizeWithCount(fixCount, 'fix', 'fixes')}</span> : null}
          </>
        ) : null
      }
      // Without a facts column a failed deploy's line has the room for its link, whole.
      actions={row.ok ? null : <span className="text-2xs text-fg-secondary">{when}</span>}
      detail={row.fixes.length > 0 ? <FixList fixes={row.fixes} more={row.moreFixes} repoUrl={repoUrl} /> : null}
    />
  )
}

/** The one line that says what is live. */
function LiveSummary({ data }: { data: Pick<DeployTimelineData, 'live' | 'seenInApp' | 'deploys' | 'repoUrl' | 'noLiveSite'> }) {
  const { live, seenInApp, repoUrl } = data
  const liveRow = live?.commit ? data.deploys.find((d) => d.ok && d.commit.startsWith(live.commit!.slice(0, 7))) : undefined
  return (
    <div className="space-y-0.5" data-testid="release-live">
      {live ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <StatusWord state="ok" title="The newest deploy that worked." />
          <span>
            <Ext href={live.commit ? commitHref(repoUrl, live.commit) : null} className="font-semibold">
              {liveDeployLabel(live)}
            </Ext>{' '}
            is live, deployed <DeployAgeText at={live.at} />
            {liveRow?.prNumber ? (
              <>
                {' '}
                from <Ext href={prHref(repoUrl, liveRow.prNumber, liveRow.prUrl)}>PR #{liveRow.prNumber}</Ext>
              </>
            ) : null}
            .
          </span>
        </p>
      ) : data.noLiveSite ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <StatusWord state="ok" title="You said this app has no live site." />
          <span>This app has no live site, so a merged fix is done.</span>
        </p>
      ) : (
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <StatusWord state="not_checked" />
          <span>No deploy seen yet.</span>
        </p>
      )}
      {seenInApp && seenInApp.version !== live?.version ? (
        <p className="text-xs text-fg-muted" data-testid="release-seen-in-app">
          {appVersionLabel(seenInApp.version)} seen in a bug report <span className="whitespace-nowrap"><RelativeTime value={seenInApp.at} />.</span>
        </p>
      ) : null}
    </div>
  )
}

/**
 * The page reads DEPLOYS_PATH with its own first load (useDeployTimeline), so the section draws with
 * the page and nothing below it moves when it arrives (check:page-layout C6).
 */
export function useDeployTimeline(enabled: boolean) {
  return usePageData<DeployTimelineData | null>(enabled ? DEPLOYS_PATH : null)
}

export function DeployTimeline({ data, loading, error, pictured = false }: { data: DeployTimelineData | null | undefined; loading: boolean; error: string | null; /** The picture over the page says what is live and how many deploys there were. */ pictured?: boolean }) {
  const [showAll, setShowAll] = useState(false)

  if (error) return <ErrorAlert message={error} />
  if (loading && !data) {
    return (
      <Card className="space-y-2 p-4" aria-busy="true" aria-label="Loading deploys">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-6 w-full" />
        ))}
      </Card>
    )
  }
  if (!data) return null

  const rows = showAll ? data.deploys : data.deploys.slice(0, DEPLOY_FIRST_ROWS)
  const failed = data.deploys.filter((d) => !d.ok).length

  return (
    <Card className="space-y-3 p-4" data-testid="release-deploys">
      {pictured ? null : (
        <>
          <h2 className="section-title">What is live</h2>
          <LiveSummary data={data} />
        </>
      )}

      {data.notLiveYet.length > 0 ? (
        <div data-testid="release-not-live">
          <h3 className="text-xs font-semibold text-fg-secondary">Merged, not live yet ({data.notLiveYet.length})</h3>
          <FixList fixes={data.notLiveYet} repoUrl={data.repoUrl} />
        </div>
      ) : null}

      {data.noLiveSite && (data.merged?.length ?? 0) > 0 ? (
        <div data-testid="release-merged-no-site">
          <h3 className="text-xs font-semibold text-fg-secondary">Merged, last {data.windowDays} days ({data.merged!.length})</h3>
          <FixList fixes={data.merged!} repoUrl={data.repoUrl} done />
        </div>
      ) : null}

      {data.noLiveSite && data.deploys.length === 0 ? null : (
      <div>
        {pictured ? <h2 className="section-title">Newest deploys</h2> : <h3 className="text-xs font-semibold text-fg-secondary">
          Deploys, last {data.windowDays} days ({data.deploys.length + data.moreDeploys}
          {failed > 0 ? `, ${failed} failed` : ''})
        </h3>}
        {data.deploys.length === 0 ? (
          // text walls round 3: the state (and the connect step) is one visible line again (regression from #1498).
          <div className="mt-1 flex items-start gap-1 text-xs text-fg-secondary" data-testid="deploy-none">
            <span>
              No deploy in the last {data.windowDays} days.
              {data.repoUrl ? null : (
                <>
                  {' '}
                  <Link to="/connect" className={LINK_ACCENT}>Connect GitHub</Link>.
                </>
              )}
            </span>
            <HelpNote>
              Mushi Mushi reads GitHub deployments and deploy workflow runs on your main branch
              {data.repoUrl ? '.' : ' once your repo is connected.'}
            </HelpNote>
          </div>
        ) : (
          <ListRows ordered className="mt-1" aria-label="Deploys, newest first">
            {rows.map((row, i) => (
              <DeployLine key={`${row.ok ? 'ok' : 'failed'}:${row.commit}:${row.at}`} row={row} repoUrl={data.repoUrl} first={i === 0} showWorkflow={new Set(data.deploys.map((d) => d.workflow)).size > 1} />
            ))}
          </ListRows>
        )}
        {showAll && data.moreDeploys > 0 ? (
          <p className="mt-1 text-xs text-fg-muted" data-testid="release-deploys-unlisted">
            {pluralizeWithCount(data.moreDeploys, 'older deploy is', 'older deploys are')} counted above but not listed.
          </p>
        ) : null}
        {!showAll && data.deploys.length > DEPLOY_FIRST_ROWS ? (
          <Btn kind="bring" glyph="none" size="sm" variant="ghost" className="mt-1" onClick={() => setShowAll(true)}>
            {pictured ? `Show ${data.deploys.length - DEPLOY_FIRST_ROWS} more` : olderDeploysLabel(data.deploys.length, data.moreDeploys)}
          </Btn>
        ) : null}
      </div>
      )}

      {data.unread && data.unread.length > 0 ? (
        <p className="text-xs text-warn-foreground">Could not read: {data.unread.join(', ')}. Refresh to try again.</p>
      ) : null}
    </Card>
  )
}
