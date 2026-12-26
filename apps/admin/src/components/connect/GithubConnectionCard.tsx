/**
 * GitHub repository connection status for /connect — preflight-backed.
 * Lists every repo linked to the project (frontend, backend, ...) with its
 * role, so a split frontend/backend project reads as one app.
 */

import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { Btn, Badge } from '../ui'
import { StatusPill } from '../signal/StatusMark'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import { IconArrowRight, IconIntegrations } from '../icons'
import { BrandIcon } from '../ui/BrandIcon'
import { usePageData } from '../../lib/usePageData'
import { repoRoleMeta } from '../../lib/repoRoles'
import { GitHubConnectCard } from '../GitHubConnectCard'
import { isReturningFromGithub } from '../../lib/githubConnect'
import { githubAccessFromPreflight } from '../../lib/githubAccess'

/** The project_repos columns this card reads (GET /v1/admin/repo/repos). */
interface LinkedRepo {
  id: string
  repo_url: string
  role: string
  is_primary: boolean
}

interface GithubConnectionCardProps {
  projectId: string | null
  preflight: PreflightState
  fallbackRepoUrl: string | null
}

/**
 * Whether the app's GitHub repo is connected, read once for the card and for
 * Connect's GitHub step row so the two never disagree (ADR 0069).
 */
export function useGithubConnection(projectId: string | null, preflight: PreflightState, fallbackRepoUrl: string | null) {
  const githubCheck = preflight.checks.find((c) => c.key === 'github')
  const { data: repoData } = usePageData<LinkedRepo[]>(
    projectId ? `/v1/admin/repo/repos?project_id=${encodeURIComponent(projectId)}` : null,
  )
  const linked = Array.isArray(repoData) ? repoData : []
  const repoUrl = preflight.repoUrl ?? fallbackRepoUrl ?? linked[0]?.repo_url ?? null
  const hasGithub = Boolean(repoUrl) && (githubCheck?.ready ?? Boolean(repoUrl))
  const loading = preflight.loading && !repoUrl
  return { githubCheck, linked, repoUrl, hasGithub, loading }
}

export function GithubConnectionCard({
  projectId,
  preflight,
  fallbackRepoUrl,
}: GithubConnectionCardProps) {
  const { projectRole, canEditProject } = useEntitlements()
  const canManage = mayManageActiveOrg(projectRole)
  const { githubCheck, linked, repoUrl, hasGithub, loading } = useGithubConnection(projectId, preflight, fallbackRepoUrl)

  // Not connected (or back from GitHub): the connect flow itself, not a link
  // to another page that has it.
  if (projectId && ((!loading && !hasGithub) || isReturningFromGithub(projectId))) {
    // A linked repo the App cannot reach reads "Repo linked · app access
    // missing" with "Finish connecting", the same status as Integrations.
    return (
      <GitHubConnectCard
        projectId={projectId}
        returnTo="connect"
        currentRepoUrl={repoUrl}
        access={githubAccessFromPreflight(preflight)}
        onConnected={preflight.reload}
        canManage={canManage}
      />
    )
  }

  // The GitHub section on Connect is the card; a second frame here was card in card.
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 py-1">
        <BrandIcon brand="github" size={20} decorative className="text-fg" />
        {/* A floor width so the actions wrap below on a phone instead of
            squeezing the name to "GitHub rep" under them (round-2 review 2026-11-18). */}
        <div className="min-w-44 flex-1">
          <p className="text-sm font-medium text-fg">
            {linked.length > 1 ? `GitHub repositories (${linked.length})` : 'GitHub repository'}
          </p>
          {loading ? (
            <p className="text-xs text-fg-muted" aria-busy="true">Checking connection…</p>
          ) : linked.length > 0 ? (
            <ul className="mt-1 space-y-1">
              {linked.map((repo) => {
                const { label, Icon, tone } = repoRoleMeta(repo.role)
                // Roles tell several repos apart; one repo is just "the repository".
                return (
                  <li key={repo.id} className="flex items-center gap-2 min-w-0">
                    {linked.length > 1 && (
                      <Badge tone={tone} className="text-3xs gap-1 shrink-0">
                        <Icon size={11} />
                        {label}
                      </Badge>
                    )}
                    <span className="text-xs text-fg-muted truncate" title={repo.repo_url}>
                      {repo.repo_url.replace(/^https?:\/\/(www\.)?github\.com\//, '')}
                    </span>
                    {repo.is_primary && linked.length > 1 && <span className="text-3xs text-fg-faint shrink-0">primary</span>}
                  </li>
                )
              })}
            </ul>
          ) : hasGithub && repoUrl ? (
            <p className="text-xs text-fg-muted break-all">{repoUrl}</p>
          ) : (
            <p className="text-xs text-fg-muted">
              {githubCheck?.hint ??
                'Required for upgrade PRs and autofix. Managed in Integrations.'}
            </p>
          )}
        </div>
        {loading ? (
          <StatusPill status="running" label="Checking" />
        ) : hasGithub ? (
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status="passed" label="Connected" />
            {canEditProject && <Btn kind="open" glyph="none" to="/repo" size="sm" variant="ghost" className="gap-1.5">
              {linked.length > 1 ? 'Manage repos' : 'Add a repo'}
              <IconArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Btn>}
            <Btn kind="open" to={`/ci${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}#ci-placement`} size="sm" variant="ghost" title="Where CI runs and how much of it fix pull requests run">
              CI settings
            </Btn>
          </div>
        ) : canManage && (
          <Btn kind="open" glyph="none" to={githubCheck?.fixHref ?? '/integrations/config'} size="sm" variant="ghost" className="gap-1.5 shrink-0">
              <IconIntegrations className="h-3.5 w-3.5" aria-hidden />
              Set up in Integrations
              <IconArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Btn>
        )}
      </div>
    </div>
  )
}
