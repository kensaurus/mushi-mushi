/**
 * FILE: apps/admin/src/components/onboarding/SetupProgressRail.tsx
 * PURPOSE: The top of Set up (console journeys 2026-10-27): "Is my app wired
 *          up? What's the one thing left?"
 *
 *            1. One line: how many of the four steps are done and which is next. It counts the
 *               server's four required steps, so its number matches the sidebar and Home. Once
 *               reports are wired up it says what is left before a fix can be sent: the same
 *               preflight checks the report page's disabled "Start a fix" reads (journey walk,
 *               2026-11-28).
 *            2. The four steps as stations on a line, one open at a time (2026-12-24): the next one, so a person
 *               who comes back lands on it. A finished step opens again. The five tabs that sat
 *               under this (Overview, More to connect, Test it, Install, Fix a problem) held the
 *               same four steps a second time.
 *
 *          The open step is held once the person has used it: a reload that ticks it must not
 *          close it over a key that is shown only once, or a snippet being read.
 *
 *          The model is lib/setupRail; the bodies are SetupStepBodies.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Stations } from '../signal/Stations'
import { Btn, PageStatus } from '../ui'
import { buildSetupRail, type SetupRailStepId } from '../../lib/setupRail'
import { LINK_ACCENT } from '../../lib/chipTone'
import { ONE_PROMPT_LABEL, ONE_PROMPT_PATH } from '../../lib/setupPlan'
import { useWaitingSetupPlan } from '../../lib/useWaitingSetupPlan'
import { useTimeToFirstDiagnosis } from '../../lib/useTimeToFirstDiagnosis'
import type { SetupProject } from '../../lib/useSetupStatus'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useDispatchPreflight } from '../../lib/useDispatchPreflight'
import { dispatchSetupSteps } from '../../lib/dispatchSetupSteps'
import { DispatchSetupLine } from '../report-detail/DispatchSetupLine'
import { AppNamed, KeyStep, ReportButtonStep, TestReportStep, type TestReportResult } from './SetupStepBodies'

/** A step a link asked for (`?tab=sdk`). `nonce` changes with each visit, so the same link asks again.
 *  @internal Exported for tests. */
export interface AskedStep {
  step: SetupRailStepId | null
  /** The full install guide, not the one snippet. */
  full: boolean
  nonce: string
}

interface SetupProgressRailProps {
  project: SetupProject | null
  /** A key made on this page, so the snippet carries it. */
  apiKey: string | null
  asked: AskedStep
  /** Step 1's own content while an app is being named or was just added; null once there is nothing to do. */
  nameApp: ReactNode
  onMintKey: () => void
  minting: boolean
  keyError: string | null
  onKeyMade: () => void
  onSendTest: () => void
  test: TestReportResult
  operator: boolean
  /** Opens "Fix a problem" further down the page. */
  onProblem: () => void
}

export function SetupProgressRail({ project, apiKey, asked, nameApp, onMintKey, minting, keyError, onKeyMade, onSendTest, test, operator, onProblem }: SetupProgressRailProps) {
  // Keys and connections are the app's owners' and admins'; a test report is for members and up.
  const { projectRole, canEditProject } = useEntitlements()
  const mayManage = mayManageActiveOrg(projectRole)
  const { data: ttfd, loading: ttfdLoading } = useTimeToFirstDiagnosis(project != null, project?.project_id ?? null)
  const rail = buildSetupRail({ project, ttfd: ttfd ?? null })
  const waiting = useWaitingSetupPlan(project?.project_id ?? null)
  // Asked only once reports are wired up: before that the next step is the rail's.
  const preflight = useDispatchPreflight(rail.next ? null : project?.project_id ?? null)
  const fixSetup = rail.next || preflight.loading || preflight.error ? null : dispatchSetupSteps(preflight.checks)
  const fixReady = !rail.next && !preflight.loading && !preflight.error && preflight.checks.length > 0 && !fixSetup

  // null: the person has not chosen, so the page opens the next step. { step: null }: they closed them all.
  const [chosen, setChosen] = useState<{ step: SetupRailStepId | null } | null>(asked.step ? { step: asked.step } : null)
  const [full, setFull] = useState(asked.full)
  const seen = useRef(asked.nonce)
  useEffect(() => {
    if (seen.current === asked.nonce) return
    seen.current = asked.nonce
    if (!asked.step) return
    setChosen({ step: asked.step })
    if (asked.full) setFull(true)
  }, [asked.nonce, asked.step, asked.full])

  // One press makes the key and shows the code with it filled in (owner's walk, 2026-12-01). Not while
  // step 1 is open: an app added from the terminal shows its key there, with the commands to paste.
  const hadKey = useRef(apiKey != null)
  useEffect(() => {
    if (apiKey && !hadKey.current) setChosen((c) => (c?.step === 'project' ? c : { step: 'sdk' }))
    hadKey.current = apiKey != null
  }, [apiKey])

  // A test report is not the end: the last thing to do is a report from the app itself. Nothing opens
  // until the diagnosis times are in, so the page does not open one step and jump to another.
  const next = rail.next?.id ?? (rail.testDiagnosedAt ? 'report' : null)
  const openStep = chosen ? chosen.step : ttfdLoading && project ? null : next
  const open = (step: SetupRailStepId) => setChosen({ step })
  const hasKey = rail.steps.some((s) => s.id === 'key' && s.state === 'done') || apiKey != null

  const body = (id: SetupRailStepId): ReactNode => {
    if (id === 'project') return nameApp ?? (project ? <AppNamed project={project} mayManage={mayManage} /> : null)
    if (!project) {
      return (
        <p className="text-sm text-fg-secondary">
          Name your app first: this step needs one.
        </p>
      )
    }
    if (id === 'key') return <KeyStep project={project} apiKey={apiKey} hasKey={hasKey} mayManage={mayManage} onMintKey={onMintKey} minting={minting} error={keyError} />
    if (id === 'sdk') {
      return (
        <ReportButtonStep
          project={project}
          rail={rail}
          waiting={waiting}
          apiKey={apiKey}
          mayManage={mayManage}
          onMintKey={onMintKey}
          minting={minting}
          error={keyError}
          // Once the app has checked in, this step is the page people come back to for the install guide.
          full={full || rail.heartbeat != null}
          onFull={() => setFull(true)}
          onKeyMade={onKeyMade}
          onProblem={onProblem}
        />
      )
    }
    return <TestReportStep project={project} rail={rail} hasKey={hasKey} mayManage={mayManage} mayTest={canEditProject} onSendTest={onSendTest} test={test} operator={operator} onOpenKey={() => open('key')} onOpenButton={() => open('sdk')} />
  }

  return (
    // No wrapper: the page panel drops the hairline over a status line that comes first in it.
    <>
      <PageStatus
        ariaLabel="Set up status"
        tone={rail.next ? 'info' : 'ok'}
        sentence={
          rail.next
            ? `${rail.doneCount} of ${rail.steps.length} done. Next: ${rail.next.action}`
            : fixReady
              ? 'Your app is wired up, and fixes are ready'
              : 'Your app is wired up'
        }
      />
      {fixSetup && canEditProject ? (
        <DispatchSetupLine
          setup={fixSetup}
          lead="Bug reports arrive. To get fixes too:"
          className="mt-1 text-xs"
          data-testid="setup-fix-steps"
        />
      ) : null}
      {waiting.plan && mayManage && openStep !== 'sdk' ? (
        <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-sm text-fg" data-testid="setup-plan-line">
          New settings wait for your press.
          <button type="button" className={LINK_ACCENT} onClick={() => open('sdk')}>Look at them</button>
        </p>
      ) : rail.heartbeat && mayManage && openStep !== 'sdk' ? (
        // Its step is done and closed by now, and nobody looks for settings in there.
        <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-sm text-fg" data-testid="setup-one-prompt-line">
          Change the button, the alerts or the branch names:
          <Link to={ONE_PROMPT_PATH} className={LINK_ACCENT}>{ONE_PROMPT_LABEL}</Link>
        </p>
      ) : null}
      <div className="mt-3">
        <Stations
          label="Wire up your app"
          data-testid="setup-steps"
          stations={rail.steps.map((step) => {
            const isOpen = openStep === step.id
            return {
              id: `setup-step-${step.id}`,
              step: step.id,
              label: step.label,
              summary: step.detail,
              status: step.state === 'done' ? 'passed' : step.state === 'current' ? 'waiting' : 'idle',
              verb: isOpen ? 'Hide' : step.state === 'current' ? 'Start' : 'Open',
              open: isOpen,
              done: step.state === 'done',
              current: step.state === 'current',
              onToggle: () => setChosen({ step: isOpen ? null : step.id }),
              onUse: () => setChosen((c) => c ?? { step: step.id }),
              body: () => (
                <>
                  {body(step.id)}
                  {/* A finished step stays open while it is being read; this is the way on. */}
                  {isOpen && step.state === 'done' && rail.next && !(step.id === 'project' && nameApp) ? (
                    <Btn kind="open" size="sm" variant="ghost" className="mt-3" onClick={() => open(rail.next!.id)} data-testid="setup-next-step">
                      Next: {rail.next.action}
                    </Btn>
                  ) : null}
                </>
              ),
            }
          })}
        />
      </div>
    </>
  )
}
