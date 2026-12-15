/**
 * FILE: apps/admin/src/components/onboarding/SetupProgressRail.tsx
 * PURPOSE: The top of Set up (console journeys 2026-10-27): "Is my app wired
 *          up? What's the one thing left?"
 *
 *            1. A four-step rail with the same names as Home's checklist
 *               (lib/setupStepWords SETUP_STEP_NAMES), each step with its live
 *               state and when it happened. It counts the server's four
 *               required steps, so its number matches the sidebar and Home.
 *            2. The next step only, with its one button. Without a key in
 *               hand, one press makes the key and shows the filled code in
 *               place; no code with a YOUR_SDK_KEY placeholder leads (owner's
 *               walk, 2026-12-01). The flow ends on "Report something now
 *               from your app", never on "has not heard from your app yet".
 *            3. The last check-in: when, which key, from where.
 *            4. Once reports are wired up, what is left before a fix can be
 *               sent: the same preflight checks the report page's disabled
 *               "Start a fix" reads. Set up said "All 6 checks pass" while
 *               the report said "Set up first: Codebase indexed" (journey
 *               walk, 2026-11-28); now both read one list.
 *
 *          It replaces the status banner, four tiles and steps guide that sat
 *          above the tabs. The model is lib/setupRail. The time-to-first
 *          diagnosis read is shared with the Verify card, so a classified
 *          test report updates both (report 9b7624e6).
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CodePanel } from '../CodePanel'
import { Btn } from '../ui'
import { usePageData } from '../../lib/usePageData'
import { buildSetupRail, heartbeatSentence, type SetupRail, type SetupRailStep } from '../../lib/setupRail'
import { useTimeToFirstDiagnosis } from '../../lib/useTimeToFirstDiagnosis'
import { DEFAULT_SDK_CONFIG, installCommand, renderSnippet, snippetLanguage } from '../../lib/sdkSnippets'
import { detectWebBundler, resolveDefaultSdkFramework, snippetBundler } from '../../lib/sdkInstallDefaults'
import type { SetupProject } from '../../lib/useSetupStatus'
import type { OnboardingTabId } from './types'
import { useDispatchPreflight } from '../../lib/useDispatchPreflight'
import { dispatchSetupSteps } from '../../lib/dispatchSetupSteps'
import { DispatchSetupLine } from '../report-detail/DispatchSetupLine'
import { HelpNote } from '../ui/HelpNote'

interface SetupProgressRailProps {
  project: SetupProject | null
  /** A key minted on this page, so the snippet carries it. */
  apiKey: string | null
  onTab: (tab: OnboardingTabId) => void
  onMintKey: () => void
  minting: boolean
  onSendTest: () => void
  testing: boolean
  /** Rail only (other tabs); the next step and heartbeat show on Overview. */
  compact?: boolean
}

export function SetupProgressRail({ project, apiKey, onTab, onMintKey, minting, onSendTest, testing, compact = false }: SetupProgressRailProps) {
  const { data: ttfd } = useTimeToFirstDiagnosis(project != null, project?.project_id ?? null)
  const rail = buildSetupRail({ project, ttfd: ttfd ?? null })
  // Asked only once reports are wired up: before that the next step is the rail's.
  const preflight = useDispatchPreflight(rail.next ? null : project?.project_id ?? null)
  const fixSetup = rail.next || preflight.loading || preflight.error ? null : dispatchSetupSteps(preflight.checks)
  const fixReady = !rail.next && !preflight.loading && !preflight.error && preflight.checks.length > 0 && !fixSetup

  return (
    <section
      aria-label="Setup progress"
      data-testid="setup-progress-rail"
      // mushi-mushi-allowlist: a labelled <section> landmark; Card renders a plain div
      className="w-full min-w-0 rounded-md border border-edge-subtle bg-surface-raised p-3 sm:p-4"
    >
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold text-fg">
          {rail.next
            ? `${rail.doneCount} of ${rail.steps.length} done. Next: ${rail.next.action}`
            : fixReady
              ? 'Your app is wired up, and fixes are ready'
              : 'Your app is wired up'}
        </h2>
      </div>
      {fixSetup ? (
        <DispatchSetupLine
          setup={fixSetup}
          lead="Bug reports arrive. To get fixes too:"
          className="mt-1 text-xs"
          data-testid="setup-fix-steps"
        />
      ) : null}
      <ol className="mt-3 grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
        {rail.steps.map((step, i) => (
          <RailStep key={step.id} step={step} index={i} onTab={onTab} />
        ))}
      </ol>
      {compact ? null : (
        <>
          <NextStepPanel
            rail={rail}
            project={project}
            apiKey={apiKey}
            onMintKey={onMintKey}
            minting={minting}
            onSendTest={onSendTest}
            testing={testing}
            onTab={onTab}
          />
          {/* Once the app has checked in: which key, from where. Before that, the snippet's own
              ending says what happens next (R17: the "load any page" sentence showed twice). */}
          {rail.heartbeat && heartbeatSentence(rail.heartbeat) ? (
            <p className="mt-3 flex min-w-0 items-start gap-2 text-2xs text-fg-muted" data-testid="setup-heartbeat">
              <span
                aria-hidden="true"
                className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${rail.heartbeat ? 'bg-ok' : 'bg-fg-faint'}`}
              />
              <span className="min-w-0 wrap-anywhere">{heartbeatSentence(rail.heartbeat)}</span>
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}

const STATE_RING: Record<SetupRailStep['state'], string> = {
  done: 'border-ok/40 bg-ok/5',
  current: 'border-brand/50 bg-brand/5 ring-1 ring-inset ring-brand/20',
  todo: 'border-edge-subtle bg-surface',
}

function RailStep({ step, index, onTab }: { step: SetupRailStep; index: number; onTab: (tab: OnboardingTabId) => void }) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={() => onTab(step.tab)}
        aria-current={step.state === 'current' ? 'step' : undefined}
        className={`flex h-full w-full min-w-0 items-start gap-2 rounded-sm border px-2.5 py-2 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${STATE_RING[step.state]}`}
      >
        <span
          aria-hidden="true"
          className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-3xs font-semibold ${
            step.state === 'done' ? 'border-ok bg-ok text-ok-fg' : step.state === 'current' ? 'border-brand text-brand' : 'border-fg-faint text-fg-faint'
          }`}
        >
          {step.state === 'done' ? '✓' : index + 1}
        </span>
        <span className="min-w-0">
          <span className="block text-xs font-medium leading-snug text-fg">{step.label}</span>
          <span className={`block text-2xs leading-snug ${step.state === 'done' ? 'text-fg-muted' : step.state === 'current' ? 'text-brand' : 'text-fg-faint'}`}>
            {step.state === 'done' ? '' : <span className="sr-only">Not done: </span>}
            {step.detail}
          </span>
        </span>
      </button>
    </li>
  )
}

function NextStepPanel({
  rail,
  project,
  apiKey,
  onMintKey,
  minting,
  onSendTest,
  testing,
  onTab,
}: {
  rail: SetupRail
  project: SetupProject | null
  apiKey: string | null
  onMintKey: () => void
  minting: boolean
  onSendTest: () => void
  testing: boolean
  onTab: (tab: OnboardingTabId) => void
}) {
  const next = rail.next
  const panel = 'mt-3 min-w-0 border-t border-edge-subtle pt-3'

  if (!next) {
    // Only a test report so far: the last thing to do is one from the app itself.
    if (rail.testDiagnosedAt) return <ReportFromAppStep onSendTest={onSendTest} testing={testing} sawTest />
    return (
      <div className={panel} data-testid="setup-next-step">
        <p className="text-xs text-fg-secondary">Reports from your app reach Mushi Mushi and get a plain-English diagnosis.</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {rail.firstReportId ? (
            <Btn kind="open" size="sm" variant="primary" to={`/reports/${rail.firstReportId}`}>
              Open first report
            </Btn>
          ) : (
            <Btn kind="open" size="sm" variant="primary" to="/reports">
              Open your bugs
            </Btn>
          )}
        </div>
      </div>
    )
  }

  if (next.id === 'project') {
    return (
      <div className={panel} data-testid="setup-next-step">
        <p className="text-xs text-fg-secondary">Name your app. Mushi Mushi makes its key for you.</p>
        <Btn kind="open" size="sm" variant="primary" className="mt-2" onClick={() => onTab('steps')}>
          Create your app
        </Btn>
      </div>
    )
  }

  // The key was just made here: show the filled code in place at once, before
  // the setup status catches up (one press, B8 2026-12-01).
  if (next.id === 'key' && apiKey && project) {
    return <SnippetStep project={project} apiKey={apiKey} onTab={onTab} onMintKey={onMintKey} minting={minting} />
  }

  if (next.id === 'key') {
    return (
      <div className={panel} data-testid="setup-next-step">
        <HelpNote>
          Your app sends reports with a key. One press makes it and fills it into the code for your app. It is shown once.
        </HelpNote>
        <Btn kind="save" glyph="key" size="sm" variant="primary" className="mt-2" onClick={onMintKey} loading={minting} disabled={minting}>
          Make the key and show the code
        </Btn>
      </div>
    )
  }

  if (next.id === 'sdk' && project) {
    return <SnippetStep project={project} apiKey={apiKey} onTab={onTab} onMintKey={onMintKey} minting={minting} />
  }

  return <ReportFromAppStep onSendTest={onSendTest} testing={testing} sawTest={false} />
}

/**
 * The last step: a report from the app itself, which proves the whole path.
 * A test report from here stays on offer, second (owner's walk, 2026-12-01:
 * the flow ended on "Mushi Mushi has not heard from your app yet").
 */
function ReportFromAppStep({ onSendTest, testing, sawTest }: { onSendTest: () => void; testing: boolean; sawTest: boolean }) {
  return (
    <div className="mt-3 min-w-0 border-t border-edge-subtle pt-3" data-testid="setup-next-step">
      <h3 className="text-sm font-semibold text-fg">Report something now from your app</h3>
      <HelpNote className="mt-1">
        {sawTest ? 'Your test report arrived. ' : ''}
        Open your app, press the report button, write one line and send it. It shows here within a minute, with a plain-English diagnosis.
      </HelpNote>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Btn kind="run" glyph="plane" size="sm" variant={sawTest ? 'ghost' : 'primary'} onClick={onSendTest} loading={testing} disabled={testing}>
          {sawTest ? 'Send another test report' : 'Send a test report from here'}
        </Btn>
      </div>
    </div>
  )
}

function SnippetStep({
  project,
  apiKey,
  onTab,
  onMintKey,
  minting,
}: {
  project: SetupProject
  apiKey: string | null
  onTab: (tab: OnboardingTabId) => void
  onMintKey: () => void
  minting: boolean
}) {
  const [copied, setCopied] = useState(false)
  // A key made before this visit is not in hand (keys show once). The code
  // waits for the one press that makes a key and fills it in; someone who
  // already has their key can still open it with a placeholder.
  const [showWithoutKey, setShowWithoutKey] = useState(false)
  const showCode = Boolean(apiKey) || showWithoutKey
  // Same read as SdkInstallCard: the connected repo's package.json picks the
  // framework and, for Vite or Next, the env-var snippet, so this step and
  // Connect never show two different snippets for one app (live pass 2026-10-30).
  const stack = usePageData<{ repo: string | null; packageJson: string | null }>(`/v1/admin/projects/${project.project_id}/github/stack`)
  const packageJson = stack.data?.packageJson ?? null
  const framework = resolveDefaultSdkFramework(project.project_slug, packageJson)
  // Only what the repo says: an unknown React setup keeps the inline snippet.
  const bundler = snippetBundler(framework, detectWebBundler(packageJson))
  // The Script tag installs nothing: no "# No install needed" line inside the HTML (R17).
  const install = framework === 'loader' ? null : installCommand(framework)
  const snippet = renderSnippet(framework, project.project_id, apiKey, DEFAULT_SDK_CONFIG, project.project_slug, bundler)
  const code = install ? `${install}\n\n${snippet}` : snippet
  const copy = () => {
    void navigator.clipboard.writeText(code).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      },
      () => setCopied(false),
    )
  }
  return (
    <div className="mt-3 min-w-0 space-y-2 border-t border-edge-subtle pt-3" data-testid="setup-next-step">
      {/* A snippet with a placeholder key cannot work, and keys are shown only
          once, so a key made earlier is not here to fill in (2026-10-28). */}
      <p className="text-xs text-fg-secondary">
        {apiKey
          ? 'Paste this into your app, in every page or in its layout.'
          : 'The code for your app needs a key, and a key is shown only once. One press makes a new one and shows the code with it filled in. Your other keys keep working.'}
      </p>
      {apiKey ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <Btn kind="save" glyph="key" size="sm" variant="primary" onClick={onMintKey} loading={minting} disabled={minting} data-testid="setup-snippet-make-key">
            Make a key and show the code
          </Btn>
          {showWithoutKey ? null : (
            <button
              type="button"
              onClick={() => setShowWithoutKey(true)}
              className="text-2xs font-medium text-accent-foreground underline underline-offset-2 hover:text-accent"
            >
              I have my key: show the code
            </button>
          )}
        </div>
      )}
      {showCode && packageJson && stack.data?.repo && (
        <p className="text-2xs text-fg-muted" data-testid="setup-snippet-stack">
          Matched to <span className="font-mono text-fg-secondary">{stack.data.repo}</span>
          {bundler ? ': the key is read from .env.local.' : '.'}
        </p>
      )}
      {showCode ? (
        <CodePanel label={install ? 'Install and start the SDK' : 'Add the report button'} language={snippetLanguage(framework)} code={code} onCopy={copy} copied={copied} maxHeight="max-h-56" />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {showCode ? (
          <Btn kind="bring" glyph="copy" size="sm" variant={apiKey ? 'primary' : 'ghost'} onClick={copy}>
            {copied ? 'Copied' : apiKey ? 'Copy snippet' : 'Copy without a key'}
          </Btn>
        ) : null}
        <Link
          to="/onboarding?tab=sdk"
          onClick={(e) => {
            e.preventDefault()
            onTab('sdk')
          }}
          className="text-2xs font-medium text-accent-foreground underline underline-offset-2 hover:text-accent"
        >
          Other frameworks and widget options →
        </Link>
      </div>
      {/* B8: the section ends with what happens next and how to check it, said once. */}
      <div className="space-y-1 text-xs text-fg-secondary" data-testid="setup-snippet-next">
        <p>
          <span className="font-medium text-fg">Next: </span>
          {heartbeatSentence(null)} Step 3 above then ticks and says when it last heard from your app.
        </p>
        <p>
          To check it yourself, open your app and look for the report button in a corner. Nothing after a few minutes?{' '}
          <Link
            to="/onboarding?tab=diagnose"
            onClick={(e) => {
              e.preventDefault()
              onTab('diagnose')
            }}
            className="font-medium text-accent-foreground underline underline-offset-2 hover:text-accent"
          >
            Open Fix a problem
          </Link>
          .
        </p>
      </div>
    </div>
  )
}
