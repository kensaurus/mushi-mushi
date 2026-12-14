/**
 * FILE: apps/admin/src/components/onboarding/GoalFirstStep.tsx
 * PURPOSE: Step 2 of the first run for the starting points that do not begin with the report
 *          button (ADR 0128 decision 3): checking pull requests starts with GitHub, running Mushi
 *          yourself starts with the self-hosting guide and the console's backend setting. Every
 *          other goal keeps the first diagnosis.
 */

import { Btn, Card } from '../ui'
import { docsUrl } from '../../lib/docsUrl'
import type { GoalId } from '../../lib/startingPoint'

interface Props {
  goal: Extract<GoalId, 'pr_check' | 'self_host'>
  projectName: string
  setupProgress: { done: number; total: number }
}

export function GoalFirstStep({ goal, projectName, setupProgress }: Props) {
  return (
    <Card className="space-y-3 p-4" data-testid={`onboarding-goal-step-${goal}`}>
      <p className="text-3xs font-semibold text-fg-secondary">
        Step {Math.min(setupProgress.done + 1, setupProgress.total)} of {setupProgress.total}
      </p>
      {goal === 'pr_check' ? (
        <>
          <h2 className="text-base font-semibold text-fg">Connect GitHub with the Mushi Mushi app</h2>
          <p className="text-sm text-fg-secondary">
            Mushi checks each pull request on {projectName}&apos;s repo before it merges. It needs the Mushi GitHub app on
            that repo; then turn on Mushi check (Report only) and open a pull request.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Btn kind="open" size="sm" to="/connect#connect-github" data-testid="onboarding-goal-next">
              Connect GitHub
            </Btn>
            <a className="text-2xs text-fg-secondary underline" href={docsUrl('/admin/fixes#mushi-check-on-every-pull-request')} target="_blank" rel="noreferrer">
              Mushi check guide
            </a>
          </div>
        </>
      ) : (
        <>
          <h2 className="text-base font-semibold text-fg">Run Mushi Mushi on your own server</h2>
          <p className="text-sm text-fg-secondary">
            Start your own server from the guide, then point this console at it in Settings. To keep using hosted Mushi Mushi
            with your own models, add your model key or a local model URL.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Btn kind="open" size="sm" href={docsUrl('/self-hosting/docker-compose')} data-testid="onboarding-goal-next">
              Open the self-hosting guide
            </Btn>
            <Btn kind="open" size="sm" variant="ghost" to="/settings?tab=byok">
              Add a model
            </Btn>
            <Btn kind="open" size="sm" variant="ghost" to="/settings">
              Console backend
            </Btn>
          </div>
        </>
      )}
    </Card>
  )
}
