/**
 * FILE: apps/admin/src/components/onboarding/SetupStepBodies.tsx
 * PURPOSE: What each step of Set up holds once it is open (SetupProgressRail draws the rows).
 *          Name your app and Send a test report are short; Add the report button starts with a
 *          request for the person's coding agent (AgentSetupOffer), then the code for this app. It
 *          opens the full install guide (every framework, the widget's settings) on request, or at
 *          once from a link that asks for it.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { BackendDiagnostics } from '../BackendDiagnostics'
import { CodePanel } from '../CodePanel'
import { SdkInstallCard } from '../SdkInstallCard'
import { Btn, CopyButton, ResultChip } from '../ui'
import { HelpNote } from '../ui/HelpNote'
import { LINK_ACCENT } from '../../lib/chipTone'
import { appKeysHref } from '../../lib/projectKeys'
import { DEFAULT_SDK_CONFIG, installCommand, renderSnippet, snippetLanguage } from '../../lib/sdkSnippets'
import { detectWebBundler, resolveDefaultSdkFramework, snippetBundler } from '../../lib/sdkInstallDefaults'
import { heartbeatSentence, type SetupRail } from '../../lib/setupRail'
import { usePageData } from '../../lib/usePageData'
import type { WaitingSetupPlan } from '../../lib/useWaitingSetupPlan'
import { testReportHref } from '../../lib/useSendTestReport'
import type { SetupProject } from '../../lib/useSetupStatus'
import { AgentSetupOffer } from './AgentSetupOffer'
import { SetupQuestions, type SetupQuestionsView } from './SetupQuestions'
import { IsItLiveCard } from './IsItLiveCard'
import { TimeToFirstDiagnosisCard } from './TimeToFirstDiagnosisCard'

/** The request and the questions: where `?tab=prompt` scrolls to. */
export const ONE_PROMPT_ID = 'one-prompt'

function KeyError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-xs text-danger-foreground">{message}</p> : null
}

/** Step 1 once the app is named: which app this is, and the way to another one. */
export function AppNamed({ project, mayManage }: { project: SetupProject; mayManage: boolean }) {
  return (
    <p className="text-sm text-fg-secondary">
      These steps are for <span className="font-medium text-fg">{project.project_name}</span>.{' '}
      {mayManage ? <><Link to="/projects?tab=list" className={LINK_ACCENT}>Rename it</Link> or{' '}</> : 'You can '}
      <Link to="/projects?tab=create" className={LINK_ACCENT}>add another app</Link>.
    </p>
  )
}

/** Step 2: make the key; the key just made; or, for a key made earlier, why it is not shown. */
export function KeyStep({ project, apiKey, hasKey, mayManage, onMintKey, minting, error }: {
  project: SetupProject
  /** A key made on this visit, in full. */
  apiKey: string | null
  hasKey: boolean
  /** An app's keys are made by its owners and admins. */
  mayManage: boolean
  onMintKey: () => void
  minting: boolean
  error: string | null
}) {
  const [copied, setCopied] = useState(false)
  const [blocked, setBlocked] = useState(false)
  if (apiKey) {
    const copy = () => {
      navigator.clipboard.writeText(apiKey).then(
        () => {
          setBlocked(false)
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        },
        // A blocked clipboard used to fail silently (QA bug 260).
        () => setBlocked(true),
      )
    }
    return (
      <div className="space-y-1.5" data-testid="setup-key-reveal">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <code className="min-w-0 select-all text-sm text-fg wrap-anywhere">{apiKey}</code>
          <CopyButton onCopy={copy} copied={copied} label="Copy the app key" copiedLabel="App key copied" />
        </div>
        <p className="text-xs text-warn-foreground">
          {blocked ? 'The browser blocked the copy: select the key and copy it by hand.' : 'Copy it now: it is not shown again after you leave this page.'}
        </p>
      </div>
    )
  }
  if (!mayManage) {
    return <p className="text-sm text-fg-secondary">{hasKey ? 'Your app has a key.' : 'Your app has no key yet.'} An owner or admin of this app makes its keys.</p>
  }
  if (!hasKey) {
    return (
      <div className="space-y-2">
        <HelpNote lead="Your app sends reports with a key. It is shown once.">
          One press makes it and fills it into the code for your app. It can only send reports.
        </HelpNote>
        <Btn kind="save" glyph="key" size="sm" variant="primary" onClick={onMintKey} loading={minting} disabled={minting}>
          Make the key and show the code
        </Btn>
        <KeyError message={error} />
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-fg-secondary">Your app has a key. A key is shown in full only when it is made.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Btn kind="save" glyph="key" size="sm" variant="ghost" onClick={onMintKey} loading={minting} disabled={minting}>
          Make another key
        </Btn>
        <Link to={appKeysHref(project.project_id)} className={`text-xs ${LINK_ACCENT}`}>See all keys</Link>
      </div>
      <KeyError message={error} />
    </div>
  )
}

/** Step 3: is the button live, then the code that puts it there. */
export function ReportButtonStep({ project, rail, waiting, apiKey, mayManage, onMintKey, minting, error, full, onFull, onKeyMade, onProblem }: {
  project: SetupProject
  rail: SetupRail
  /** A plan for this app's settings that waits for a press. */
  waiting: WaitingSetupPlan
  apiKey: string | null
  mayManage: boolean
  onMintKey: () => void
  minting: boolean
  error: string | null
  /** The full install guide instead of the one snippet. */
  full: boolean
  onFull: () => void
  onKeyMade: () => void
  onProblem: () => void
}) {
  const checksIn = rail.heartbeat ? heartbeatSentence(rail.heartbeat) : null
  // Before the check-in the install guide replaces it; after that both stand here (ADR 0170, 2026-12-30).
  const connected = rail.heartbeat != null
  const offerAgent = mayManage && (connected || !full)
  const [view, setView] = useState<SetupQuestionsView>({ main: false, agentPlan: false })
  // An agent that sent a plan has the request already.
  const offerShown = offerAgent && !view.agentPlan
  return (
    <div className="space-y-3">
      <IsItLiveCard projectId={project.project_id} quietUntilSeen />
      {checksIn ? (
        <p className="min-w-0 text-xs text-fg-secondary wrap-anywhere" data-testid="setup-heartbeat">{checksIn}</p>
      ) : null}
      <div id={ONE_PROMPT_ID} className="scroll-mt-16 space-y-3 empty:hidden">
        {offerShown ? <AgentSetupOffer projectId={project.project_id} connected={connected} byHand="Add the code yourself." codeId="setup-code" quiet={view.main} /> : null}
        <SetupQuestions key={`questions-${project.project_id}`} projectId={project.project_id} appName={project.project_name} mayManage={mayManage} offer={connected ? mayManage : !full} waiting={waiting} onView={setView} />
      </div>
      <div id="setup-code" tabIndex={-1} className="scroll-mt-16 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">
      {full ? (
        <SdkInstallCard
          key={project.project_id}
          projectId={project.project_id}
          projectSlug={project.project_slug}
          apiKey={apiKey ?? undefined}
          // The backend check only helps before the app has checked in (round-3 review, 2026-11-19).
          showConnectionStatus={!rail.heartbeat}
          codeAfterKey
          embedded
          agentOfferAbove={offerShown || view.main}
          onKeyMade={onKeyMade}
        />
      ) : (
        <SnippetStep project={project} apiKey={apiKey} mayManage={mayManage} onMore={onFull} onProblem={onProblem} onMintKey={onMintKey} minting={minting} quiet={offerShown || view.main} />
      )}
      </div>
      <KeyError message={error} />
    </div>
  )
}

export interface TestReportResult {
  status: 'idle' | 'running' | 'pass' | 'fail'
  at: string | null
  reportId: string | null
  error: string | null
}

/**
 * Step 4: a report from the app itself, which proves the whole path. A test report from here stays
 * on offer, second once one has arrived (owner's walk, 2026-12-01: the flow ended on "Mushi Mushi
 * has not heard from your app yet").
 */
export function TestReportStep({ project, rail, hasKey, mayManage, mayTest, onSendTest, test, operator, onOpenKey, onOpenButton }: {
  project: SetupProject
  rail: SetupRail
  hasKey: boolean
  mayManage: boolean
  /** A test report is for members and up. */
  mayTest: boolean
  onSendTest: () => void
  test: TestReportResult
  operator: boolean
  onOpenKey: () => void
  onOpenButton: () => void
}) {
  if (!hasKey) {
    return (
      <p className="text-sm text-fg-secondary">
        Your app needs a key first.{' '}
        {mayManage ? <button type="button" onClick={onOpenKey} className={LINK_ACCENT}>Make an app key</button> : 'An owner or admin of this app makes it.'}
      </p>
    )
  }
  const sawTest = rail.testDiagnosedAt != null
  const fromApp = !rail.next && !sawTest
  const testing = test.status === 'running'
  return (
    <div className="space-y-3" data-testid="setup-test-step">
      {fromApp ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-sm text-fg-secondary">Reports from your app reach Mushi Mushi and get a plain-English diagnosis.</p>
          <Btn kind="open" size="sm" variant="primary" to={rail.firstReportId ? `/reports/${rail.firstReportId}` : '/reports'}>
            {rail.firstReportId ? 'Open first report' : 'Open your bugs'}
          </Btn>
        </div>
      ) : (
        <HelpNote lead={<h3 className="text-sm font-semibold text-fg">Report something now from your app</h3>}>
          {sawTest ? 'Your test report arrived. ' : ''}
          Open your app, press the report button, write one line and send it. It shows here within a minute, with a plain-English diagnosis.
        </HelpNote>
      )}
      {mayTest && <div className="flex flex-wrap items-center gap-3">
        <Btn kind="run" glyph="plane" size="sm" variant={sawTest || fromApp || test.status === 'pass' ? 'ghost' : 'primary'} onClick={onSendTest} loading={testing} disabled={testing}>
          {sawTest || fromApp || test.status === 'pass' ? 'Send another test report' : 'Send a test report from here'}
        </Btn>
        {test.status === 'idle' ? null : (
          <ResultChip tone={testing ? 'running' : test.status === 'pass' ? 'success' : 'error'} at={testing ? null : test.at}>
            {testing ? 'Sending the test report…' : test.status === 'pass' ? 'Mushi Mushi got it. It is on the Bugs page.' : test.error || 'It was not sent. Try again.'}
          </ResultChip>
        )}
      </div>}
      {test.status === 'pass' ? (
        <div className="flex flex-wrap items-center gap-3" data-testid="setup-follow-test">
          {/* /reports reads no `filter` param, so ?filter=test showed every report (QA bug 263): open the report itself. */}
          <Btn kind="open" size="sm" variant="primary" to={test.reportId ? testReportHref(test.reportId, project.project_id) : `/reports?project=${project.project_id}`}>
            Follow the test bug
          </Btn>
          {/* /judge is staff only (OperatorRoute). */}
          {operator ? <Link to="/judge" className={`text-xs ${LINK_ACCENT}`}>See judge scores</Link> : null}
          <Link to="/lessons" className={`text-xs ${LINK_ACCENT}`}>See the lesson library</Link>
        </div>
      ) : null}
      <TimeToFirstDiagnosisCard hasApiKey={hasKey} onOpenSdk={rail.heartbeat ? undefined : onOpenButton} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-secondary">
        Mushi Mushi itself:
        <BackendDiagnostics compact />
      </div>
    </div>
  )
}

/** The code for this app, with the key just made already in it. */
function SnippetStep({
  project,
  apiKey,
  mayManage,
  onMore,
  onProblem,
  onMintKey,
  minting,
  quiet = false,
}: {
  project: SetupProject
  apiKey: string | null
  mayManage: boolean
  onMore: () => void
  onProblem: () => void
  onMintKey: () => void
  minting: boolean
  /** The agent request above is the main button. */
  quiet?: boolean
}) {
  const [copied, setCopied] = useState(false)
  // A key made before this visit is not in hand (keys show once). The code
  // waits for the one press that makes a key and fills it in; someone who
  // already has their key can still open it with a placeholder.
  const [showWithoutKey, setShowWithoutKey] = useState(false)
  const showCode = Boolean(apiKey) || showWithoutKey || !mayManage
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
    <div className="min-w-0 space-y-3" data-testid="setup-snippet">
      {/* A snippet with a placeholder key cannot work, and keys are shown only
          once, so a key made earlier is not here to fill in (2026-10-28). */}
      <p className="text-xs text-fg-secondary">
        {apiKey
          ? 'Paste this into your app, in every page or in its layout.'
          : !mayManage
            ? 'Put your app\u2019s key where the code says so. An owner or admin of this app makes its keys.'
            : 'The code for your app needs a key, and a key is shown only once. One press makes a new one and shows the code with it filled in. Your other keys keep working.'}
      </p>
      {apiKey || !mayManage ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <Btn kind="save" glyph="key" size="sm" variant={quiet ? 'tonal' : 'primary'} onClick={onMintKey} loading={minting} disabled={minting} data-testid="setup-snippet-make-key">
            Make a key and show the code
          </Btn>
          {showWithoutKey ? null : (
            <button
              type="button"
              onClick={() => setShowWithoutKey(true)}
              className={`text-xs ${LINK_ACCENT}`}
            >
              I have my key: show the code
            </button>
          )}
        </div>
      )}
      {showCode && packageJson && stack.data?.repo && (
        <p className="text-xs text-fg-secondary" data-testid="setup-snippet-stack">
          Matched to {stack.data.repo}
          {bundler ? ': the key is read from .env.local.' : '.'}
        </p>
      )}
      {showCode ? (
        <CodePanel label={install ? 'Install and start the SDK' : 'Add the report button'} language={snippetLanguage(framework)} code={code} onCopy={copy} copied={copied} maxHeight="max-h-56" />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {showCode ? (
          <Btn kind="bring" glyph="copy" size="sm" variant={apiKey ? (quiet ? 'tonal' : 'primary') : 'ghost'} onClick={copy}>
            {copied ? 'Copied' : apiKey ? 'Copy snippet' : 'Copy without a key'}
          </Btn>
        ) : null}
        <button type="button" onClick={onMore} className={`text-xs ${LINK_ACCENT}`}>
          Other frameworks and widget options
        </button>
      </div>
      {/* B8: the section ends with what happens next and how to check it, said once. */}
      <div className="space-y-1 text-xs text-fg-secondary" data-testid="setup-snippet-next">
        <p>
          <span className="font-medium text-fg">Next: </span>
          {heartbeatSentence(null)} This step then ticks and says when it last heard from your app.
        </p>
        <p>
          Or look for the report button in a corner of your app. Nothing after a few minutes?{' '}
          <button type="button" onClick={onProblem} className={LINK_ACCENT}>
            Open Fix a problem
          </button>
          .
        </p>
      </div>
    </div>
  )
}
