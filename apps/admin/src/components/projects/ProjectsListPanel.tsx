/**
 * "Your apps" tab body for Manage apps — folder rail + detail panel.
 * 2026-11-18 round 2: one card (the rail + panel box), not a Section card around it; flat
 * strips inside the panel instead of boxes in boxes; labelled toolbar; no slug pill repeating
 * the name; rows that would be empty are not drawn; the install guide is collapsed for an app
 * whose SDK is up to date; nothing can push the page sideways at 390.
 */

import { useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  Card,
  Btn,
  EmptyState,
  Badge,
} from '../ui'
import {
  InlineProof,
  SignalChip,
} from '../report-detail/ReportSurface'
import { MigrationsInProgressCard } from '../migrations/MigrationsInProgressCard'
import { ProjectFolderTabRail } from './ProjectFolderTabRail'
import { ProjectBottleneckCard } from './ProjectBottleneckCard'
import { ProjectStoreName } from './ProjectStoreName'
import { RevealedKeyCard } from '../RevealedKeyCard'
import { SdkInstallCard } from '../SdkInstallCard'
import { appKeysAnchorId, clientSnippetKey } from '../../lib/projectKeys'
import { AssistantConfigCard } from '../AssistantConfigCard'
import { IdentitySecretCard } from '../IdentitySecretCard'
import { SdkHealthSummary } from '../SdkHealthSummary'
import { ConfigHelp } from '../ConfigHelp'
import { SdkVersionBadge } from '../SdkVersionBadge'
import { SdkUpgradeCTA } from '../SdkUpgradeCTA'
import { VerifySetupPanel } from '../VerifySetupPanel'
import { ProjectFavicon } from '../ProjectFavicon'
import { FAVICON_SHARED_HOSTS, sdkOriginFromApiKeys } from '../../lib/resolveProjectDomain'
import { plainIndexError } from '../../lib/githubAccess'
import { repoFullName } from '../../lib/githubConnect'
import { pluralize, consoleDate } from '../../lib/format'
import { useToast } from '../../lib/toast'
import { HeroPlugIntegration } from '../illustrations/HeroIllustrations'
import {
  IconCheck,
  IconClose,
  IconTrash,
  IconGit,
  IconExternalLink,
  IconStorage,
  IconReports,
  IconIntegrations,
  IconSettings,
  IconKey,
  IconCopy,
  IconExplore,
  IconClock,
  IconUser,
  IconGauge,
  IconTerminal,
} from '../icons'
import {
  canDeleteProject,
  canManageProject,
  LINK_CHIP_CLASS,
  relativeTime,
  scopeBadgeTone,
  SCOPE_PRESETS,
  shortRepoLabel,
  indexHealth,
  INDEX_HEALTH_LABEL,
  INDEX_HEALTH_CHIP_TONE,
  indexCoverageText,
  lastIndexSweepAt,
  trendLabel,
  installGuideOpenByDefault,
  type Project,
  type ScopePresetId,
} from './project-models'
import { OpsKeyRow } from '../ops/OpsKeyRow'
import { KeyActionScopes, isAgentKey } from './KeyActionScopes'
import { McpConnectedApps } from '../mcp/McpConnectedApps'
import { MoreActionsMenu } from '../signal/MoreActionsMenu'

export interface ProjectsListPanelProps {
  projects: Project[]
  activeProjectId: string | null
  selectedProject: Project | null
  adminHost: string | null
  busyProject: string | null
  revealedKeys: Record<string, { key: string; scopes: string[] }>
  sdkOpenOverride: Record<string, boolean>
  keyScopePreset: Record<string, ScopePresetId>
  /** Preset shown when the user has not picked one for a row (deep-linkable via ?keyScope=). */
  defaultKeyScopePreset?: ScopePresetId
  renamingId: string | null
  renameDraft: string
  renamingProject: boolean
  pendingRevokeIds: Set<string>
  onGoToCreateTab: () => void
  onSelectProject: (projectId: string, name: string) => void
  onStartRename: (project: Project) => void
  onCancelRename: () => void
  onRenameDraftChange: (value: string) => void
  onSubmitRename: (projectId: string) => void
  onSendTestReport: (projectId: string, name: string) => void
  onGenerateKey: (projectId: string) => void
  onKeyScopePresetChange: (projectId: string, preset: ScopePresetId) => void
  onDismissRevealedKey: (projectId: string) => void
  onSdkOpenOverrideChange: (projectId: string, open: boolean) => void
  onRequestDelete: (project: Project) => void
  onRequestRevokeKey: (projectId: string, keyId: string, keyPrefix: string) => void
  onReload: () => void
}

export function ProjectsListPanel({
  projects,
  activeProjectId,
  selectedProject,
  adminHost,
  busyProject,
  revealedKeys,
  sdkOpenOverride,
  keyScopePreset,
  defaultKeyScopePreset = 'sdk',
  renamingId,
  renameDraft,
  renamingProject,
  pendingRevokeIds,
  onGoToCreateTab,
  onSelectProject,
  onStartRename,
  onCancelRename,
  onRenameDraftChange,
  onSubmitRename,
  onSendTestReport,
  onGenerateKey,
  onKeyScopePresetChange,
  onDismissRevealedKey,
  onSdkOpenOverrideChange,
  onRequestDelete,
  onRequestRevokeKey,
  onReload,
}: ProjectsListPanelProps) {
  const navigate = useNavigate()
  const location = useLocation()
  return (
  <section aria-label="Your apps" className="flex min-w-0 max-w-full flex-col gap-3 overflow-x-clip" data-testid="projects-list">
    {activeProjectId && (
      <MigrationsInProgressCard
        projectId={activeProjectId}
        title="Migrations in this app"
      />
    )}

    {projects.length === 0 ? (
      <EmptyState
        icon={<HeroPlugIntegration />}
        title="No apps yet"
        description="Open the New app tab to add your first app — you'll get an API key for the SDK or REST endpoint."
        action={
          <Btn kind="open" glyph="none" size="sm" onClick={() => onGoToCreateTab()}>
            New app
          </Btn>
        }
      />
    ) : (
      // The one card on this tab. `min-w-0` + clip: the phone rail scrolls inside itself, never the page.
      <div className="flex min-h-0 min-w-0 max-w-full flex-col overflow-x-clip rounded-md border border-edge-subtle bg-surface-raised lg:flex-row lg:items-start">
        <ProjectFolderTabRail
          projects={projects}
          activeId={selectedProject?.id ?? null}
          onSelect={onSelectProject}
        />
        <div
          className="min-w-0 max-w-full flex-1 border-t border-edge-subtle lg:border-t-0 lg:border-l"
          role="tabpanel"
          aria-label={selectedProject ? `Details for ${selectedProject.name}` : 'App details'}
        >
          {selectedProject && (() => {
      const project = selectedProject
      const isBusy = busyProject === project.id
      const revealed = revealedKeys[project.id]
      return (
        <Card key={project.id} className="overflow-hidden rounded-none border-0 p-0 shadow-none lg:min-h-full">
          {/* The name on its own row, the actions under it: beside the toolbar it wrapped mid-word
              ("kensaur / .us") at 1440 (round 3). */}
          <div className="flex flex-col gap-2 border-b border-edge-subtle bg-surface-raised px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                {renamingId === project.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void onSubmitRename(project.id)
                    }}
                    className="flex items-center gap-1.5"
                  >
                    {/* Native <input> instead of the labelled <Input>
                        primitive because we're editing inline next
                        to the project header — a labelled field
                        would shove the row's metadata down a line
                        and break the scannable card silhouette. */}
                    <input
                      autoFocus
                      type="text"
                      value={renameDraft}
                      maxLength={120}
                      onChange={(e) => onRenameDraftChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          onCancelRename()
                        }
                      }}
                      disabled={renamingProject}
                      aria-label={`Rename ${project.name}`}
                      className="rounded-sm border border-edge bg-surface-root px-2 py-1 text-sm text-fg placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:opacity-60"
                    />
                    <Btn kind="save" glyph="none"
                      type="submit"
                      size="sm"
                      disabled={
                        renamingProject ||
                        !renameDraft.trim() ||
                        renameDraft.trim() === project.name
                      }
                      loading={renamingProject}
                      aria-label="Save project name"
                      title="Save project name"
                      className="px-2"
                    >
                      <IconCheck />
                    </Btn>
                    <Btn kind="quiet"
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={onCancelRename}
                      disabled={renamingProject}
                      aria-label="Cancel rename"
                      title="Cancel"
                      className="px-2"
                    >
                      <IconClose />
                    </Btn>
                  </form>
                ) : (
                  <div className="flex items-center gap-2 min-w-0">
                    <ProjectFavicon
                      project_id={project.id}
                      project_name={project.name}
                      project_slug={project.slug}
                      sdk_origin={sdkOriginFromApiKeys(project.api_keys)}
                      repo_url={project.primary_repo?.repo_url ?? null}
                      icon_url={project.icon_url ?? null}
                      shared_hosts={FAVICON_SHARED_HOSTS}
                      size={16}
                    />
                    <h3 className="min-w-0 text-base font-semibold wrap-break-word text-fg" title={`Slug: ${project.slug}`}>
                      {project.name}
                    </h3>
                  </div>
                )}
                <span className="inline-flex items-center gap-1">
                  <span title="Reports, Fixes, Dashboard, and other pages are filtered to this project.">
                    <SignalChip tone="brand" className="normal-case tracking-normal">
                      Active
                    </SignalChip>
                  </span>
                  <ConfigHelp helpId="projects.active_project" />
                </span>
                {/* No "Auto-fix stopped on N reports" chip here: the same sentence heads the
                    callout just below, with its one button (owner, 2026-12-04). */}
              </div>
              {/* The store's name for this app, with "Use <name>" and "Follow the store name" (ADR 0126). */}
              {renamingId !== project.id && <ProjectStoreName project={project} onChanged={onReload} />}
            </div>
            {/* One main action (open this app's bugs), Settings beside it, the rest under More: seven
                controls and a select wrapped to four rows at 390 (owner, 2026-12-04). */}
            <div className="flex flex-wrap items-center gap-1.5" data-testid={`project-toolbar-${project.id}`}>
              <Btn kind="open"
                to={`/reports?project=${project.id}`}
                size="sm"
                leadingIcon={<IconReports />}
                aria-label={`Open bugs for ${project.name}`}
              >
                Open bugs
              </Btn>
              <Link to={`/settings?project=${project.id}`} className={LINK_CHIP_CLASS} aria-label={`Settings for ${project.name}`}>
                <IconSettings />
                Settings
              </Link>
              <MoreActionsMenu
                label={project.name}
                testId={`project-more-${project.id}`}
                actions={[
                  {
                    key: 'integrations',
                    label: 'Integrations',
                    onSelect: () => navigate(`/integrations/config?project=${project.id}`),
                  },
                  {
                    key: 'test-report',
                    label: 'Send a test report',
                    title: 'Sends one report through the API. It does not mark the SDK as installed.',
                    disabled: isBusy,
                    onSelect: () => onSendTestReport(project.id, project.name),
                    testId: `send-test-report-${project.id}`,
                  },
                  ...(canDeleteProject(project) && renamingId !== project.id
                    ? [{
                        key: 'rename',
                        label: 'Rename',
                        title: "Doesn't change the slug or any URLs.",
                        disabled: isBusy || renamingProject,
                        onSelect: () => onStartRename(project),
                      }]
                    : []),
                  // Destructive last. Owners and admins only; the server answers 403 to anyone else.
                  ...(canDeleteProject(project)
                    ? [{
                        key: 'delete',
                        label: 'Delete app',
                        title: `Delete ${project.name} and every report, key, and integration tied to it. You'll get an Undo window.`,
                        disabled: isBusy,
                        danger: true,
                        onSelect: () => onRequestDelete(project),
                        testId: `delete-project-${project.id}`,
                      }]
                    : []),
                ]}
              />
            </div>
          </div>

          <div className="space-y-3 px-3 pb-3">
            <ProjectMetricsRail project={project} />
            <ProjectContextRail project={project} />
            {project.pdca_bottleneck && project.pdca_bottleneck_label && (
              <ProjectBottleneckCard
                projectId={project.id}
                stage={project.pdca_bottleneck}
                label={project.pdca_bottleneck_label}
                count={project.pdca_bottleneck_count}
                failedFixesPreview={project.failed_fixes_preview}
              />
            )}
          </div>

          {revealed && (
            <div className="px-3 pb-3">
              <RevealedKeyCard
                projectId={project.id}
                projectName={project.name}
                projectSlug={project.slug}
                apiKey={revealed.key}
                scopes={revealed.scopes}
                onDismiss={() =>
                  onDismissRevealedKey(project.id)
                }
              />
            </div>
          )}

          {/* SDK CONNECTIVITY HEALTH — primary diagnostic surface for
              "I generated a key 4 days ago, why am I seeing 0 reports?"
              Renders only when at least one key exists, since pre-key
              state already has the "Generate key" CTA above; before
              that the card would just say "no key" and double up. */}
          {project.api_keys.length > 0 && (
            <div className="px-3 pb-3 space-y-3">
              <SdkHealthSummary
                projectId={project.id}
                projectName={project.name}
                projectSlug={project.slug}
                apiKeys={project.api_keys}
                lastReportAt={project.last_report_at}
                adminHost={adminHost}
                reportCount={project.report_count}
                compact
                      onTestReportSent={onReload}
              />
              {project.sdk_status && project.sdk_version && (
                <SdkUpgradeCTA
                  status={project.sdk_status}
                  package_={project.sdk_package ?? null}
                  observedVersion={project.sdk_version}
                  latestVersion={project.sdk_latest_version ?? null}
                  stackLabel={project.slug}
                  compact
                  projectId={project.primary_repo ? project.id : null}
                />
              )}
              <VerifySetupPanel
                projectId={project.id}
                projectName={project.name}
                adminHost={adminHost}
                compact
                embedded
              />
            </div>
          )}

          {/* The app server's key for the Ops hub (/ops): payments, releases and alerts. */}
          {canManageProject(project) && <OpsKeyRow projectId={project.id} projectName={project.name} />}

          {/* Your editors and AI apps that reach this app, one Remove each; nothing when there are none. */}
          <McpConnectedApps projectId={project.id} onRemoved={onReload} />

          {/* Making a key lives with the keys, not in the header toolbar (2026-12-04). The id is the
              #mint-key-<id> deep link target (MCP banner, next steps). */}
          {canManageProject(project) && (
            <div className="mx-3 mb-2 flex flex-wrap items-center gap-2 border-t border-edge-subtle pt-2">
              <span className="text-2xs font-medium text-fg-secondary">New key</span>
              <div id={`mint-key-${project.id}`} className="flex scroll-mt-chrome items-center gap-1" data-testid={`mint-key-${project.id}`}>
                <label htmlFor={`key-scope-${project.id}`} className="sr-only">
                  Key type to make for {project.name}
                </label>
                <ConfigHelp helpId="projects.api_key_scope" />
                <select
                  id={`key-scope-${project.id}`}
                  data-testid={`key-scope-${project.id}`}
                  className="text-2xs bg-surface-raised border border-edge rounded-sm px-2 py-1 text-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
                  value={keyScopePreset[project.id] ?? defaultKeyScopePreset}
                  onChange={(e) =>
                    onKeyScopePresetChange(project.id, e.target.value as ScopePresetId)
                  }
                  disabled={isBusy}
                  title={
                    SCOPE_PRESETS.find((p) => p.id === (keyScopePreset[project.id] ?? defaultKeyScopePreset))
                      ?.hint
                  }
                >
                  {SCOPE_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
                <Btn kind="save" glyph="key"
                  variant="ghost"
                  size="sm"
                  onClick={() => onGenerateKey(project.id)}
                  disabled={isBusy}
                  loading={isBusy}
                  data-testid={`generate-key-${project.id}`}
                  aria-label={`Generate API key for ${project.name}`}
                  leadingIcon={<IconKey />}
                  className="whitespace-nowrap"
                >
                  Make key
                </Btn>
              </div>
            </div>
          )}

          {project.api_keys.length > 0 && (() => {
            // Hide keys that are mid-revoke (in their undo window) so
            // the row reads as if the action already succeeded. The
            // active count likewise drops by the number of pending
            // revokes — otherwise the disclosure header lies about
            // how many keys are live.
            const visibleKeys = project.api_keys.filter(
              (k) => !pendingRevokeIds.has(`${project.id}:${k.id}`),
            )
            if (visibleKeys.length === 0) return null
            const visibleActiveCount = visibleKeys.filter(
              (k) => !k.revoked,
            ).length
            // Home's "All N keys →" lands here, open (walk r8 #18).
            const keysId = appKeysAnchorId(project.id)
            return (
              <details
                id={keysId}
                open={location.hash === `#${keysId}` || undefined}
                className={`mx-3 mb-3 mt-0 scroll-mt-chrome pt-2 ${canManageProject(project) ? '' : 'border-t border-edge-subtle'}`}
              >
                <summary className="cursor-pointer select-none list-none">
                  <span title={`${visibleKeys.length} keys · ${visibleActiveCount} active`}>
                    <SignalChip tone="neutral" className="hover:text-fg">
                      Keys ({visibleActiveCount})
                    </SignalChip>
                  </span>
                </summary>
                <div className="mt-2 space-y-1">
                  {visibleKeys.map((key) => (
                    <div key={key.id} className="flex flex-col gap-1">
                    <div
                      className="flex items-center justify-between text-2xs gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        <SignalChip
                          tone={key.revoked ? 'neutral' : 'brand'}
                          className={key.revoked ? 'line-through opacity-60' : ''}
                        >
                          <code>{key.key_prefix}…</code>
                        </SignalChip>
                        {(key.scopes ?? []).map((s) => (
                          <Badge key={s} className={scopeBadgeTone(s)}>
                            {s}
                          </Badge>
                        ))}
                        <InlineProof className="border-0 bg-transparent px-0 py-0 text-2xs">
                          created {relativeTime(key.created_at)}
                        </InlineProof>
                        {key.revoked && (
                          <Badge>revoked</Badge>
                        )}
                      </div>
                      {!key.revoked && canManageProject(project) && (
                        <Btn kind="destructive" glyph="none"
                          variant="ghost"
                          size="sm"
                          onClick={() => onRequestRevokeKey(project.id, key.id, key.key_prefix)}
                          aria-label={`Revoke key ${key.key_prefix}`}
                          title={`Revoke key starting with ${key.key_prefix}…. You'll get an Undo window.`}
                          className="px-2"
                        >
                          <IconTrash />
                        </Btn>
                      )}
                    </div>
                    {/* ADR 0088: merging and starting fixes are separate from mcp:write; each request waits for a person. */}
                    {!key.revoked && canManageProject(project) && isAgentKey(key.scopes ?? []) && (
                      <KeyActionScopes
                        projectId={project.id}
                        keyId={key.id}
                        keyPrefix={key.key_prefix}
                        scopes={key.scopes ?? []}
                      />
                    )}
                    </div>
                  ))}
                </div>
              </details>
            )
          })()}

          {/* Per-project SDK CONFIGURATOR + install snippet. Stays
              collapsed by default so the row remains scannable when
              the user is just managing keys, but the disclosure
              header is now full-width with an icon + descriptive
              sub-line so the eye actually catches it (the previous
              tiny "SDK install snippet" link looked identical to
              the keys row above and was getting missed). */}
          {/* SDK configurator defaults open in the folder-tab panel.
              Override map clears when activeProjectId changes so tab
              switches reset manual collapse state. */}
          <details
            className="mt-3 border-t border-edge-subtle px-3 pt-3 group"
            data-testid={`sdk-configurator-${project.id}`}
            open={sdkOpenOverride[project.id] ?? installGuideOpenByDefault(project)}
            onToggle={(e) => {
              const nextOpen = (e.currentTarget as HTMLDetailsElement).open
              onSdkOpenOverrideChange(project.id, nextOpen)
            }}
          >
            <summary className="cursor-pointer select-none list-none flex items-center justify-between gap-2 px-2 py-1.5 -mx-2 rounded-sm hover:bg-surface-overlay transition-opacity">
              <div className="flex items-center gap-2 min-w-0">
                <span aria-hidden="true" className="text-fg-muted text-xs">
                  {'\u{1F41B}'}
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-medium text-fg">
                    Preview, configure & install the SDK widget
                  </div>
                  <p className="text-xs text-fg-muted">
                    Preview it live, pick a corner and theme, and copy a snippet that updates as you go.
                  </p>
                </div>
              </div>
              <span
                aria-hidden="true"
                className="text-2xs text-fg-faint group-open:rotate-90 motion-safe:transition-transform"
              >
                ›
              </span>
            </summary>
            {!canManageProject(project) ? (
              <p className="mt-3 rounded-sm border border-edge-subtle bg-surface-raised px-3 py-2 text-xs text-fg-muted" data-testid={`sdk-config-locked-${project.id}`}>
                Only project owners and admins can change SDK settings, keys, the assistant or signed identity for{' '}
                <span className="font-medium text-fg-secondary">{project.name}</span>. Ask an owner or admin of this
                project to make changes or to give you the admin role.
              </p>
            ) : (
            <div className="mt-3">
              {/* Pass `revealed?.key` so the snippet shows the real,
                  just-minted plaintext key instead of the `mushi_xxx`
                  placeholder. `revealed` is the same value the
                  RevealedKeyCard above uses, so the user can copy the
                  snippet without manually replacing a placeholder
                  whose actual value is sitting on screen literally
                  inches above. Once the user dismisses the reveal
                  (or reloads), `revealed` becomes undefined and the
                  card cleanly falls back to the placeholder — which
                  is what we want, since we don't persist plaintext.
                  Only a report:write key: an MCP key revealed above must
                  never land in client code (clientSnippetKey). */}
              <SdkInstallCard
                projectId={project.id}
                projectSlug={project.slug}
                apiKey={clientSnippetKey(revealed?.key, revealed?.scopes)}
                compact
                embedded
              />
              <div className="mt-4 border-t border-edge-subtle pt-4">
                <AssistantConfigCard projectId={project.id} />
              </div>
              <div className="mt-4 border-t border-edge-subtle pt-4">
                <IdentitySecretCard projectId={project.id} />
              </div>
            </div>
            )}
          </details>
        </Card>
      )
    })()}
        </div>
      </div>
    )}
  </section>
  )
}

type MetricTone = 'reports' | 'keys' | 'members' | 'activity' | 'created' | 'sdk'

// Plain figures (2026-11-18 round 2): an amber key count or a green "8h ago" read as a warning
// and a pass. Colour is for state; these are counts and times.
const NEUTRAL_METRIC = { icon: 'bg-surface-overlay text-fg-muted', value: 'text-fg' }
const METRIC_TONE: Record<MetricTone, { icon: string; value: string }> = {
  reports: NEUTRAL_METRIC,
  keys: NEUTRAL_METRIC,
  members: NEUTRAL_METRIC,
  activity: NEUTRAL_METRIC,
  created: NEUTRAL_METRIC,
  sdk: NEUTRAL_METRIC,
}

/** Compact KPI strip — one row of plain figures, dividers between tiles. */
function ProjectMetricsRail({ project }: { project: Project }) {
  const hasSdk = project.sdk_status && project.sdk_status !== 'unknown'

  return (
    <div className="-mx-3 overflow-hidden border-b border-edge-subtle">
      <div
        className={`grid grid-cols-2 gap-px bg-edge-subtle sm:grid-cols-3 ${
          hasSdk ? 'lg:grid-cols-5' : 'lg:grid-cols-4'
        }`}
      >
        <MetricTile
          tone="reports"
          icon={<IconReports className="h-3.5 w-3.5" />}
          label="Reports"
          value={project.report_count.toLocaleString()}
        />
        {/* No Keys tile: the keys are listed once, under "Keys (N)" below (round 3). */}
        <MetricTile
          tone="members"
          icon={<IconUser className="h-3.5 w-3.5" />}
          label="Members"
          value={String(project.member_count)}
        />
        <MetricTile
          tone="activity"
          icon={<IconClock className="h-3.5 w-3.5" />}
          label="Last report"
          value={relativeTime(project.last_report_at)}
          title={project.last_report_at ? consoleDate(project.last_report_at, { time: true }) : 'No reports yet'}
        />
        <MetricTile
          tone="created"
          icon={<IconClock className="h-3.5 w-3.5" />}
          label="Created"
          value={consoleDate(project.created_at)}
        />
        {hasSdk && (
          <MetricTile
            tone="sdk"
            icon={<IconGauge className="h-3.5 w-3.5" />}
            label="SDK"
            value={
              <SdkVersionBadge
                status={project.sdk_status!}
                package_={project.sdk_package ?? null}
                observedVersion={project.sdk_version ?? null}
                latestVersion={project.sdk_latest_version ?? null}
                deprecationMessage={project.sdk_deprecation_message ?? null}
                compact
              />
            }
            compactValue
            // Fifth tile: spans the last row on the 2- and 3-column grids instead of leaving a grey hole.
            className="col-span-2 lg:col-span-1"
          />
        )}
      </div>
      {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
      <div className="grid grid-cols-1 gap-2 border-t border-edge-subtle bg-surface-overlay px-3 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-3">
        <span
          className="inline-flex shrink-0 items-center gap-1.5 text-2xs font-medium text-fg-muted"
          title="Paste as MUSHI_PROJECT_ID in .env.local or CI"
        >
          <IconTerminal className="h-4 w-4 text-fg-faint" />
          Project ID
        </span>
        <ProjectIdCopy projectId={project.id} />
      </div>
    </div>
  )
}

function MetricTile({
  tone,
  icon,
  label,
  value,
  hint,
  title,
  compactValue,
  className = '',
}: {
  tone: MetricTone
  icon: ReactNode
  label: string
  value: ReactNode
  hint?: string
  title?: string
  compactValue?: boolean
  className?: string
}) {
  const styles = METRIC_TONE[tone]
  return (
    <div
      className={`flex min-w-0 flex-col gap-0.5 bg-surface-raised px-3 py-2.5 ${className}`}
      title={title ?? hint}
    >
      <div className="inline-flex min-w-0 items-center gap-1.5 text-2xs font-medium text-fg-muted">
        <span className={`inline-flex shrink-0 items-center justify-center rounded p-0.5 ${styles.icon}`}>
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div
        className={
          compactValue
            ? 'mt-0.5 min-w-0'
            : `truncate text-lg font-semibold tabular-nums leading-tight ${styles.value}`
        }
      >
        {value}
      </div>
    </div>
  )
}

/**
 * Per-project context rail — repo, index, trend, severity, and integrations
 * in one horizontal strip inside a ContainedBlock. Icon-led items use the
 * full card width instead of a left-piled grid of gray boxes.
 */
function ProjectContextRail({ project }: { project: Project }) {
  const repo = project.primary_repo
  const repoLabel = shortRepoLabel(repo?.repo_url ?? null)
  const sev = project.severity_breakdown_30d
  const sevTotal = sev?.total ?? 0
  const planTier = (project.plan_tier ?? '').trim()
  // "free" shows no badge, so on its own it must not draw an empty Integrations row (2026-11-18 round 2).
  const paidTier = planTier && planTier.toLowerCase() !== 'free' ? planTier : ''
  const indexedFiles = project.indexed_file_count ?? 0
  const extraRepos = (project.repos?.length ?? 0) - (repo ? 1 : 0)
  const trend = project.trend_7d
  const sentryConnected = !!project.sentry_connected
  const sentryReports = project.sentry_connected_reports_30d ?? 0
  // Trend chip is meaningful when there's been any meaningful traffic
  // — we hide it for the typical "no reports yet" case rather than
  // rendering a `flat 0 vs 0` chip that adds noise without signal.
  const showTrend =
    trend && (trend.last7d > 0 || trend.prev7d > 0) && trend.direction !== 'flat'

  const hasAnything =
    !!repo ||
    indexedFiles > 0 ||
    sevTotal > 0 ||
    paidTier.length > 0 ||
    showTrend ||
    sentryConnected
  if (!hasAnything) return null

  const health = repo ? indexHealth(repo) : null
  const indexHint = (() => {
    if (!repo) return undefined
    const lastIso = lastIndexSweepAt(repo)
    const attemptIso = repo.last_index_attempt_at
    if (health === 'failed') {
      const trimmed = repo.last_index_error ? plainIndexError(repo.last_index_error, repoFullName(repo.repo_url)).text.slice(0, 220) : ''
      return `Last index attempt failed${attemptIso ? ` (${relativeTime(attemptIso)})` : ''}.${
        trimmed ? `\n\n${trimmed}` : ''
      }`
    }
    if (health === 'off') return 'Indexing is disabled for this repo. Enable it in Settings to power codebase-aware triage and fix suggestions.'
    if (health === 'never') return 'Repo connected but no successful index pass yet. The first index runs in the background.'
    if (health === 'stale') return `Last successful index ${relativeTime(lastIso)}. Codebase-aware features may be using stale context.`
    if (health === 'partial') {
      const of = indexCoverageText(repo)
      if (repo.index_coverage_state === 'capped') {
        return `Indexed ${of ?? 'part of the repo'}: the plan's file limit is reached. Diagnoses only see indexed files.`
      }
      if (repo.index_coverage_state === 'stalled') {
        return `Indexed ${of ?? 'part of the repo'}; the last sweep (${relativeTime(lastIso)}) added no file.${
          repo.last_index_error ? `\n\n${plainIndexError(repo.last_index_error, repoFullName(repo.repo_url)).text.slice(0, 220)}` : ''
        }`
      }
      return `Indexed ${of ?? 'part of the repo'} so far (${relativeTime(lastIso)}); the hourly sweep adds more.`
    }
    return `Indexed ${relativeTime(lastIso)}.`
  })()

  return (
    <div className="-mx-3 overflow-hidden border-b border-edge-subtle text-xs">
      {repo && repoLabel && (
        <ContextDetailRow label="Repository" icon={<IconGit className="h-4 w-4" />}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              {repo.repo_url ? (
                <a
                  href={repo.repo_url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="truncate text-sm font-medium text-fg hover:underline"
                  title={`Open ${repoLabel} on GitHub`}
                >
                  {repoLabel}
                </a>
              ) : (
                <span className="truncate text-sm font-medium text-fg">{repoLabel}</span>
              )}
              {repo.repo_url && <IconExternalLink className="h-3.5 w-3.5 shrink-0 text-fg-faint" />}
            </span>
            {repo.default_branch && (
              <>
                <ContextDivider />
                {/* A branch name is case-sensitive: never upper-cased ("MASTER"). */}
                <span className="text-2xs text-fg-muted" title="Default branch">
                  <code>{repo.default_branch}</code>
                </span>
              </>
            )}
            {health && (
              <>
                <ContextDivider />
                <span
                  title={
                    health === 'ok' && lastIndexSweepAt(repo)
                      ? `${indexHint ?? ''} · ${relativeTime(lastIndexSweepAt(repo))}`
                      : indexHint
                  }
                >
                  <SignalChip tone={INDEX_HEALTH_CHIP_TONE[health]}>
                    {INDEX_HEALTH_LABEL[health]}
                  </SignalChip>
                </span>
              </>
            )}
            {extraRepos > 0 && (
              <>
                <ContextDivider />
                <span className="shrink-0 text-fg-muted">
                  +{extraRepos} {extraRepos === 1 ? 'repo' : 'repos'}
                </span>
              </>
            )}
            {repo.github_app_connected && (
              <>
                <ContextDivider />
                <SignalChip tone="info">GitHub</SignalChip>
              </>
            )}
          </div>
        </ContextDetailRow>
      )}

      {indexedFiles > 0 && (
        <ContextDetailRow label="Code index" icon={<IconStorage className="h-4 w-4" />}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <span title={`${indexedFiles.toLocaleString()} indexed source files`}>
              <span className="text-sm font-medium tabular-nums text-fg">{indexedFiles.toLocaleString()}</span>{' '}
              <span className="text-fg-secondary">{pluralize(indexedFiles, 'file')}</span>
            </span>
            <ContextDivider />
            <Link
              to={`/explore?project=${project.id}`}
              className="inline-flex items-center gap-1 rounded-sm border border-edge-subtle bg-surface-overlay px-2 py-0.5 text-2xs text-fg-secondary transition-opacity hover:border-edge hover:bg-surface-raised hover:text-fg"
              title="Open codebase atlas"
              onClick={(e) => e.stopPropagation()}
            >
              <IconExplore className="h-3 w-3" />
              Explore
            </Link>
          </div>
        </ContextDetailRow>
      )}

      {showTrend && trend && (
        <ContextDetailRow label="7-day trend" icon={<IconGauge className="h-4 w-4" />}>
          {/* A count moving is not a failure or a pass: neutral, and labelled. */}
          <span className="tabular-nums text-fg" title={`${trend.last7d} reports in the last 7 days vs ${trend.prev7d} the week before`}>
            {trendLabel(trend)}
          </span>
        </ContextDetailRow>
      )}

      {sevTotal > 0 && sev && (
        <ContextDetailRow label="Last 30 days" icon={<IconReports className="h-4 w-4" />}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {sev.critical > 0 && (
              <span title={`${sev.critical} critical reports (30d)`}>
                <SignalChip tone="danger">Crit {sev.critical}</SignalChip>
              </span>
            )}
            {sev.major > 0 && (
              <span title={`${sev.major} major reports (30d)`}>
                <SignalChip tone="warn">Major {sev.major}</SignalChip>
              </span>
            )}
            {sev.minor > 0 && (
              <span title={`${sev.minor} minor reports (30d)`}>
                <SignalChip tone="info">Minor {sev.minor}</SignalChip>
              </span>
            )}
            {sev.trivial > 0 && (
              <span title={`${sev.trivial} trivial reports (30d)`}>
                <SignalChip tone="neutral">Low {sev.trivial}</SignalChip>
              </span>
            )}
            {/* Reports whose severity is none of the four buckets: counted, so the row is never empty. */}
            {(sev.other ?? 0) > 0 && (
              <span title={`${sev.other} reports (30d) with no standard severity yet`}>
                <SignalChip tone="neutral">Unrated {sev.other}</SignalChip>
              </span>
            )}
            <span className="text-2xs text-fg-muted">{sevTotal} reports</span>
          </div>
        </ContextDetailRow>
      )}

      {(paidTier || sentryConnected) && (
        <ContextDetailRow label="Integrations" icon={<IconIntegrations className="h-4 w-4" />}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {paidTier && (
              <Badge className="capitalize">
                {paidTier}
              </Badge>
            )}
            {sentryConnected && (
              <Badge className="inline-flex items-center gap-1"
                title={
                  sentryReports > 0
                    ? `${sentryReports} report${sentryReports === 1 ? '' : 's'} with Sentry trace in the last 30 days`
                    : 'Sentry SDK detected on the host app'
                }
              >
                Sentry
              </Badge>
            )}
          </div>
        </ContextDetailRow>
      )}
    </div>
  )
}

function ContextDivider() {
  return <span className="hidden h-4 w-px shrink-0 bg-edge-subtle sm:inline-block" aria-hidden />
}

function ContextDetailRow({
  label,
  icon,
  children,
}: {
  label: string
  icon: ReactNode
  children: ReactNode
}) {
  return (
    // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
    <div className="grid grid-cols-1 gap-2 border-t border-edge-subtle px-3 py-2.5 first:border-t-0 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-center sm:gap-4">
      <div className="inline-flex min-w-0 items-center gap-2 text-2xs font-semibold text-fg-muted">
        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-overlay text-fg-muted">
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div className="min-w-0 text-fg-secondary">{children}</div>
    </div>
  )
}

function ProjectIdCopy({ projectId }: { projectId: string }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(projectId)
      setCopied(true)
      toast.success('Project ID copied — paste it as MUSHI_PROJECT_ID.')
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error('Clipboard blocked — select the ID and copy manually.')
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm transition-opacity group hover:opacity-95"
      title="Copy project ID — paste as MUSHI_PROJECT_ID in .env.local or .cursor/mcp.json"
      data-testid={`project-id-chip-${projectId}`}
      aria-label={`Copy project ID: ${projectId}`}
    >
      {/* Neutral, not the black ink pill: that read as a button (round 3). */}
      <code className="min-w-0 max-w-full cursor-pointer rounded-sm border border-edge-subtle bg-surface-root px-1.5 py-0.5 font-mono text-2xs break-all text-fg group-hover:border-edge">
        <span className="tabular-nums">{projectId}</span>
      </code>
      <span className="shrink-0 opacity-50 group-hover:opacity-100 transition-opacity" aria-hidden="true">
        {copied
          ? <IconCheck className="h-2.5 w-2.5 text-ok" />
          : <IconCopy className="h-2.5 w-2.5 text-fg-faint" />
        }
      </span>
    </button>
  )
}
