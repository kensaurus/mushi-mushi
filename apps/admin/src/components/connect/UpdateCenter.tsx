/**
 * Update center — SDK versions and the one upgrade action for /connect.
 *
 * Every line here comes from real state (see lib/updateCenterView.ts): the
 * version your app reports vs the latest stable release, and the latest upgrade job.
 * A version newer than stable (a -next prerelease during the npm soak) reads
 * AHEAD_OF_STABLE_TEXT, never a bare "Up to date" beside an older "Latest"
 * (lead's walk, 2026-12-10).
 * When the app is current there is no upgrade button; when an upgrade PR is
 * already open it is shown with its CI state instead of offering a new one.
 */

import { useEntitlements } from '../../lib/useEntitlements'
import { AHEAD_OF_STABLE_TEXT } from '../../lib/sdkVersionCompare'
import { Link } from 'react-router-dom'
import { Btn, Tooltip, CopyButton, HelpBanner } from '../ui'
import { JobStatusPill } from '../ui/job-status-pill'
import { BumpPlanTable } from './BumpPlanTable'
import { usePhone } from '../../lib/phone'
import { useSdkUpgrade } from '../../lib/useSdkUpgrade'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import { CodeInline } from '../CodePanel'
import { LockfileHelperDisclosure } from '../SdkUpgradeCTA'
import { LINK_ACCENT } from '../../lib/chipTone'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { deriveUpdateCenterView, githubReadyForUpgrade, type UpdateCenterView } from '../../lib/updateCenterView'
import type { SdkStatus } from '../SdkVersionBadge'
import {
  IconGit,
  IconAlertTriangle,
  IconArrowRight,
} from '../icons'
import { HelpNote } from '../ui/HelpNote'

interface UpdateCenterProject {
  id: string
  sdk_package?: string | null
  sdk_version?: string | null
  sdk_latest_version?: string | null
  sdk_status?: SdkStatus | null
}

interface UpdateCenterProps {
  project: UpdateCenterProject
  preflight: PreflightState
  /** False while an open connect step above has the page's one filled button (walk of 2026-12-27: both were filled). */
  leads?: boolean
}


function prNumberFrom(url: string | undefined): string | null {
  const m = url?.match(/\/pull\/(\d+)/)
  return m ? `#${m[1]}` : null
}

function VersionTable({ view }: { view: UpdateCenterView }) {
  const phone = usePhone()
  if (view.packages.length === 0) {
    return (
      <p className="text-xs text-fg-muted">
        Not checked yet: it shows once an app checks in or sends its first report.
      </p>
    )
  }
  // The package name stays on one line ("@mushi-/mushi/web" broke at its hyphen on a phone). Its state has a
  // column of its own; on a phone it stands under the name, where the column was cut.
  const state = (p: UpdateCenterView['packages'][number]) =>
    p.ahead ? (
      <StatusPill status="passed" label={AHEAD_OF_STABLE_TEXT} />
    ) : p.current === true ? (
      <StatusPill status="passed" label="Up to date" />
    ) : p.current === false ? (
      <StatusPill status="slow" label="Update available" />
    ) : null
  return (
    <div className="overflow-x-auto">
    {/* No wider than its four short columns need: the versions stand beside each other to be compared. */}
    <table className="w-full max-w-3xl text-sm" aria-label="Installed and latest SDK versions">
      <thead>
        <tr className="text-left text-xs text-fg-muted">
          <th className="py-1 pr-3 max-sm:pr-2 font-medium">Package</th>
          <th className="py-1 pr-3 max-sm:pr-2 font-medium whitespace-nowrap">In your app</th>
          <th className="py-1 font-medium whitespace-nowrap">Latest stable</th>
          {phone ? null : <th className="py-1 font-medium">State</th>}
        </tr>
      </thead>
      <tbody>
        {view.packages.map((p) => (
          <tr key={p.package} className="border-t border-edge-subtle">
            <td className="py-1.5 pr-3 max-sm:pr-2">
              <span className="block font-semibold sm:whitespace-nowrap">{phone ? p.package.split('/').flatMap((part, i) => (i ? ['/', <wbr key={i} />, part] : [part])) : p.package}</span>
              {phone ? state(p) : null}
            </td>
            <td className="py-1.5 pr-3 max-sm:pr-2">{p.installed ? <span className={`ground-figure ${p.current === false ? 'text-fg-secondary' : 'text-fg'}`}>{p.installed}</span> : 'not checked yet'}</td>
            <td className="py-1.5">{p.latest ? <span className="ground-figure text-fg">{p.latest}</span> : 'not checked yet'}</td>
            {phone ? null : <td className="py-1.5">{state(p)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  )
}

function checkedAgo(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  return s < 60 ? 'just now' : `${Math.round(s / 60)} min ago`
}

const CI_CHIP: Record<UpdateCenterView['ci'], { label: string; status: RunStatus }> = {
  passing: { label: 'CI passing', status: 'passed' },
  failing: { label: 'CI failing', status: 'failed' },
  running: { label: 'CI running', status: 'running' },
  not_checked: { label: 'CI not checked yet', status: 'idle' },
}

export function UpdateCenter({ project, preflight, leads = true }: UpdateCenterProps) {
  const { canEditProject } = useEntitlements()
  const { state, createUpgradePr, refreshUpgradePr, syncStatus } = useSdkUpgrade(project.id)
  const view = deriveUpdateCenterView(project, state)

  const isInFlight = ['queueing', 'queued', 'running', 'awaiting_lockfile'].includes(state.status)
  const githubCheck = preflight.checks.find((c) => c.key === 'github')
  const hasGithubReady = githubReadyForUpgrade(preflight)
  const githubHint = githubCheck && !githubCheck.ready ? githubCheck.hint : null
  const prLabel = prNumberFrom(state.prUrl) ?? 'Upgrade PR'
  const ci = CI_CHIP[view.ci]
  // A merged upgrade PR with a newer release out is history: the page offered
  // its "View PR", "Check CI status" and change table beside the new upgrade
  // (journey walk, 2026-11-28). Then only the new upgrade leads.
  const oldPrIsHistory = view.mode === 'pr_merged' && Boolean(view.upgradeLabel)

  return (
    <div className="space-y-3">
      <VersionTable view={view} />

      {/* Nothing to upgrade until the app reports an SDK version: a brand-new app opened Connect
          on a yellow "GitHub not ready for upgrade PRs" (fresh-account walk, 2026-11-24). */}
      {!hasGithubReady && Boolean(project.sdk_version) && (
        <HelpBanner
          tone="warn"
          title="GitHub not ready for upgrade PRs"
          icon={<IconAlertTriangle className="h-4 w-4 text-warn-foreground" />}
        >
          {githubHint ?? (
            <>
              Connect a GitHub repo in{' '}
              <Link to="/integrations/config#platform-card-github" className="underline focus-visible:ring-2 focus-visible:ring-focus">
                Integrations
              </Link>{' '}
              to enable one-click upgrade PRs.
            </>
          )}
          {githubCheck?.fixHref && (
            <Link
              to={githubCheck.fixHref}
              className="mt-1 inline-flex text-xs font-medium text-link underline underline-offset-2 motion-safe:transition-opacity focus-visible:ring-2 focus-visible:ring-focus"
            >
              Fix GitHub connection
            </Link>
          )}
        </HelpBanner>
      )}

      {/* State line — one sentence about where the upgrade stands. "Up to
          date" needs none: each version row already carries that mark. */}
      {view.mode === 'repo_current' && (
        <p className="text-xs text-fg-muted">
          {state.error ?? 'Your repo already uses the latest @mushi-mushi/* versions.'}
          {view.packages[0]?.current === false
            ? ' Your app still reports an older version — ship a new build to roll it out.'
            : ''}
        </p>
      )}
      {view.mode === 'awaiting_lockfile' && (
        <HelpNote>
          The version bump is pushed. Your Mushi lockfile workflow is refreshing the lockfile; the
          upgrade PR opens on its own within about 30 minutes.
        </HelpNote>
      )}
      {view.mode === 'pr_open' && state.prUrl && (
        <div className="space-y-1.5">
          <p className="flex flex-wrap items-center gap-2 text-xs text-fg">
            <span className="font-medium">
              Upgrade PR {prLabel} is open
              {view.prTargetVersion ? ` (to ${view.prTargetVersion})` : ''}.
            </span>
            <StatusPill status={ci.status} label={ci.label} />
          </p>
          {/* Text walls round 3 regression: the required step stays on screen as one line. */}
          <HelpNote lead={<>Review and merge it on GitHub, then run your package manager if no lockfile workflow did.</>} className="text-xs text-fg-secondary" label="About the lockfile">
              Your Mushi Mushi lockfile workflow refreshes the lockfile on the PR branch; without one, run your package manager after merging.
            </HelpNote>
        </div>
      )}
      {view.mode === 'pr_merged' && !oldPrIsHistory && (
        <p className="text-xs text-fg">
          Upgrade PR {prLabel} merged
          {view.prTargetVersion ? ` (to ${view.prTargetVersion})` : ''}.{' '}
          {view.appBehindPr
            ? `Your app still reports ${view.packages[0]?.installed ?? 'an older version'} — ship a new build to roll it out.`
            : view.packages[0]?.installed
              ? `Your app runs ${view.packages[0].installed}.`
              : ''}
          {view.newerThanPr ? ` A newer release (${view.packages[0]?.latest}) is out since.` : ''}
        </p>
      )}
      {state.syncError && (
        <p className="text-xs text-danger-foreground" role="status">{state.syncError}</p>
      )}
      {!state.syncError && state.checkedAt && !state.syncing && !oldPrIsHistory ? (
        <p className="text-xs text-fg-muted" role="status" data-testid="update-center-ci-checked">
          Checked {checkedAgo(state.checkedAt)}: {ci.label}.
          {view.ci === 'failing' && state.workflowUrl ? (
            <>
              {' '}
              <a href={state.workflowUrl} target="_blank" rel="noopener noreferrer" className={LINK_ACCENT}>
                See the failing run
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      {view.mode === 'failed' && state.error && (
        <p className="text-xs text-danger-foreground">{state.error}</p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {hasGithubReady ? (
          <>
            {(view.mode === 'pr_open' || view.mode === 'pr_merged') && state.prUrl && !oldPrIsHistory ? (
              <Btn kind="open" glyph="none"
                size="sm"
                variant={view.mode === 'pr_open' && leads ? 'primary' : 'ghost'}
                className="gap-2"
                href={state.prUrl}
              >
                
                View PR {prNumberFrom(state.prUrl) ?? ''}
              </Btn>
            ) : null}
            {canEditProject && view.mode === 'pr_open' && view.newerThanPr ? (
              <Tooltip content="Move the open PR to the newest release." side="top">
                <Btn kind="send"
                  size="sm"
                  variant="ghost"
                  disabled={isInFlight}
                  onClick={() => void refreshUpgradePr()}
                  className="gap-2"
                >
                  Update PR to {view.packages[0]?.latest}
                </Btn>
              </Tooltip>
            ) : null}
            {canEditProject && (view.mode === 'pr_open' || view.mode === 'pr_merged') && state.jobId && !oldPrIsHistory ? (
              <Btn kind="bring" glyph="refresh"
                size="sm"
                variant="ghost"
                disabled={isInFlight || state.syncing}
                loading={state.syncing}
                onClick={() => void syncStatus(state.jobId!)}
                className="gap-2"
                data-testid="update-center-check-ci"
              >
                Check CI status
              </Btn>
            ) : null}
            {canEditProject && view.upgradeLabel ? (
              <Btn kind="send"
                size="sm"
                variant={leads ? 'primary' : 'ghost'}
                loading={isInFlight}
                disabled={isInFlight}
                onClick={() => void createUpgradePr()}
                className="gap-2"
              >
                {view.upgradeLabel}
              </Btn>
            ) : null}
            {canEditProject && view.mode === 'failed' ? (
              <Btn kind="send" glyph="refresh"
                size="sm"
                variant={view.upgradeLabel || !leads ? 'ghost' : 'primary'}
                onClick={() => void refreshUpgradePr()}
                className="gap-2"
              >
                Try the upgrade again
              </Btn>
            ) : null}
            {canEditProject && (view.mode === 'not_checked' || view.mode === 'repo_current' || view.mode === 'up_to_date') ? (
              <Tooltip content="Scan your repo's package.json files for older @mushi-mushi/* versions." side="top">
                <Btn kind="send"
                  size="sm"
                  variant="ghost"
                  loading={isInFlight}
                  disabled={isInFlight}
                  onClick={() => void createUpgradePr()}
                  className="gap-2"
                >
                  {view.mode === 'not_checked' ? 'Check my repo' : 'Check again'}
                </Btn>
              </Tooltip>
            ) : null}
          </>
        ) : !canEditProject ? null : (
          <Btn kind="open" glyph="none" to="/connect#connect-github" size="sm" variant="ghost" className="gap-2">
            <IconGit className="h-3.5 w-3.5" aria-hidden />
            Connect GitHub
            <IconArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Btn>
        )}

        {/* A bare copy icon beside "Check again" named nothing (round-3 review, 2026-11-19). */}
        <span className="inline-flex items-center gap-1 text-2xs text-fg-muted">
          {canEditProject ? 'or run' : 'Run'} <code className="font-mono text-fg-secondary">mushi upgrade</code>
          <CopyButton value="mushi upgrade" label="Copy CLI command" copiedLabel="Copied" size="sm" />
        </span>

        {view.mode === 'working' || view.mode === 'awaiting_lockfile' ? (
          <JobStatusPill status={state.status} prUrl={state.prUrl} error={state.error} />
        ) : null}
      </div>

      {state.plan && state.plan.length > 0 && view.mode !== 'up_to_date' && view.mode !== 'pr_merged' && (
        <div>
          <p className="text-xs text-fg-muted mb-1">What the upgrade PR changes in your repo</p>
          <BumpPlanTable bumps={state.plan} />
        </div>
      )}

      {view.mode === 'pr_open' && state.reused && (
        <p className="text-xs text-fg-muted">
          Reused the existing open upgrade PR for this repo — no duplicate branch was created.
          Capacitor/RN projects also need <CodeInline>npx cap sync</CodeInline>.
        </p>
      )}

      {/* The table and the button say what is new; the last upgrade is one quiet line after them. */}
      {oldPrIsHistory ? (
        <p className="text-sm text-fg-secondary" data-testid="update-center-last">
          Last upgrade{view.prTargetVersion ? ` to ${view.prTargetVersion}` : ''}: {prNumberFrom(state.prUrl) ? `PR ${prNumberFrom(state.prUrl)}` : 'its PR'} is merged.
          {view.appBehindPr ? ` Your app still runs ${view.packages[0]?.installed ?? 'an older version'}: ship a new build.` : ''}
        </p>
      ) : null}
      {canEditProject && hasGithubReady && <LockfileHelperDisclosure projectId={project.id} />}
    </div>
  )
}
