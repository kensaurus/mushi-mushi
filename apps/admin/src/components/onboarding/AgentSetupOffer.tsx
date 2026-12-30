/**
 * FILE: apps/admin/src/components/onboarding/AgentSetupOffer.tsx
 * PURPOSE: One request for the coding agent a person already has open (ADR 0170). For an app that is not
 *          set up yet the agent installs the button, connects itself, and suggests the look and the alerts;
 *          for an app that has checked in (amended 2026-12-30) it finds what is broken and suggests settings. Either way it is
 *          one plan the person approves. The code, or the five questions, stay below for everybody else.
 */

import { Link } from 'react-router-dom'
import { LINK_ACCENT } from '../../lib/chipTone'
import { ONE_PROMPT_LABEL, firstSetupRequest, setupRequest } from '../../lib/setupPlan'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { BrandIcon } from '../ui/BrandIcon'

/** What no plan can do: the person signs in to these. `at` is the tool's place on Integrations (lib/integrationAnchors). */
const YOURS = [
  { brand: 'github', name: 'GitHub', at: 'platform-card-github' },
  { brand: 'linear', name: 'Linear', at: 'integrations-linear' },
  { brand: 'slack', name: 'Slack', at: 'integrations-slack' },
  { brand: 'discord', name: 'Discord', at: 'integrations-discord' },
  { brand: 'teams', name: 'Teams', at: 'integrations-teams' },
] as const

export function AgentSetupOffer({ projectId, connected, byHand, codeId, quiet = false }: {
  projectId: string
  /** The app has checked in: nothing to install, only settings to suggest. */
  connected: boolean
  /** What stands below, for somebody without a coding agent. */
  byHand: string
  /** The code's place on this page: the questions stand between. */
  codeId: string
  /** The page's one filled button is a plan to press (SetupQuestions). */
  quiet?: boolean
}) {
  return (
    <div className="space-y-2 border-b border-rule-subtle pb-4" data-testid="agent-setup-offer">
      <h4 className="flex items-center gap-2 text-sm font-semibold text-fg">
        <BrandIcon brand="claude" size={20} decorative />
        <BrandIcon brand="cursor" size={20} decorative />
        {connected ? ONE_PROMPT_LABEL : 'Let your coding agent do it'}
      </h4>
      <ol className="list-inside list-decimal space-y-0.5 text-sm text-fg-secondary marker:font-semibold marker:text-fg">
        <li>Paste the request into Claude Code or Cursor, in your app&apos;s folder.</li>
        {connected ? (
          <>
            <li>It checks your setup and tells you what is wrong.</li>
            <li>It asks what you want and suggests the settings. You approve them here.</li>
          </>
        ) : (
          <>
            <li>It adds the report button.</li>
            <li>It suggests colours and alerts. You approve them here.</li>
          </>
        )}
      </ol>
      <CopyPromptButton variant={quiet ? 'tonal' : 'primary'} text={connected ? setupRequest(projectId) : firstSetupRequest(projectId)} label="Copy the request" testId="agent-setup-copy" />
      {connected ? (
        <>
          <p className="text-sm text-fg-secondary">
            Agent not connected to Mushi Mushi yet? <Link to="/mcp?tab=setup" className={LINK_ACCENT}>Connect it once</Link>. No coding agent? Answer the five questions below.
          </p>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-secondary">
            You connect these yourself:
            {YOURS.map((t) => (
              <Link key={t.brand} to={`/integrations/config#${t.at}`} className={`inline-flex min-h-6 items-center gap-1.5 ${LINK_ACCENT}`}>
                <BrandIcon brand={t.brand} size={16} decorative />
                {t.name}
              </Link>
            ))}
          </p>
        </>
      ) : (
        <p className="text-sm text-fg-secondary">No coding agent? {byHand}{' '}
          <button
            type="button"
            className={LINK_ACCENT}
            onClick={() => {
              const code = document.getElementById(codeId)
              code?.scrollIntoView?.({ block: 'start' })
              code?.focus({ preventScroll: true })
            }}
          >
            Go to the code
          </button>
        </p>
      )}
    </div>
  )
}
