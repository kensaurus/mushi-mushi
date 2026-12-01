import { useRef } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Card, CopyButton, InfoHint, SegmentedControl } from '../ui'
import { IconIntegrations, IconArrowRight } from '../icons'
import { ConfigHelp } from '../ConfigHelp'
import { detectFromPackageJson } from '../../lib/frameworkDetect'
import { McpQuickstartStep, type McpQuickstartStepProps } from './McpQuickstartStep'
import {
  ActionPill,
  ContainedBlock,
  InlineProof,
  SignalChip,
} from '../report-detail/ReportSurface'
import { RESOLVED_EXTERNAL_API_URL, RESOLVED_MCP_HTTP_URL } from '../../lib/env'
import { projectServerName } from '../../lib/cursorDeeplink'
import { MCP_PIN_SPEC } from '@mushi-mushi/mcp/clients'
import { ClientConnectButton } from '../ClientConnectButton'
import { RevealedKeyCard } from '../RevealedKeyCard'
import { docsUrl } from '../../lib/docsUrl'
import { McpAccountKeyCard } from '../McpAccountKeyCard'
import { McpAccountKeysList } from './McpAccountKeysList'
import { StatusPill } from '../signal/StatusMark'
import { buildSdkInitSnippet, buildSdkInstallSnippet } from '../../lib/mcpPageHelpers'
import type { validateMcpJsonSyntax } from '../../lib/mcpPageHelpers'
import { mcpKeyStep } from '../../lib/mcpSetupView'
import { CHIP_TONE, LINK_ACCENT } from '../../lib/chipTone'
import type { McpProjectRow, McpStats } from './types'
import { CURSOR_CLIENT, VSCODE_CLIENT } from './mcp-clients'

export interface McpSetupPanelProps {
  stats: McpStats
  activeProjectId: string
  displayName: string
  projectId: string
  projects: McpProjectRow[] | undefined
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
  sdkSnippetLang: 'npm' | 'yarn' | 'pnpm'
  onSdkSnippetLangChange: (lang: 'npm' | 'yarn' | 'pnpm') => void
  mcpJsonDraft: string
  onMcpJsonDraftChange: (draft: string) => void
  onCopySnippet: (payload: string, label: string) => void
  onLoadGeneratedSnippet: () => void
}

export function McpSetupPanel({
  stats,
  activeProjectId,
  displayName,
  projectId,
  projects,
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
  sdkSnippetLang,
  onSdkSnippetLangChange,
  mcpJsonDraft,
  onMcpJsonDraftChange,
  onCopySnippet,
  onLoadGeneratedSnippet,
}: McpSetupPanelProps) {
  const detectTaRef = useRef<HTMLTextAreaElement>(null)

  return (
    <div className="space-y-4" data-dav-anchor="mcp:decide">
      <Card className="p-5 space-y-4" data-testid="mcp-quickstart">
        <div className="flex items-baseline justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="text-fg-muted [&>svg]:h-4 [&>svg]:w-4"><IconIntegrations /></span>
            <h3 className="text-sm font-semibold text-fg">Get an agent talking in 60 seconds</h3>
          </div>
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
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <McpQuickstartStep
            n={1}
            tone={step1Tone}
            title="Make an editor key"
            body={
              hasReadKey ? (
                // Neutral text: the tick already says done (round-3 review 2026-11-19).
                <span>{mcpKeyStep(stats.mcpReadKeyCount, accountKeyLabel).text}</span>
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
                Put the <span className="font-mono text-fg-secondary">.cursor/mcp.json</span> block in your editor, then restart it.
              </>
            }
          />
          <McpQuickstartStep
            n={3}
            tone={step3Tone}
            title="Ask the agent"
            body={
              <>
                Type <span className="font-mono text-fg-secondary">"list mushi tools"</span> and check the list comes back.
              </>
            }
          />
        </div>

        <div className="pt-1 space-y-3">
          {!hasReadKey && (
            <div className="space-y-2">
              <Btn size="sm" data-testid="mcp-status-mint" loading={mintingKey} onClick={() => void onMintMcpReadKey()}>
                Make an editor key here
                <IconArrowRight className="h-3.5 w-3.5 ml-1" />
              </Btn>
            </div>
          )}
          <p className="text-2xs text-fg-muted">
            Faster:{' '}
            <Link to="/connect" className="text-accent-foreground hover:text-accent underline underline-offset-2">
              Connect
            </Link>{' '}
            makes a key and adds it to your editor in one click.
          </p>
          <div className="flex flex-wrap items-start gap-2">
            {activeProjectId ? (
              <>
                {/* One Cursor button: read + write by default, with a
                    read-only checkbox. Two identical "Add to Cursor" buttons
                    (read and write) could not be told apart (QA bug 125). */}
                <ClientConnectButton
                  client={CURSOR_CLIENT}
                  projectId={activeProjectId}
                  projectName={displayName}
                  endpoint={RESOLVED_EXTERNAL_API_URL}
                  mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
                  accessChoice
                  variant="primary"
                  size="sm"
                />
                <ClientConnectButton
                  client={VSCODE_CLIENT}
                  projectId={activeProjectId}
                  projectName={displayName}
                  endpoint={RESOLVED_EXTERNAL_API_URL}
                  mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
                  variant="ghost"
                  size="sm"
                />
                <span className="self-center">
                  <InfoHint content="Add to Cursor creates one key for this page visit and opens your editor's install dialog, with no copy-paste. Clicking again reuses that key. It is in the install link and is not shown here." />
                </span>
              </>
            ) : (
              <Btn size="sm" variant="primary" disabled>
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
      </Card>

      <Card className="p-5 space-y-4" data-testid="mcp-install">
        <div>
          <h3 className="text-sm font-semibold text-fg">Configuration values</h3>
          <ContainedBlock tone="muted" className="mt-2">
            <p className="text-xs text-fg-muted">
              These settings connect your editor to <span className="font-mono text-fg-secondary">{displayName}</span>.
            </p>
          </ContainedBlock>
        </div>

        <div className="rounded-md border border-edge-subtle bg-surface-raised">
          <Btn
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onDetectOpenChange(!detectOpen)
              if (!detectOpen) setTimeout(() => detectTaRef.current?.focus(), 50)
            }}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-surface-overlay rounded-md"
            aria-expanded={detectOpen}
          >
            <span className="font-medium text-fg">Detect monorepo / workspace (optional)</span>
            <SignalChip tone="neutral" className="text-2xs" aria-hidden>
              {detectOpen ? '▲ Hide' : '▼ Show'}
            </SignalChip>
          </Btn>
          {detectOpen && (
            <div className="px-3 pb-3 pt-1 space-y-2">
              <ContainedBlock tone="muted">
                <InlineProof className="border-0 bg-transparent px-0 py-0 text-2xs leading-snug">
                  Paste your <SignalChip tone="neutral" className="font-mono">package.json</SignalChip> for monorepo install guidance.
                </InlineProof>
              </ContainedBlock>
              <textarea
                ref={detectTaRef}
                value={detectText}
                onChange={(e) => onDetectTextChange(e.target.value)}
                placeholder={'{\n  "workspaces": ["apps/*", "packages/*"],\n  ...\n}'}
                className="w-full h-28 font-mono text-2xs bg-surface-raised border border-edge-subtle rounded-sm px-2 py-1.5 text-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand resize-y placeholder:text-fg-faint"
                spellCheck={false}
              />
              <div className="flex gap-2">
                <Btn
                  type="button"
                  size="sm"
                  variant="primary"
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
                <Btn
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
            <div className="px-3 pb-3 space-y-1.5">
              {monorepoNote && (
                <div className="rounded-sm border border-info/30 bg-info-muted/10 px-2 py-1.5">
                  <p className="text-2xs text-info font-semibold mb-0.5">Monorepo install guidance</p>
                  <pre className="text-2xs text-fg-secondary whitespace-pre-wrap font-mono leading-snug">{monorepoNote}</pre>
                </div>
              )}
              {monoWarnings.map((w, i) => (
                <p key={i} className="text-2xs text-warn flex gap-1">
                  <span aria-hidden>⚠</span>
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
            <Btn
              size="sm"
              variant="ghost"
              loading={testingConnection}
              onClick={() => void onTestConnection()}
              data-testid="mcp-test-connection"
            >
              {connectionTestResult ? 'Re-test' : 'Test connection'}
            </Btn>
            {/* /docs-bridge is the docs sign-in handshake, not a docs page:
                linking it here showed a "missing nonce" error (QA bug 133). */}
            <a
              href={docsUrl('/sdks/cli')}
              target="_blank"
              rel="noopener noreferrer"
              className={`text-xs ${LINK_ACCENT}`}
            >
              CLI: mushi setup --ide cursor
            </a>
          </div>
          {connectionTestResult && (
            <div
              data-testid="mcp-connection-result"
              className={`flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-xs ${
                connectionTestResult.ok
                  ? CHIP_TONE.ok
                  : CHIP_TONE.danger
              }`}
            >
              <span className="shrink-0 text-sm leading-none mt-0.5" aria-hidden>
                {connectionTestResult.ok ? '✓' : '✕'}
              </span>
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium">{connectionTestResult.message}</p>
                {!connectionTestResult.ok && (
                  <p className="text-fg-muted">
                    Run <code className="font-mono bg-surface px-1 rounded">mushi doctor</code> for a full diagnostic, or check the Supabase Edge Function logs.
                  </p>
                )}
                <p className="text-fg-muted">
                  Tested at {new Date(connectionTestResult.testedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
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
            className="mushi-code-block mushi-code-body border border-code-surface-border rounded-sm px-3 py-2 mt-1 text-2xs font-mono overflow-auto whitespace-pre-wrap wrap-anywhere max-h-64 select-all"
            data-testid="mcp-snippet"
          >
            {snippet}
          </pre>
          {projectIdNote ? (
            <p className="mt-1 text-2xs text-fg-muted" data-testid="mcp-snippet-project-note">{projectIdNote}</p>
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
            <div>
              <h3 className="text-sm font-semibold text-fg">mcp.json syntax helper</h3>
              <p className="text-xs text-fg-muted">
                Paste the block Cursor is using. We check JSON shape, stdio/HTTP fields, and Mushi Mushi env names.
              </p>
            </div>
            <Btn
              size="sm"
              variant="ghost"
              onClick={onLoadGeneratedSnippet}
              data-testid="mcp-json-helper-load"
            >
              Load generated snippet
            </Btn>
          </div>
          <textarea
            className="w-full min-h-32 rounded-sm border border-edge-subtle bg-surface px-3 py-2 font-mono text-2xs text-fg-secondary outline-none focus-visible:border-brand"
            value={mcpJsonDraft}
            onChange={(event) => onMcpJsonDraftChange(event.target.value)}
            placeholder="Paste your ~/.cursor/mcp.json block here..."
            spellCheck={false}
            data-testid="mcp-json-helper-input"
          />
          {syntaxCheck && (
          <ContainedBlock tone={syntaxCheck.ok ? 'ok' : 'warn'}>
            <p className="text-xs font-semibold text-fg">{syntaxCheck.title}</p>
            <ul className="mt-1 list-disc pl-4 space-y-0.5 text-2xs text-fg-muted">
              {syntaxCheck.details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          </ContainedBlock>
          )}
        </div>
      </Card>

      {projects && projects.length > 0 && (
        <Card className="p-5 space-y-4" data-testid="mcp-multi-project">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-fg">Connect all your projects</h3>
              <Badge tone="info" className="text-2xs">
                {projects.length} project{projects.length === 1 ? '' : 's'}
              </Badge>
            </div>
            <ContainedBlock tone="muted" className="mt-2">
              <p className="text-xs text-fg-muted leading-relaxed">
                Each Mushi Mushi project uses its own API key and gets a uniquely-named MCP server entry
                (<span className="font-mono text-fg-secondary">mushi-{'{'}name{'}'}-{'{'}id{'}'}</span>).
                Click <strong>Add to Cursor</strong> for each project below — all of them will appear
                simultaneously in your IDE so you can triage bugs across all your apps in one session.
              </p>
            </ContainedBlock>
          </div>
          <div className="space-y-2">
            {projects.map((p) => {
              const serverSlug = projectServerName(p.id, p.name)
              const isActive = p.id === activeProjectId
              return (
                <div
                  key={p.id}
                  // Wraps on a phone: the name kept "mus…" beside two buttons (round-2 review 2026-11-18).
                  className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border px-3 py-2.5 ${
                    isActive ? 'border-brand/40 bg-surface-raised' : 'border-edge-subtle bg-surface-raised/20'
                  }`}
                >
                  <div className="min-w-44 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-fg break-words">{p.name}</span>
                      {isActive && (
                        <Badge className="bg-brand/12 text-brand border border-brand/28 text-2xs">active</Badge>
                      )}
                    </div>
                    <p className="text-2xs text-fg-faint font-mono break-words mt-0.5">{serverSlug}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <ClientConnectButton
                      client={CURSOR_CLIENT}
                      projectId={p.id}
                      projectName={p.name}
                      endpoint={RESOLVED_EXTERNAL_API_URL}
                      mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
                      scopes={['mcp:write']}
                      variant={isActive ? 'primary' : 'ghost'}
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
          <ContainedBlock tone="muted">
            <p className="text-2xs text-fg-muted">
              Once connected, call <span className="font-mono text-fg-secondary">get_account_overview</span> on
              any server to see all your projects and their health. Ask the agent:
              <em className="not-italic text-fg-secondary"> "What are my most urgent bugs across all projects?"</em>
            </p>
          </ContainedBlock>
        </Card>
      )}

      <Card className="p-5 space-y-4" data-testid="mcp-account-key">
        <div>
          {/* Said once: a heading, a callout and an inner card each explained the
              account key (round-3 review 2026-11-19). */}
          <h3 className="text-sm font-semibold text-fg">Account key</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-fg-muted">
            <span>One server entry for every project you can open.</span>
            <InfoHint content="An account key has no MUSHI_PROJECT_ID, so it covers all your projects instead of one. The agent calls get_account_overview to list the projects it can reach, and picks the only one when you have just one." />
          </p>
        </div>
        <McpAccountKeyCard compact />
        <div className="space-y-2" data-testid="mcp-account-keys-section">
          <h4 className="text-xs font-semibold text-fg">Account keys</h4>
          <p className="text-2xs text-fg-muted">
            Keys that reach all your projects, or the ones you picked when you connected an MCP client. They are not on any
            project's Keys page — revoke them here.
          </p>
          <McpAccountKeysList />
        </div>
      </Card>

      {activeProjectId && (
        <Card className="p-5 space-y-4" data-testid="mcp-sdk-install">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-fg">Wire your app (SDK)</h3>
              <Badge className="bg-surface-overlay text-fg-muted border border-edge-subtle text-2xs">
                end users → Mushi Mushi
              </Badge>
            </div>
            <ContainedBlock tone="muted" className="mt-2">
              <p className="text-xs text-fg-muted leading-relaxed">
                The editor key connects <em>your coding agent</em> to Mushi Mushi. The SDK connects
                <em> real users in your app</em>, so their bug reports reach your Bugs page.
                The SDK uses its own app key, which only sends reports. Never put your editor key in your app.
              </p>
            </ContainedBlock>
          </div>
          <div className="space-y-3">
            <div>
              <div className="flex items-center gap-1 mb-1.5">
                <SegmentedControl
                  value={sdkSnippetLang}
                  onChange={onSdkSnippetLangChange}
                  options={[
                    { id: 'npm' as const, label: 'npm' },
                    { id: 'yarn' as const, label: 'yarn' },
                    { id: 'pnpm' as const, label: 'pnpm' },
                  ]}
                  ariaLabel="Package manager"
                  size="sm"
                />
              </div>
              <pre className="mushi-code-block mushi-code-body border border-code-surface-border rounded-sm px-3 py-2 text-2xs font-mono overflow-auto select-all">
                {buildSdkInstallSnippet(sdkSnippetLang)}
              </pre>
            </div>
            <div>
              <p className="text-2xs text-fg-secondary font-semibold mb-1">Init snippet</p>
              <pre className="mushi-code-block mushi-code-body border border-code-surface-border rounded-sm px-3 py-2 text-2xs font-mono overflow-auto whitespace-pre-wrap select-all max-h-52">
                {buildSdkInitSnippet(projectId)}
              </pre>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Btn
              size="sm"
              variant="ghost"
              onClick={() => void onCopySnippet(buildSdkInstallSnippet(sdkSnippetLang), 'Install command')}
            >
              Copy install command
            </Btn>
            <Btn variant="ghost" size="sm" to={`/onboarding?tab=sdk&project=${activeProjectId}`}>
              Open SDK wizard →
            </Btn>
          </div>
        </Card>
      )}
    </div>
  )
}
