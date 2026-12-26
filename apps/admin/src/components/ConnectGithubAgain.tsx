/**
 * FILE: apps/admin/src/components/ConnectGithubAgain.tsx
 * PURPOSE: The link next to "GitHub no longer accepts the token": to the GitHub
 *          connection, where a new one is saved. Nothing for any other error.
 *          It brings the space before it, so a sentence without it stays as it was.
 */

import { Link } from 'react-router-dom'
import { LINK_ACCENT } from '../lib/chipTone'

export const GITHUB_ACCESS_ENDED = 'GITHUB_ACCESS_ENDED'

/** `projectId` when the page shows an app other than the chosen one. */
export function ConnectGithubAgain({ code, projectId }: { code: string | null | undefined; projectId?: string | null }) {
  if (code !== GITHUB_ACCESS_ENDED) return null
  const app = projectId ? `?project=${encodeURIComponent(projectId)}` : ''
  return (
    <>
      {' '}
      <Link to={`/integrations/config${app}#platform-card-github`} className={`text-xs font-medium ${LINK_ACCENT}`}>
        Connect GitHub again
      </Link>
    </>
  )
}
