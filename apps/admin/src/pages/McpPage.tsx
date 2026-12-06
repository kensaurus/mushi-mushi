/**
 * FILE: apps/admin/src/pages/McpPage.tsx
 * PURPOSE: MCP setup console — key readiness, copy-paste snippets, and tool catalog
 *          for the active project.
 */

import { useSearchParams } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Section,
  Badge,
  Btn,
  SegmentedControl,
  FreshnessPill, } from '../components/ui'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageData } from '../lib/usePageData'
import { apiFetch } from '../lib/supabase'
import { useRealtimeReload } from '../lib/realtime'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { useSetupStatus } from '../lib/useSetupStatus'
import { NextStep } from '../components/NextStep'
import { useToast } from '../lib/toast'
import { describeActionError } from '../lib/actionError'
import { usePageCopy } from '../lib/copy'
import { useMcpUx, resolveQuickMcpTab } from '../lib/mcpModeUx'
import { McpStatusBanner } from '../components/mcp/McpStatusBanner'
import { McpConnectGuide } from '../components/mcp/McpConnectGuide'
import { McpSnapshotStrip } from '../components/mcp/McpSnapshotStrip'
import { ContainedBlock } from '../components/report-detail/ReportSurface'
import { editorConnectionView } from '../components/mcp/connectedEditors'
import { EMPTY_MCP_STATS } from '../components/mcp/types'
import type { CatalogTabId, McpProjectsResponse, McpStats, McpTabId } from '../components/mcp/types'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { McpExamplesPanel } from '../components/mcp/McpExamplesPanel'
import { McpOverviewPanel } from '../components/mcp/McpOverviewPanel'
import { McpCatalogPanel } from '../components/mcp/McpCatalogPanel'
import { McpSetupPanel } from '../components/mcp/McpSetupPanel'
import type { McpQuickstartStepProps } from '../components/mcp/McpQuickstartStep'
import {
  MCP_PAGE_TABS,
  buildCursorJson,
  buildEnvBlock,
  buildHttpCursorJson,
  isCatalogTabId,
  mcpProjectIdFallbackNote,
  mcpTestFailureMessage,
  resolveMcpTab,
} from '../lib/mcpPageHelpers'
import { accountKeyForProject, mcpJsonDraftCheck } from '../lib/mcpSetupView'
import type { AccountKeyRow } from '../components/mcp/McpAccountKeysList'
import { CHIP_TONE } from '../lib/chipTone'
import { PageLoadError } from '../components/PageLoadError'

export function McpPage() {
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const copy = usePageCopy('/mcp')
  const ux = useMcpUx()
  const toast = useToast()

  const [searchParams, setSearchParams] = useSearchParams()
  const param = searchParams.get('tab')
  const activeTab: McpTabId = resolveMcpTab(param)
  const activeMeta = MCP_PAGE_TABS.find((t) => t.id === activeTab) ?? MCP_PAGE_TABS[0]
  const catalogParam = searchParams.get('catalog')
  const catalogTab: CatalogTabId = isCatalogTabId(catalogParam) ? catalogParam : 'tools'

  const [snippetMode, setSnippetMode] = useState<'cursor' | 'env' | 'http'>('cursor')
  const [copied, setCopied] = useState(false)
  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionTestResult, setConnectionTestResult] = useState<{ ok: boolean; message: string; testedAt: number } | null>(null)
  const [monorepoNote, setMonorepoNote] = useState<string | null>(null)
  const [monoWarnings, setMonoWarnings] = useState<string[]>([])
  const [detectOpen, setDetectOpen] = useState(false)
  const [detectText, setDetectText] = useState('')
  const [mintingKey, setMintingKey] = useState(false)
  // Kept with its scopes so the setup tab can show the key itself, not only
  // a clipboard toast (QA bug 127).
  const [revealedMcpKey, setRevealedMcpKey] = useState<{ key: string; scopes: string[] } | null>(null)
  const [mcpJsonDraft, setMcpJsonDraft] = useState('')

  const projectsPath = activeProjectId ? '/v1/admin/projects' : null
  const statsPath = activeProjectId ? '/v1/admin/mcp/stats' : null

  const projectsQuery = usePageData<McpProjectsResponse>(projectsPath, { deps: [activeProjectId] })
  const statsQuery = usePageData<McpStats>(statsPath, { deps: [activeProjectId] })
  // Same read as the Setup tab's account-key list (requests are shared).
  const accountKeysQuery = usePageData<{ keys: AccountKeyRow[] }>(activeProjectId ? '/v1/admin/mcp/account-keys' : null, { scope: 'none' })
  const accountKey = accountKeyForProject(accountKeysQuery.data?.keys, activeProjectId)

  const activeProject = useMemo(() => {
    if (!activeProjectId) return null
    return projectsQuery.data?.projects.find((p) => p.id === activeProjectId) ?? null
  }, [projectsQuery.data, activeProjectId])

  const stats = editorConnectionView({ ...EMPTY_MCP_STATS, ...statsQuery.data })

  const loading = projectsQuery.loading || statsQuery.loading
  const error = projectsQuery.error ?? statsQuery.error
  const lastFetchedAt = statsQuery.lastFetchedAt
  const isValidating = projectsQuery.isValidating || statsQuery.isValidating

  const reloadAll = useCallback(() => {
    projectsQuery.reload()
    statsQuery.reload()
  }, [projectsQuery, statsQuery])

  useRealtimeReload(['project_api_keys'], reloadAll, { projectId: activeProjectId })

  const setTab = useCallback(
    (tab: McpTabId) => {
      const next = new URLSearchParams(searchParams)
      if (tab === 'overview') next.delete('tab')
      else next.set('tab', tab)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  // Quick mode opens on the tab that fits the project's MCP state, once per
  // visit, and only when the URL didn't ask for one. Re-running it on every
  // change sent deep links like "Fix snippet" (/mcp?tab=setup) to Catalog
  // and undid the user's own tab clicks.
  const quickTabPicked = useRef(false)
  useEffect(() => {
    if (quickTabPicked.current || !ux.isQuickstart || !activeProjectId || loading) return
    quickTabPicked.current = true
    if (param) return
    const quickTab = resolveQuickMcpTab(stats)
    if (activeTab !== quickTab) setTab(quickTab)
  }, [ux.isQuickstart, activeProjectId, loading, stats, activeTab, setTab, param])

  const setCatalogTab = useCallback(
    (tab: CatalogTabId) => {
      const next = new URLSearchParams(searchParams)
      next.set('tab', 'catalog')
      if (tab === 'tools') next.delete('catalog')
      else next.set('catalog', tab)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  async function copySnippet(payload: string, label: string) {
    try {
      await navigator.clipboard.writeText(payload)
      setCopied(true)
      toast.success(`${label} copied.`)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Clipboard blocked — select the text and copy manually.')
    }
  }

  async function mintMcpKey(scopes: string[], targetProjectId?: string): Promise<string | null> {
    const pid = targetProjectId ?? activeProjectId
    if (!pid) return null
    const res = await apiFetch<{ key: string; prefix: string }>(
      `/v1/admin/projects/${pid}/keys`,
      {
        method: 'POST',
        body: JSON.stringify({ scopes }),
        idempotencyKey: crypto.randomUUID(),
      },
    )
    if (!res.ok || !res.data?.key) {
      toast.error('Could not make the editor key', describeActionError(res.error, 'Try again in a moment.'))
      return null
    }
    if (!targetProjectId || targetProjectId === activeProjectId) reloadAll()
    return res.data.key
  }

  async function mintMcpReadKey() {
    if (!activeProjectId) return
    setMintingKey(true)
    try {
      const key = await mintMcpKey(['mcp:read'])
      if (!key) return
      setRevealedMcpKey({ key, scopes: ['mcp:read'] })
      if (activeTab !== 'setup') setTab('setup')
      try {
        await navigator.clipboard.writeText(key)
        toast.success('Editor key copied', 'It is also shown on the Setup tab until you hide it.')
      } catch {
        toast.success('Editor key made', 'Copy it from the Setup tab. It is not shown again after you leave.')
      }
    } finally {
      setMintingKey(false)
    }
  }

  const projectId = activeProject?.id ?? activeProjectId ?? '<your-project-id>'
  const displayName = activeProject?.name ?? projectName ?? 'project'
  // With a connected repo the editor finds the app from its git remote, so
  // the stdio and .env snippets leave MUSHI_PROJECT_ID out (ADR 0075 §8). The
  // hosted block keeps its header: that server cannot read a git remote.
  const snippetOpts = { repoConnected: stats.repoConnected }
  const snippet =
    snippetMode === 'cursor'
      ? buildCursorJson(projectId, displayName, snippetOpts)
      : snippetMode === 'http'
        ? buildHttpCursorJson(projectId, displayName)
        : buildEnvBlock(projectId, snippetOpts)
  const projectIdNote = snippetMode === 'http' ? null : mcpProjectIdFallbackNote(projectId, snippetOpts)
  // Only what was pasted is checked: with an empty box it validated the
  // generated snippet's placeholder key and warned (round-2 review 2026-11-18).
  const syntaxCheck = useMemo(() => mcpJsonDraftCheck(mcpJsonDraft), [mcpJsonDraft])

  async function testMcpConnection() {
    if (!activeProjectId) return
    setTestingConnection(true)
    setConnectionTestResult(null)
    try {
      const res = await apiFetch<{ tool_count: number; expected: number; healthy: boolean }>(
        '/v1/admin/mcp/test-connection',
      )
      if (!res.ok || !res.data) {
        // Match on the code, not the message: the message never contained
        // the code, so every failure showed raw text (QA bug 266).
        setConnectionTestResult({ ok: false, message: mcpTestFailureMessage(res.error), testedAt: Date.now() })
        return
      }
      const { tool_count: count, expected, healthy } = res.data
      setConnectionTestResult({
        ok: healthy,
        message: healthy
          ? `Connected. The Mushi Mushi server answered with ${count} tools for a read-only key.`
          : `Only ${count} of ${expected} tools answered. The server may be out of date: deploy the MCP function again, then test again.`,
        testedAt: Date.now(),
      })
    } catch (err) {
      setConnectionTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Could not reach the MCP server — check your network.',
        testedAt: Date.now(),
      })
    } finally {
      setTestingConnection(false)
    }
  }


  // An account key that reaches this app is a key the editor can use.
  const hasReadKey = stats.mcpReadKeyCount > 0 || Boolean(accountKey)
  const hasWriteKey = stats.mcpWriteKeyCount > 0 || Boolean(accountKey?.scopes.includes('mcp:write'))
  const step1Tone: McpQuickstartStepProps['tone'] = hasReadKey ? 'done' : 'next'
  const step2Tone: McpQuickstartStepProps['tone'] = hasReadKey ? (stats.connectedKeyCount > 0 ? 'done' : 'next') : 'idle'
  const step3Tone: McpQuickstartStepProps['tone'] = stats.connectedKeyCount > 0 ? 'done' : hasReadKey ? 'next' : 'idle'

  usePublishPageContext({
    route: '/mcp',
    title: tabbedPageTitle('Editor agents', activeMeta.label, activeMeta.id === MCP_PAGE_TABS[0].id),
    filters: { tab: activeTab, catalog: catalogTab, project_id: activeProjectId ?? undefined },
    criticalCount: stats.neverConnectedCount + (stats.endpointMismatch ? 1 : 0),
  })

  const tabOptions = useMemo(
    () => [
      { id: 'overview' as const, label: copy?.tabLabels?.overview ?? 'Overview' },
      { id: 'setup' as const, label: copy?.tabLabels?.setup ?? 'Setup' },
      { id: 'catalog' as const, label: copy?.tabLabels?.catalog ?? 'Catalog', count: stats.toolCount },
      { id: 'examples' as const, label: copy?.tabLabels?.examples ?? 'Examples' },
    ],
    [copy?.tabLabels, stats.toolCount],
  )

  const catalogOptions = useMemo(
    () => [
      // No count here: the Catalog tab already carries it (round-3 review 2026-11-19).
      { id: 'tools' as const, label: 'Tools' },
      { id: 'resources' as const, label: 'Resources', count: stats.resourceCount },
      { id: 'prompts' as const, label: 'Prompts', count: stats.promptCount },
    ],
    [stats.toolCount, stats.resourceCount, stats.promptCount],
  )

  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-mcp">
        <PageHeaderBar
          title={copy?.title ?? 'Editor agents'}

          helpTitle={copy?.help?.title ?? 'About editor agents'}
          helpWhatIsIt={
            copy?.help?.whatIsIt ??
            "The coding agent in your editor can read your bugs and fix prompts from Mushi Mushi during a chat, so you never copy and paste ids."
          }
          helpUseCases={
            copy?.help?.useCases ?? [
              'Ask Cursor "what should I fix next?" and get an answer from your real bugs',
              'Have the agent draft a fix for a specific report in one command',
              'Query report data from inside your editor',
            ]
          }
          helpHowToUse={
            copy?.help?.howToUse ??
            '1. On Connect, pick your editor and press Connect (it makes the key). 2. Or copy the snippet on Setup. 3. Restart your editor. 4. Ask "list mushi tools".'
          }
        />

        <NextStep
          variant="inline"
          requires={['project']}
          emptyTitle="Select a project"
          emptyDescription="MCP keys and snippets are scoped to the active project in the header."
        />
      </div>
    )
  }

  if (loading) return <PanelSkeleton rows={5} label="Loading MCP setup" />
  if (error) {
    return (
      <PageLoadError error={error} resource="MCP setup" onRetry={reloadAll} />
    )
  }

  const bannerSeverity: 'ok' | 'warn' | 'danger' | 'brand' | 'info' | 'neutral' =
    stats.topPriority === 'endpoint_mismatch' || stats.topPriority === 'never_connected'
      ? 'warn'
      : stats.topPriority === 'healthy'
        ? 'ok'
        : stats.topPriority === 'report_only_keys' || stats.topPriority === 'no_mcp_key'
          ? 'brand'
          : 'neutral'

  const headerBadge =
    stats.topPriority === 'healthy'
      ? 'CONNECTED'
      : stats.topPriority === 'quiet'
        ? 'NOT RECENT'
        : stats.topPriority === 'endpoint_mismatch'
          ? 'WRONG SERVER'
          : stats.topPriority === 'never_connected'
            ? 'NOT USED YET'
            : stats.topPriority === 'report_only_keys'
              ? 'APP KEYS ONLY'
              : stats.topPriority === 'no_mcp_key'
                ? 'NO EDITOR KEY'
                : 'SETUP'

  return (
    <div className="space-y-4" data-testid="mushi-page-mcp">
      <PageHeaderBar
        title={copy?.title ?? 'Editor agents'}
        projectScope={displayName}

        helpTitle={copy?.help?.title ?? 'About editor agents'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          "The coding agent in your editor can read your bugs and fix prompts from Mushi Mushi during a chat, so you never copy and paste ids."
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Ask Cursor "what should I fix next?" and get an answer from your real bugs',
            'Have the agent draft a fix for a specific report in one command',
            'Query report data from inside your editor',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          '1. On Connect, pick your editor and press Connect (it makes the key). 2. Or copy the snippet on Setup. 3. Restart your editor. 4. Ask "list mushi tools".'
        }
      >
        {!ux.hideOverviewChrome && (
          <>
            <Badge
              className={
                bannerSeverity === 'ok'
                  ? CHIP_TONE.ok
                  : bannerSeverity === 'warn'
                    ? CHIP_TONE.warn
                    : bannerSeverity === 'brand'
                      ? CHIP_TONE.neutral
                      : CHIP_TONE.neutral
              }
            >
              {headerBadge}
            </Badge>
            <FreshnessPill at={lastFetchedAt} isValidating={isValidating} />
          </>
        )}
        <Btn size="sm" variant="ghost" onClick={reloadAll} loading={isValidating}>
          Refresh
        </Btn>
        {/* /connect mints a key and installs it in the editor in one click. */}
        <Btn size="sm" variant="primary" to="/connect" data-testid="mcp-connect-editor-link">
          Connect an editor
        </Btn>
      </PageHeaderBar>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            children: (
              <McpStatusBanner
                stats={stats}
                onTab={setTab}
                plainBanner={ux.plainBanner}
                accountKey={accountKey}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: !ux.hideMcpSnapshot,
            children: (
              <McpSnapshotStrip
                stats={stats}
                statsFetchedAt={lastFetchedAt}
                statsValidating={isValidating}
                statLabels={copy?.statLabels}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show: stats.topPriority !== 'healthy',
            children: <McpConnectGuide topPriority={stats.topPriority} toolCount={stats.toolCount} coreToolCount={stats.coreToolCount} />,
          },
        ]}
      />

      {!ux.hideTabs && (
      <SegmentedControl appearance="tabs"
        value={activeTab}
        onChange={setTab}
        options={tabOptions}
        ariaLabel="MCP sections"
        size="sm"
      />
      )}

      {activeTab === 'overview' && (
        <McpOverviewPanel
          stats={stats}
          keys={projectsQuery.data ? (activeProject?.api_keys ?? []) : null}
          onOpenExamples={() => setTab('examples')}
          onOpenSetup={() => setTab('setup')}
          hideEmptyEditors={!ux.hideMcpSnapshot}
          keyMixShown={stats.topPriority === 'report_only_keys'}
        />
      )}

      {activeTab !== 'overview' && (
      <Section title={activeTab === 'setup' ? 'Agent setup' : activeTab === 'catalog' ? 'Tool catalog' : 'Agent examples'}>
        {ux.hideMcpSnapshot && (
        <ContainedBlock tone="muted" className="mb-4">
          <p className="text-2xs leading-relaxed text-fg-muted">{activeMeta.description}</p>
        </ContainedBlock>
        )}

        {activeTab === 'setup' && (
          <McpSetupPanel
            stats={stats}
            activeProjectId={activeProjectId}
            displayName={displayName}
            projects={projectsQuery.data?.projects}
            hasReadKey={hasReadKey}
            hasWriteKey={hasWriteKey}
            accountKeyLabel={accountKey ? (accountKey.label ?? '') : null}
            step1Tone={step1Tone}
            step2Tone={step2Tone}
            step3Tone={step3Tone}
            snippetMode={snippetMode}
            onSnippetModeChange={setSnippetMode}
            copied={copied}
            snippet={snippet}
            projectIdNote={projectIdNote}
            syntaxCheck={syntaxCheck}
            testingConnection={testingConnection}
            connectionTestResult={connectionTestResult}
            onTestConnection={() => void testMcpConnection()}
            monorepoNote={monorepoNote}
            onMonorepoNoteChange={setMonorepoNote}
            monoWarnings={monoWarnings}
            onMonoWarningsChange={setMonoWarnings}
            detectOpen={detectOpen}
            onDetectOpenChange={setDetectOpen}
            detectText={detectText}
            onDetectTextChange={setDetectText}
            mintingKey={mintingKey}
            revealedMcpKey={revealedMcpKey}
            onDismissRevealedKey={() => setRevealedMcpKey(null)}
            onMintMcpReadKey={() => void mintMcpReadKey()}
            mcpJsonDraft={mcpJsonDraft}
            onMcpJsonDraftChange={setMcpJsonDraft}
            onCopySnippet={(payload, label) => void copySnippet(payload, label)}
            onLoadGeneratedSnippet={() =>
              setMcpJsonDraft(snippetMode === 'env' ? buildCursorJson(projectId, displayName, snippetOpts) : snippet)
            }
          />
        )}

        {activeTab === 'catalog' && (
          <McpCatalogPanel
            catalogTab={catalogTab}
            catalogOptions={catalogOptions}
            onCatalogTab={setCatalogTab}
            toolCount={stats.toolCount}
            coreToolCount={stats.coreToolCount}
          />
        )}

        {activeTab === 'examples' && <McpExamplesPanel />}
      </Section>
      )}
    </div>
  )
}

