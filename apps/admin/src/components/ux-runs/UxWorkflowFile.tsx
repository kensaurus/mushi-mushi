/**
 * FILE: apps/admin/src/components/ux-runs/UxWorkflowFile.tsx
 * PURPOSE: Whether the workflow file a cloud run needs is in the repo, before a run is started:
 *          found, missing (with the template to add) or not readable (with the reason and the way out).
 *          Read only while "In the cloud" is chosen. A server that cannot say leaves it "Not checked".
 */

import { Link } from 'react-router-dom'
import { usePageData } from '../../lib/usePageData'
import { StatusPill } from '../signal/StatusMark'

interface WorkflowAnswer {
  workflow: 'found' | 'missing' | 'unreadable'
  template_url?: string
  repo?: string
  branch?: string
  why?: 'no_repo' | 'no_token' | 'no_access' | 'github'
}

const LINK = 'text-accent-foreground hover:text-accent underline underline-offset-2'

function Why({ why, repo }: Pick<WorkflowAnswer, 'why' | 'repo'>) {
  // The same reason covers no answer, a refusal and the hour's calls being used up.
  if (why === 'github') return <>Mushi Mushi could not read the file on GitHub. Try again later, or check the GitHub connection.</>
  return (
    <>
      {why === 'no_repo' ? 'This app has no GitHub repo linked yet.' : why === 'no_access' ? `Mushi Mushi cannot see ${repo ?? 'the repo'} on GitHub.` : 'GitHub is not connected for this app.'}{' '}
      <Link to="/connect#connect-github" className={LINK}>Connect GitHub</Link>
    </>
  )
}

export function UxWorkflowFile({ projectId }: { projectId: string }) {
  const { data, loading } = usePageData<WorkflowAnswer>(`/v1/admin/projects/${projectId}/ux-runs/cloud`)
  if (data?.workflow === 'found') return <StatusPill status="passed" label="Found" title={data.repo ? `In ${data.repo}, on ${data.branch}` : undefined} className="align-middle" />
  if (data?.workflow === 'missing') {
    return (
      <>
        <StatusPill status="failed" label="Missing" className="align-middle" /> It is not in {data.repo} on {data.branch}.{' '}
        <a href={data.template_url} target="_blank" rel="noreferrer" className={LINK}>Add this file</a>
      </>
    )
  }
  if (data?.workflow === 'unreadable') {
    return (
      <>
        <StatusPill status="idle" label="Could not check" className="align-middle" /> <Why why={data.why} repo={data.repo} />
      </>
    )
  }
  return <StatusPill status={loading ? 'running' : 'idle'} label={loading ? 'Checking…' : 'Not checked'} className="align-middle" />
}
