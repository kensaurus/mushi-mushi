/**
 * FILE: apps/admin/src/components/onboarding/AgentSetupOffer.tsx
 * PURPOSE: The first way to add the report button (ADR 0170, amended 2026-12-29): one request for
 *          the coding agent a new user already has open. The agent installs the button, connects
 *          itself, and suggests the look and the alerts as one plan the person approves.
 *          The script tag, the command and the code stay below for everybody else.
 */

import { firstSetupRequest } from '../../lib/setupPlan'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'

export function AgentSetupOffer({ projectId, byHand }: {
  projectId: string
  /** What stands below, for somebody without a coding agent. */
  byHand: string
}) {
  return (
    <div className="space-y-2 border-b border-rule-subtle pb-4" data-testid="agent-setup-offer">
      <h4 className="text-sm font-semibold text-fg">Let your coding agent do it</h4>
      <p className="max-w-prose text-sm text-fg-secondary">
        Paste this into Claude Code or Cursor, in your app&apos;s folder. It adds the button. Then it suggests your
        colours and which bugs to alert you about, and you approve that here in the console.
      </p>
      <CopyPromptButton variant="primary" text={firstSetupRequest(projectId)} label="Copy the request" testId="agent-setup-copy" />
      <p className="text-sm text-fg-secondary">No coding agent? {byHand}</p>
    </div>
  )
}
