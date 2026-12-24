/**
 * Whether a GitHub deployment went to production. One rule for everything that
 * reacts to a deploy: the Pipeline page, automatic releases and the Ops hub's
 * Slack messages.
 */

/**
 * The names that mean production without GitHub's flag. Vercel calls it "Production – <project>" in a
 * repo with several projects, and leaves the flag false.
 */
const PRODUCTION_NAME_RE = /^(?:prod(?:uction)?|production [\u2013-] \S.*)$/i

interface DeploymentPayload {
  deployment_status?: { environment?: string | null } | null
  deployment?: { environment?: string | null; production_environment?: boolean | null } | null
}

/** The environment a `deployment_status` delivery names, or ''. */
export function deploymentEnvironment(p: DeploymentPayload): string {
  return (p.deployment_status?.environment ?? p.deployment?.environment ?? '').trim()
}

/** True for GitHub's own flag, or a name that means production. */
export function isProductionDeployment(p: DeploymentPayload): boolean {
  return p.deployment?.production_environment === true || PRODUCTION_NAME_RE.test(deploymentEnvironment(p))
}

/**
 * "Production – shop" and "Production – admin" are two sites of one repo, so each has its own thread:
 * a good deploy of one says nothing about the other.
 */
const SITE_NAME_RE = /^production [\u2013-] \S/i

/** The Ops thread a repo's failed deploy opens and the next good one closes. */
export function deployThreadKey(repo: string, environment: string): string {
  const site = SITE_NAME_RE.test(environment) ? environment.toLowerCase().slice(0, 80) : 'production'
  return `deploy:${repo}:${site}`
}

/** True for the thread of one site among several of a repo. Only that site's own deploy closes it. */
export function isOneSitesDeployThread(threadKey: string): boolean {
  return /^deploy:[^:]+:production [\u2013-] \S/.test(threadKey)
}
