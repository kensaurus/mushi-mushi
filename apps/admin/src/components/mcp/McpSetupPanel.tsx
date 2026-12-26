import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, CopyButton, InfoHint, Section, SegmentedControl } from '../ui'
import { PanelGroup } from '../ui/page-layout'
import { StatusGlyph } from '../signal/StatusGlyph'
import { ConfigHelp } from '../ConfigHelp'
import { detectFromPackageJson } from '../../lib/frameworkDetect'
import { McpQuickstartStep, type McpQuickstartStepProps } from './McpQuickstartStep'
import {
  ActionPill,
  ContainedBlock,
} from '../report-detail/ReportSurface'
import { RESOLVED_EXTERNAL_API_URL, RESOLVED_MCP_HTTP_URL } from '../../lib/env'
import { projectServerName } from '../../lib/cursorDeeplink'
import { MCP_PIN_SPEC } from '@mushi-mushi/mcp/clients'
import { ClientConnectButton } from '../ClientConnectButton'
import { RevealedKeyCard } from '../RevealedKeyCard'
import { docsUrl } from '../../lib/docsUrl'
import { McpAccountKeyCard } from '../McpAccountKeyCard'
import { McpAccountKeysList } from './McpAccountKeysList'
import { McpConnectedApps } from './McpConnectedApps'
import { StatusPill } from '../signal/StatusMark'
import type { validateMcpJsonSyntax } from '../../lib/mcpPageHelpers'
import { mayMakeAppKey, mcpKeyStep } from '../../lib/mcpSetupView'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { McpProjectRow, McpStats } from './types'
import { HelpNote } from '../ui/HelpNote'
import { CURSOR_CLIENT, VSCODE_CLIENT } from './mcp-clients'
import { consoleClock } from '../../lib/format'
import { cliCommand } from '../../lib/cliSetupCommands'
import { Sign } from '../signal/Sign'

export interface McpSetupPanelProps {
  stats: McpStats
  activeProjectId: string
  displayName: string
  projects: McpProjectRow[] | undefined
  /** Owners and admins make this app's keys; anyone else connects with a key of their own account. */
  mayMakeKeys: boolean
  /** The connection test makes and removes a key: not for a viewer. */
  mayTest: boolean
  hasReadKey: boolean
  hasWriteKey: boolean
  /** The account key that reaches this app (null when none), so step 1 can name it. */
  accountKeyLabel?: string | null
  step1Tone: McpQuickstartStepProps['tone']
  step2Tone: McpQuickstartStepProps['tone']
  step3Tone: McpQuickstartStepProps['tone']
  snippetMode: 'cursor' | 'env' | 'http'
  onSnippetModeChange: (mode: 'cursor' | 'env' | 'http') => void
  copied: boolean
  snippet: string
  /** How to pin the app by hand when the snippet leaves MUSHI_PROJECT_ID out (a connected repo). */
  projectIdNote?: string | null
  /** Null while nothing is pasted: no verdict, not a warning. */
  syntaxCheck: ReturnType<typeof validateMcpJsonSyntax> | null
  testingConnection: boolean
  connectionTestResult: { ok: boolean; message: string; testedAt: number } | null
  onTestConnection: () => void
  monorepoNote: string | null
  onMonorepoNoteChange: (note: string | null) => void
  monoWarnings: string[]
  onMonoWarningsChange: (warnings: string[]) => void
  detectOpen: boolean
  onDetectOpenChange: (open: boolean) => void
  detectText: string
  onDetectTextChange: (text: string) => void
  mintingKey: boolean
  revealedMcpKey: { key: string; scopes: string[] } | null
  onDismissRevealedKey?: () => void
  onMintMcpReadKey: () => void
  mcpJsonDraft: string
  onMcpJsonDraftChange: (draft: string) => void
  onCopySnippet: (payload: string, label: string) => void
  onLoadGeneratedSnippet: () => void
}

export function McpSetupPanel({
  stats,
  activeProjectId,
  displayName,
  projects,
  mayMakeKeys,
  mayTest,
  hasReadKey,
  hasWriteKey,
  accountKeyLabel = null,
  step1Tone,
  step2Tone,
  step3Tone,
  snippetMode,
  onSnippetModeChange,
  copied,
  snippet,
  projectIdNote = null,
  syntaxCheck,
  testingConnection,
  connectionTestResult,
  onTestConnection,
  monorepoNote,
  onMonorepoNoteChange,
  monoWarnings,
  onMonoWarningsChange,
  detectOpen,
  onDetectOpenChange,
  detectText,
  onDetectTextChange,
  mintingKey,
  revealedMcpKey,
  onDismissRevealedKey,
  onMintMcpReadKey,
  mcpJsonDraft,
  onMcpJsonDraftChange,
  onCopySnippet,
  onLoadGeneratedSnippet,
}: McpSetupPanelProps) {
  const detectTaRef = useRef<HTMLTextAreaElement>(null)
  // The apps you may make a key for; an account key reaches the others.
  const ownApps = (projects ?? []).filter(mayMakeAppKey)
  // Bumped after a Remove so Account keys drops the keys that app held.
  const [keysEpoch, setKeysEpoch] = useState(0)

  return (
    <div data-dav-anchor="mcp:decide"><PanelGroup>
      <Section title="Get an agent talking in 60 seconds" action={
          <div className="flex items-center gap-1.5" data-testid="mcp-status-strip">
            {/* Drawn as marks: "mcp:read —" read as a broken chip (round-2 review 2026-11-18).
                Plain names: the scope names are under the guide's Developer details. */}
            <span data-testid="mcp-read-status">
              <StatusPill status={hasReadKey ? 'passed' : 'idle'} label={hasReadKey ? 'Read key' : 'No read key'} />
            </span>
            <span data-testid="mcp-write-status">
              <StatusPill status={hasWriteKey ? 'passed' : 'idle'} label={hasWriteKey ? 'Read and change key' : 'No read and change key'} />
            </span>
          </div>
      }>
      <div className="space-y-4" data-testid="mcp-quickstart">
        <div className="grid gap-3 md:grid-cols-3">
          <McpQuickstartStep
            n={1}
            tone={step1Tone}
            title={mayMakeKeys ? 'Make an editor key' : 'Make an account key'}
            body={
              hasReadKey ? (
                // Neutral text: the tick already says done (round-3 review 2026-11-19).
                <span>{mcpKeyStep(stats.mcpReadKeyCount, accountKeyLabel).text}</span>
              ) : !mayMakeKeys ? (
                <span>
                  Owners and admins make this app&rsquo;s keys. Your own{' '}
                  <Link to="/mcp?tab=setup#mcp-account-key" className="text-accent-foreground hover:text-accent underline underline-offset-2">
                    account key
                  </Link>{' '}
                  works here too.
                </span>
              ) : (
                <span>
                  Pick <span className="text-fg">Read only</span> to look at bugs, or{' '}
                  <span className="text-fg">Read and change</span> so the agent can start fixes.
                </span>
              )
            }
          />
          <McpQuickstartStep
            n={2}
            tone={step2Tone}
            title="Paste the snippet"
            body={
              <>
                Put the <code className="text-fg-secondary">.cursor/mcp.json</code> block in your editor, then restart it.
              </>
            }
          />
          <McpQuickstartStep
            n={3}
            tone={step3Tone}
            title="Ask the agent"
            body={
              <>
                Type <span className="text-fg-secondary">"list mushi tools"</span> and check the list comes back.
              </>
            }
          />
        </div>

        {mayMakeKeys && (
        <div className="pt-1 space-y-3">
          {!hasReadKey && (
            <div className="space-y-2">
              <Btn kind="save" variant="ghost" glyph="key" size="sm" data-testid="mcp-status-mint" loading={mintingKey} onClick={() => void onMintMcpReadKey()}>
                Make an editor key here
              </Btn>
            </div>
          )}
          <p className="text-xs text-fg-secondary">
            {/* Text walls round 3: the how is in the Connect page itself. */}
            Faster:{' '}
            <Link to="/connect" className="text-accent-foreground hover:text-accent underline underline-offset-2">
              Connect
            </Link>{' '}
            does steps 1 and 2 in one click.
          </p>
          <div className="flex flex-wrap items-start gap-2">
            {activeProjectId ? (
              <>
                <ClientConnectButton
                  client={VSCODE_CLIENT}
                  projectId={activeProjectId}
                  projectName={displayName}
                  endpoint={RESOLVED_EXTERNAL_API_URL}
                  mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
                  variant="ghost"
                  size="sm"
                />
                {/* One Cursor button: read + write by default, with a
                    read-only checkbox. Two identical "Add to Cursor" buttons
                    (read and write) could not be told apart (QA bug 125).
                    Last, because its checkbox line is wider than both buttons. */}
                <ClientConnectButton
                  client={CURSOR_CLIENT}
                  projectId={activeProjectId}
                  projectName={displayName}
                  endpoint={RESOLVED_EXTERNAL_API_URL}
                  mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
                  accessChoice
                  variant="ghost"
                  size="sm"
                />
                <span className="self-center">
                  <InfoHint content="Add to Cursor creates one key for this page visit and opens your editor's install dialog, with no copy-paste. Clicking again reuses that key. It is in the install link and is not shown here." />
                </span>
              </>
            ) : (
              <Btn kind="save" glyph="plus" size="sm" variant="ghost" disabled>
                Add to Cursor
              </Btn>
            )}
          </div>
          {revealedMcpKey && activeProjectId ? (
            <RevealedKeyCard
              projectId={activeProjectId}
              projectName={displayName}
              apiKey={revealedMcpKey.key}
              scopes={revealedMcpKey.scopes}
              repoConnected={stats.repoConnected}
              onDismiss={() => onDismissRevealedKey?.()}
              testIdPrefix="mcp-revealed-key"
            />
          ) : null}
        </div>
        )}
      </div>
      </Section>

      <Section title={`The block to paste, for ${displayName}`}>
      <div className="space-y-4" data-testid="mcp-install">
        <div className="flex items-center gap-2 border-b border-edge-subtle pb-2 flex-wrap">
          <ConfigHelp helpId="mcp.snippet_mode" />
          <SegmentedControl
            value={snippetMode}
            onChange={onSnippetModeChange}
            options={[
              { id: 'cursor' as const, label: 'Stdio (.cursor/mcp.json)' },
              { id: 'http' as const, label: 'Hosted HTTP' },
              { id: 'env' as const, label: '.env.local' },
            ]}
            ariaLabel="Snippet format"
            size="sm"
            scrollable
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            {mayTest && <Btn kind="run"
              size="sm"
              variant="ghost"
              loading={testingConnection}
              onClick={() => void onTestConnection()}
              data-testid="mcp-test-connection"
            >
              {connectionTestResult ? 'Re-test' : 'Test connection'}
            </Btn>}
            {/* /docs-bridge is the docs sign-in handshake, not a docs page:
                linking it here showed a "missing nonce" error (QA bug 133). */}
            <a
              href={docsUrl('/sdks/cli')}
              target="_blank"
              rel="noopener noreferrer"
              className={`text-xs ${LINK_ACCENT}`}
            >
              CLI: {cliCommand('mushi setup --ide cursor')}
            </a>
          </div>
          {connectionTestResult && (
            <div
              data-testid="mcp-connection-result"
              className="flex items-start gap-2 text-sm text-fg-secondary"
            >
              <span className="mt-0.5 shrink-0"><StatusGlyph tone={connectionTestResult.ok ? 'ok' : 'danger'} /></span>
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium text-fg">{connectionTestResult.message}</p>
                {!connectionTestResult.ok && (
                  <p className="text-fg-secondary">
                    Run <code className="font-mono bg-surface px-1 rounded">mushi doctor</code> for a full diagnostic, or check the Supabase Edge Function logs.
                  </p>
                )}
                <p className="text-fg-secondary">
                  Tested at {consoleClock(connectionTestResult.testedAt)}
                </p>
              </div>
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-secondary">
              {snippetMode === 'cursor'
                ? 'Paste into your editor settings (recommended)'
                : snippetMode === 'http'
                  ? 'Hosted HTTP, no subprocess'
                  : 'Paste into your repo root'}
              {snippetMode !== 'env' && (
                <InfoHint
                  content={
                    snippetMode === 'cursor'
                      ? 'Stdio runs the MCP server on your machine and shows the Mushi Mushi icon in Cursor.'
                      : 'Cursor may show the Supabase icon for this URL; use the stdio block for the Mushi Mushi icon.'
                  }
                />
              )}
            </span>
            <CopyButton
              onCopy={() =>
                onCopySnippet(
                  snippet,
                  snippetMode === 'cursor'
                    ? '.cursor/mcp.json block'
                    : snippetMode === 'http'
                      ? 'Hosted HTTP MCP block'
                      : '.env.local block',
                )
              }
              copied={copied}
              label={
                snippetMode === 'cursor'
                  ? 'Copy .cursor/mcp.json block'
                  : snippetMode === 'http'
                    ? 'Copy hosted HTTP block'
                    : 'Copy .env.local block'
              }
              copiedLabel="Snippet copied"
              data-testid="mcp-snippet-copy"
            />
          </div>
          <pre
            className="mushi-code-block mushi-code-body border border-code-surface-border rounded-sm px-3 py-2 mt-1 text-xs font-mono overflow-auto whitespace-pre-wrap wrap-anywhere max-h-64 select-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
            data-testid="mcp-snippet"
            // It scrolls past 16 rem, so a keyboard has to reach it to read the rest (axe
            // scrollable-region-focusable, serious; Screens run 20261212-061113-ffvp).
            tabIndex={0}
            role="region"
            aria-label="MCP config to copy"
          >
            {snippet}
          </pre>
          {/* Text walls round 3: an optional fallback, so it opens behind the (i). */}
          {projectIdNote ? (
            <HelpNote className="mt-1" label="If it picks the wrong app" data-testid="mcp-snippet-project-note">{projectIdNote}</HelpNote>
          ) : null}
        </div>

        {/* Was a Card nested inside the `mcp-install` Card — two borders and
            two backgrounds around one group. A rule separates it now; the
            outer Card owns the only frame. (The old `data-testid` here never
            reached the DOM: Card does not forward unknown props.) */}
        <div
          className="space-y-2 border-t border-edge-subtle pt-4"
          data-testid="mcp-json-helper"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              <h3 className="text-sm font-semibold text-fg">mcp.json syntax helper</h3>
              <HelpNote>
                Paste the block Cursor is using. We check JSON shape, stdio/HTTP fields, and Mushi Mushi env names.
              </HelpNote>
            </div>
            <Btn kind="bring" glyph="refresh"
              size="sm"
              variant="ghost"
              onClick={onLoadGeneratedSnippet}
              data-testid="mcp-json-helper-load"
            >
              Load generated snippet
            </Btn>
          </div>
          <textarea
            className="w-full min-h-32 rounded-sm border border-edge-subtle bg-surface px-3 py-2 font-mono text-xs text-fg-secondary outline-none focus-visible:border-brand"
            value={mcpJsonDraft}
            onChange={(event) => onMcpJsonDraftChange(event.target.value)}
            placeholder="Paste your ~/.cursor/mcp.json block here..."
            spellCheck={false}
            data-testid="mcp-json-helper-input"
          />
          {syntaxCheck && (
          <ContainedBlock tone={syntaxCheck.ok ? 'ok' : 'warn'}>
            <p className="text-xs font-semibold text-fg">{syntaxCheck.title}</p>
            <ul className="mt-1 list-disc pl-4 space-y-0.5 text-xs text-fg-secondary">
              {syntaxCheck.details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          </ContainedBlock>
          )}
        </div>
        <div>
          <Btn kind="open"
            type="button"
            variant="link"
            size="sm"
            onClick={() => {
              onDetectOpenChange(!detectOpen)
              if (!detectOpen) setTimeout(() => detectTaRef.current?.focus(), 50)
            }}
            aria-expanded={detectOpen}
          >
            Several apps in one repo?
          </Btn>
          {detectOpen && (
            <div className="pb-3 pt-1 space-y-2">
              <p className="text-sm text-fg-secondary">Paste your package.json to see how to install the server once for all of them.</p>
              <textarea
                ref={detectTaRef}
                value={detectText}
                onChange={(e) => onDetectTextChange(e.target.value)}
                placeholder={'{\n  "workspaces": ["apps/*", "packages/*"],\n  ...\n}'}
                className="w-full h-28 font-mono text-xs bg-surface-raised border border-edge-subtle rounded-sm px-2 py-1.5 text-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand resize-y placeholder:text-fg-muted"
                spellCheck={false}
              />
              <div className="flex gap-2">
                <Btn kind="bring"
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!detectText.trim()}
                  onClick={() => {
                    const result = detectFromPackageJson(detectText)
                    const globalNote = result.monorepo
                      ? `Detected ${result.monorepo} monorepo.\n\n@mushi-mushi/mcp is a global CLI — install once:\n\n  npm install -g @mushi-mushi/mcp\n\nOr run on demand:\n\n  npx -y ${MCP_PIN_SPEC}`
                      : null
                    onMonorepoNoteChange(globalNote)
                    onMonoWarningsChange(result.warnings)
                    onDetectOpenChange(false)
                  }}
                >
                  Detect
                </Btn>
                <Btn kind="quiet"
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    onDetectTextChange('')
                    onDetectOpenChange(false)
                    onMonorepoNoteChange(null)
                    onMonoWarningsChange([])
                  }}
                >
                  Cancel
                </Btn>
              </div>
            </div>
          )}
          {!detectOpen && (monorepoNote || monoWarnings.length > 0) && (
            <div className="pb-3 space-y-1.5">
              {monorepoNote && (
                <div>
                  <p className="text-sm text-fg font-semibold mb-0.5">Monorepo install guidance</p>
                  <pre className="text-xs text-fg-secondary whitespace-pre-wrap font-mono leading-snug">{monorepoNote}</pre>
                </div>
              )}
              {monoWarnings.map((w, i) => (
                <p key={i} className="text-sm text-warn-foreground flex gap-1">
                  <Sign char="⚠" />
                  <span>{w}</span>
                </p>
              ))}
              <ActionPill
                onClick={() => {
                  onMonorepoNoteChange(null)
                  onMonoWarningsChange([])
                }}
              >
                Dismiss
              </ActionPill>
            </div>
          )}
        </div>
      </div>
      </Section>

      {ownApps.length > 0 && (
        <Section title={ownApps.length === 1 ? 'Your app' : `Each of your ${ownApps.length} apps`}>
        <div className="space-y-2" data-testid="mcp-multi-project">
              <HelpNote>
                Each Mushi Mushi project uses its own API key and gets a uniquely-named MCP server entry
                (<span className="text-fg-secondary">mushi-{'{'}name{'}'}-{'{'}id{'}'}</span>).
                Click <strong>Add to Cursor</strong> for each project below — all of them will appear
                simultaneously in your IDE so you can triage bugs across all your apps in one session.
              </HelpNote>
          <div className="divide-y divide-edge-subtle border-y border-edge-subtle">
            {ownApps.map((p) => {
              const serverSlug = projectServerName(p.id, p.name)
              const isActive = p.id === activeProjectId
              return (
                <div
                  key={p.id}
                  // Wraps on a phone: the name kept "mus…" beside two buttons (round-2 review 2026-11-18).
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5"
                >
                  <div className="min-w-44 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-fg break-words">{p.name}</span>
                      {isActive && (
                        <span className="text-xs text-fg-secondary">open now</span>
                      )}
                    </div>
                    <p className="text-xs text-fg-secondary break-words mt-0.5">{serverSlug}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <ClientConnectButton
                      client={CURSOR_CLIENT}
                      projectId={p.id}
                      projectName={p.name}
                      endpoint={RESOLVED_EXTERNAL_API_URL}
                      mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
                      scopes={['mcp:write']}
                      variant="ghost"
                      size="sm"
                    />
                    <ClientConnectButton
                      client={VSCODE_CLIENT}
                      projectId={p.id}
                      projectName={p.name}
                      endpoint={RESOLVED_EXTERNAL_API_URL}
                      mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
                      scopes={['mcp:write']}
                      variant="ghost"
                      size="sm"
                    />
                  </div>
                </div>
              )
            })}
          </div>
          <HelpNote label="Ask across all projects">
            Once connected, call <code className="text-fg-secondary">get_account_overview</code> on
            any server to see all your projects and their health. Ask the agent:
            <em className="not-italic text-fg-secondary"> "What are my most urgent bugs across all projects?"</em>
          </HelpNote>
        </div>
        </Section>
      )}

      {/* Apps signed in through the consent page, with one Remove each (ADR 0097). */}
      <Section title="Connected apps">
      <div className="space-y-3" data-testid="mcp-connected-apps-section">
        <div>
          <HelpNote className="mt-0.5">
            Editors and AI apps you signed in to Mushi Mushi from. Remove one to cut it off everywhere at once.
          </HelpNote>
        </div>
        <McpConnectedApps onRemoved={() => setKeysEpoch((n) => n + 1)} />
      </div>
      </Section>

      {/* Said once: a heading, a callout and an inner card each explained the
          account key (round-3 review 2026-11-19). */}
      <Section title="Account key">
      <div className="space-y-4" id="mcp-account-key" data-testid="mcp-account-key">
        <div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary">
            <span>One server entry for every project you can open.</span>
            <InfoHint content="An account key has no MUSHI_PROJECT_ID, so it covers all your projects instead of one. The agent calls get_account_overview to list the projects it can reach, and picks the only one when you have just one." />
          </p>
        </div>
        <McpAccountKeyCard compact />
        <div className="space-y-2" data-testid="mcp-account-keys-section">
          <h4 className="text-sm font-semibold text-fg">Account keys</h4>
          <HelpNote label="What they reach">
            Keys that reach all your projects, or the ones you picked when you connected an MCP client. They are not on any
            project's Keys page — revoke them here.
          </HelpNote>
          <McpAccountKeysList key={keysEpoch} />
        </div>
      </div>
      </Section>

      {/* The app's own report button is Set up's job: one place for the SDK snippet, not a second
          copy here (re-check 2026-12-01, R21). */}
      <div className="layout-section text-sm text-fg-secondary" data-testid="mcp-sdk-pointer">
        To add the report button to your app, use{' '}
        <Link to={activeProjectId ? `/onboarding?tab=sdk&project=${activeProjectId}` : '/onboarding?tab=sdk'} className="font-medium text-accent-foreground underline underline-offset-2 hover:text-accent">
          Set up
        </Link>
        . The app has its own key there.
      </div>
    </PanelGroup></div>
  )
}
