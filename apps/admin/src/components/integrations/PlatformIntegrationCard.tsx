/**
 * FILE: apps/admin/src/components/integrations/PlatformIntegrationCard.tsx
 * PURPOSE: One Sentry/Langfuse/GitHub/Cursor card. Pure presentation: shows
 *          service icon, status-coded left border, last probe + sparkline,
 *          external link to the service, and the edit form. The Cursor
 *          default model uses the shared model picker. Mutations bubble
 *          up to the page via callbacks. The title shares a row with the
 *          icon buttons; status text and the description sit on a full-width
 *          row under that, so a 390px card does not squeeze them into the
 *          sliver beside the buttons.
 */

import { useEffect, useRef, useState, useCallback } from 'react'
import { Card, Btn, Badge, Input, SecretInput, RelativeTime, Tooltip, ErrorAlert, CopyButton } from '../ui'
import { ADMIN_ONLY_HINT } from '../../lib/orgPermissions'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'
import { useActiveProjectId } from '../ProjectSwitcher'
import { ConfigHelp } from '../ConfigHelp'
import { resolveValidator } from '../../lib/validators'
import { HealthSparkline } from './HealthSparkline'
import { IconPlay, IconPencil, IconExternalLink, IconAlertTriangle, IconDots } from '../icons'
import { ServiceFavicon } from './ServiceFavicon'
import { InlineProof } from '../report-detail/ReportSurface'
import { ClaudeCodeSetupPanel } from './ClaudeCodeSetupPanel'
import { SentryAutoImportToggle } from './SentryAutoImportToggle'
import { SentryImportPanel } from './SentryImportPanel'
import { SentryIntakePanel } from './SentryIntakePanel'
import { IntegrationSetupGuide } from './IntegrationSetupGuide'
import { IntegrationCredentialChips } from './IntegrationCredentialChips'
import type { FieldSource, HealthRow, PlatformDef } from './types'
import { CursorModelPicker } from '../settings/CursorModelPicker'
import { ConnectionStatus } from '../ui/ConnectionStatus'
import { connectionFromProbe, isMissingSentrySecret, sentryConnection, withAiKeysCursorKey, withSavedCursorModel, type ConnectionView } from '../../lib/integrationConnection'
import { cursorModelLabel } from '../../lib/cursorModelLabel'
import { SentrySecretMissingPanel } from './SentrySecretMissingPanel'
import { CHIP_TONE } from '../../lib/chipTone'
import { usePageData } from '../../lib/usePageData'
import { platformRequiredOk, projectStoredSecretFields, sentryProjectsFromConfig } from '../../lib/platformIntegrationForm'
import { HelpNote } from '../ui/HelpNote'

/**
 * Triggers a one-shot success-pulse signal when the latest probe transitions
 * to `ok` (so the card border briefly glows green and the user's eye is
 * pulled to the receipt). Returns a string class to drop on the wrapper.
 *
 * Implementation note: we key on the probe's `checked_at` timestamp so the
 * pulse fires every time a fresh successful probe lands — not just on the
 * first ok. Status flips from non-ok → ok also pulse, but a sustained run
 * of ok probes refreshes the visual feedback so users hammering "Test"
 * still see something happen each click.
 */
/**
 * Copyable inbound receive-URL for integrations that push INTO Mushi
 * (Sentry issue alerts / user feedback). Substitutes the active project id
 * so the user pastes a working URL, not a template.
 */
type InboundDeliveries = {
  deliveries: Array<{ outcome: string; created_at: string; error_message: string | null }>
}

function WebhookReceiveUrl({ path, latest }: { path: string; latest: InboundDeliveries['deliveries'][number] | undefined }) {
  const projectId = useActiveProjectId()
  const url = `${RESOLVED_EXTERNAL_API_URL}${path.replace('{projectId}', projectId ?? '<project-id>')}`
  return (
    <div className="mt-1.5 space-y-1 min-w-0">
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="text-2xs text-fg-faint shrink-0">Receive URL</span>
        <code className="text-2xs font-mono text-fg-secondary truncate bg-surface-hover rounded px-1.5 py-0.5 min-w-0">
          {url}
        </code>
        <CopyButton value={url} label="Copy webhook URL" />
      </div>
      <div className="text-2xs text-fg-faint pl-0.5">
        {latest ? (
          <>
            Last inbound delivery:{' '}
            <span className={latest.outcome === 'accepted' ? 'text-ok' : 'text-danger'}>
              {latest.outcome}
            </span>{' '}
            · <RelativeTime value={latest.created_at} />
          </>
        ) : (
          'No inbound deliveries yet — fire a test alert from the vendor to prove the round trip.'
        )}
      </div>
    </div>
  )
}

function useSuccessPulse(probe: HealthRow | undefined): string {
  const [pulsing, setPulsing] = useState(false)
  const lastSeenAt = useRef<string | null>(null)
  // Track whether we've completed the initial baseline read so the very first
  // render with an `ok` probe doesn't trigger a phantom celebration (the user
  // just navigated here — nothing successful just happened in front of them).
  // Subsequent renders with a different `checked_at` are real probe refreshes
  // and SHOULD pulse, including repeated Test-button clicks.
  const initialised = useRef(false)
  useEffect(() => {
    if (!probe) return
    if (probe.status !== 'ok') {
      lastSeenAt.current = probe.checked_at ?? null
      initialised.current = true
      return
    }
    const at = probe.checked_at ?? null
    if (!initialised.current) {
      lastSeenAt.current = at
      initialised.current = true
      return
    }
    if (at && at !== lastSeenAt.current) {
      lastSeenAt.current = at
      setPulsing(true)
      const t = setTimeout(() => setPulsing(false), 650)
      return () => clearTimeout(t)
    }
  }, [probe?.status, probe?.checked_at])
  return pulsing ? 'text-ok motion-safe:animate-mushi-success-pulse rounded-md' : ''
}

/** Maps probe/config status to a left-border color class on the card. */
function statusBorderClass(status: HealthRow['status'], requiredOk: boolean): string {
  if (!requiredOk) return 'border-l-2 border-l-edge'
  switch (status) {
    case 'ok': return 'border-l-2 border-l-ok/70'
    case 'degraded': return 'border-l-2 border-l-warn/80'
    case 'down': return 'border-l-2 border-l-danger/80'
    default: return 'border-l-2 border-l-edge'
  }
}

interface Props {
  def: PlatformDef
  config: Record<string, unknown>
  /** Per-field source from the effective-settings resolver: 'project' | 'org' | 'env' | null */
  sourceByField?: Record<string, FieldSource>
  latestProbe: HealthRow | undefined
  sparkline: HealthRow[]
  isEditing: boolean
  draft: Record<string, string>
  saving: boolean
  testing: boolean
  /** Pinned error from the last failed save — rendered inside the card so it
   *  survives after the toast auto-dismisses. Cleared on the next successful save. */
  inlineError?: string | null
  onStartEdit: () => void
  onCancelEdit: () => void
  onChangeField: (name: string, value: string) => void
  onSave: () => void
  onTest: () => void
  /**
   * When `def.dependsOn` is set, pass `true` here if the dependency is already
   * configured. The card renders a blocking banner with a scroll-to anchor
   * when the dependency is missing.
   */
  dependencyOk?: boolean
  /** Human-readable label of the dependency (e.g. "GitHub (code repo)"). */
  dependencyLabel?: string
  /** Scroll-target ID to jump to the dependency card on the same page. */
  dependencyAnchorId?: string
  /** Go to the dependency when its card is not on screen (Integrations opens it in a drawer). */
  onDependencyJump?: () => void
  /** When provided, the overflow menu shows "Apply to all projects in org". */
  onApplyToAll?: () => void
  /** Whether the apply-to-all is in progress. */
  applyingToAll?: boolean
  /**
   * When provided, the overflow menu shows "Remove key" while this project
   * stores a secret for the integration. The page confirms before calling
   * DELETE /v1/admin/integrations/platform/:kind/key.
   */
  onRemoveKey?: () => void
  /** Whether the key removal is in progress. */
  removingKey?: boolean
  /**
   * False when the caller is a member or viewer: the server refuses their
   * credential writes, so Edit / Configure / Apply are disabled with a reason.
   */
  canManage?: boolean
}

export function PlatformIntegrationCard({
  def,
  config,
  sourceByField,
  latestProbe,
  sparkline,
  isEditing,
  draft,
  saving,
  testing,
  inlineError,
  onStartEdit,
  onCancelEdit,
  onChangeField,
  onSave,
  onTest,
  dependencyOk = true,
  dependencyLabel,
  dependencyAnchorId,
  onDependencyJump,
  onApplyToAll,
  applyingToAll,
  onRemoveKey,
  removingKey,
  canManage = true,
}: Props) {
  const [overflowOpen, setOverflowOpen] = useState(false)
  const errorRef = useRef<HTMLDivElement>(null)

  // Scroll the inline error into view whenever it first appears or changes.
  useEffect(() => {
    if (inlineError && errorRef.current) {
      errorRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [inlineError])

  // Close overflow menu when clicking outside
  const handleOverflowBlur = useCallback(() => {
    setTimeout(() => setOverflowOpen(false), 150)
  }, [])

  // A required field is "ok" if config has a non-null value OR the resolver
  // filled it from org defaults or an environment variable.
  const requiredOk = platformRequiredOk(def, config, sourceByField)

  // Overflow actions: copying needs a full set of credentials; removing needs
  // a secret this project stores itself (an inherited org/env value is not
  // this card's to remove).
  const showApplyToAll = Boolean(onApplyToAll) && requiredOk
  const showRemoveKey = Boolean(onRemoveKey) && projectStoredSecretFields(def, config, sourceByField).length > 0

  const status: HealthRow['status'] = !requiredOk ? 'unknown' : (latestProbe?.status ?? 'unknown')
  const pulseClass = useSuccessPulse(latestProbe)

  // Round-trip receipt: the newest inbound delivery proves the vendor-side
  // webhook actually reaches us — "configured" is a claim, a delivery is
  // evidence. Fetched here so the status line and the receive URL agree.
  const deliveries = usePageData<InboundDeliveries>(
    def.webhookPath && requiredOk
      ? `/v1/admin/integrations/inbound-deliveries?source=${encodeURIComponent(def.kind)}`
      : null,
  )
  // Set when "Fix it for me" saved a secret. The newest delivery stays the
  // rejected one until Sentry sends again; showing it would keep the panel up
  // and the status line saying "rejected" right after the fix. Until the next
  // delivery, the card reads as waiting for the first event.
  const [secretSaved, setSecretSaved] = useState(false)
  const latestDelivery = secretSaved ? undefined : deliveries.data?.deliveries?.[0]
  const secretMissing = def.kind === 'sentry' && isMissingSentrySecret(latestDelivery)
  // Set when the secret-missing panel turned automatic import on, so the
  // toggle below agrees without a page reload.
  const [autoImportTurnedOn, setAutoImportTurnedOn] = useState(false)
  // Cursor: a key in Settings > AI keys serves the app too (user-walk 2026-12-06); the card reads it.
  const cardProjectId = useActiveProjectId()
  const fixAgent = usePageData<{ cursor_key?: boolean }>(
    def.kind === 'cursor_cloud' && !requiredOk && cardProjectId ? `/v1/admin/projects/${cardProjectId}/fix-agent` : null,
  )
  const connection: ConnectionView = def.webhookPath
    ? sentryConnection({
        configured: requiredOk,
        probe: latestProbe,
        latestDelivery,
        deliveriesLoaded: deliveries.data != null,
        deliveriesFailed: Boolean(deliveries.error),
        autoImport: {
          enabled: config.sentry_auto_import === true,
          lastRunAt: typeof config.sentry_auto_import_last_at === 'string' ? config.sentry_auto_import_last_at : null,
        },
      })
    : withAiKeysCursorKey(
        withSavedCursorModel(
          connectionFromProbe({ configured: requiredOk, probe: latestProbe }),
          def.kind === 'cursor_cloud' && typeof config.cursor_default_model === 'string' ? cursorModelLabel(config.cursor_default_model) : null,
        ),
        def.kind === 'cursor_cloud' && fixAgent.data?.cursor_key === true,
      )
  const probeFailing = latestProbe?.status === 'down' || latestProbe?.status === 'degraded'
  const connectionAction = (() => {
    if (isEditing) return undefined
    const edits = (label: string) => (canManage ? { label, kind: 'open' as const, glyph: label === 'Connect' ? ('link' as const) : ('edit' as const), onClick: onStartEdit } : undefined)
    if (connection.state === 'not_connected') return edits('Connect')
    if (connection.state === 'checking') return { label: 'Test now', kind: 'run' as const, onClick: onTest }
    if (connection.state === 'attention' && probeFailing) {
      const credentialProblem = /key|token|credential|auth|revoked|401|403/i.test(latestProbe?.message ?? '')
      return edits(credentialProblem ? 'Replace key' : 'Edit settings')
    }
    // Alerts are arriving and being dropped: the fix is a saved secret, on this card.
    if (secretMissing) return edits('Add webhook secret')
    if (connection.state === 'attention' && def.kind === 'sentry') {
      // Alert rules are where Sentry's webhook action lives.
      const org = typeof config.sentry_org_slug === 'string' ? config.sentry_org_slug : null
      const url = org ? `https://${encodeURIComponent(org)}.sentry.io/alerts/rules/` : 'https://sentry.io/alerts/rules/'
      return { label: 'Open Sentry', kind: 'open' as const, external: true, onClick: () => { window.open(url, '_blank', 'noopener,noreferrer') } }
    }
    if (connection.state === 'attention') return { label: 'Test again', kind: 'run' as const, onClick: onTest }
    return undefined
  })()
  // A fix-agent card (Cursor Cloud, Claude Code) depends on GitHub being connected first.
  const hasDependencyBlock = def.dependsOn != null && !dependencyOk

  // Summarise inheritance sources for badge display
  // The server leaves the fallback model out where it does nothing (release flag ask_continues_pr).
  const fields = def.fields.filter((f) => f.name !== 'cursor_fallback_model' || 'cursor_fallback_model' in config)
  const orgFields = def.fields.filter((f) => sourceByField?.[f.name] === 'org').length
  const envFields = def.fields.filter((f) => sourceByField?.[f.name] === 'env').length
  const projectFields = def.fields.filter((f) => sourceByField?.[f.name] === 'project').length
  const hasInheritance = orgFields > 0 || envFields > 0

  return (
    <Card className={`p-0 overflow-hidden ${pulseClass} ${statusBorderClass(status, requiredOk)}`}>
      <div className="px-3 pt-3 pb-2">
        {/* Blocking banner — GitHub must be connected before fix agents work */}
        {hasDependencyBlock && (
          <div className={`mb-2 flex items-start gap-2 rounded-sm px-3 py-2 text-2xs ${CHIP_TONE.warn}`}>
            <IconAlertTriangle size={11} className="mt-0.5 shrink-0" />
            <span className="leading-snug">
              <strong>{dependencyLabel ?? 'GitHub'} must be connected first</strong> — this fix agent needs a repo URL and token to open pull requests.{' '}
              {dependencyAnchorId ? (
                <a
                  href={`#${dependencyAnchorId}`}
                  className="font-semibold underline hover:no-underline"
                  onClick={(e) => {
                    e.preventDefault()
                    if (onDependencyJump) onDependencyJump()
                    else document.getElementById(dependencyAnchorId)?.scrollIntoView({ behavior: 'smooth' })
                  }}
                >
                  {onDependencyJump ? `Open ${dependencyLabel ?? 'GitHub'} settings` : `Go to ${dependencyLabel ?? 'GitHub'} card ↑`}
                </a>
              ) : null}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-start justify-between gap-2">
          {/* Title only. Status and the description are the full-width block
              below — they used to live in this column and wrapped to a few
              words beside the icon buttons on a phone-width card. */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              {/* Service brand favicon — real brand icon via Google's favicon CDN */}
              <ServiceFavicon
                domain={def.domain}
                label={def.label}
                FallbackIcon={def.Icon}
                colorClass={def.color}
              />
              <h3 className="text-sm font-semibold text-fg">{def.label}</h3>

              {/* Inheritance source badges */}
              {orgFields > 0 && (
                <Tooltip content={`${orgFields} field${orgFields > 1 ? 's' : ''} inherited from org defaults — project-level values take precedence when set.`}>
                  <Badge tone="brand" className="cursor-default">
                    Inherited from org
                  </Badge>
                </Tooltip>
              )}
              {/* Only once it works: "Via environment" beside "Not connected" read
                  as a contradiction (first-time user test, 2026-10-28). */}
              {envFields > 0 && projectFields === 0 && orgFields === 0 && requiredOk && (
                <Tooltip content="This card uses a key from Mushi Mushi's server. Add your own to replace it.">
                  <Badge className="cursor-default">
                    Mushi Mushi's default
                  </Badge>
                </Tooltip>
              )}
              {hasInheritance && projectFields > 0 && (
                <Tooltip content="Some fields use project-level credentials; others fall back to org defaults or environment variables.">
                  <Badge tone="ok" className="cursor-default">
                    Overridden here
                  </Badge>
                </Tooltip>
              )}
            </div>
          </div>

          {/* Right: probe chip + action buttons */}
          <div className="flex shrink-0 items-center gap-1.5 flex-wrap">

            {/* External link to the service */}
            <Tooltip content={`Open ${def.label}`}>
              <a
                href={def.externalUrl}
                target="_blank"
                rel="noreferrer noopener"
                aria-label={`Open ${def.label} in a new tab`}
                className="inline-flex items-center justify-center w-7 h-7 rounded-sm text-fg-faint hover:text-fg-muted transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              >
                <IconExternalLink size={13} />
              </a>
            </Tooltip>

            {requiredOk && (
              <Tooltip content={testing ? 'Testing…' : 'Test connection'}>
                <Btn kind="run" glyph="none"
                  variant="ghost"
                  onClick={onTest}
                  disabled={testing}
                  loading={testing}
                  aria-label="Test connection"
                  className="px-2"
                >
                  <IconPlay size={14} />
                </Btn>
              </Tooltip>
            )}
            {/* Not connected: the status row's "Connect" opens the form. A red
                "Configure" here was a second primary button doing the same
                (2026-10-28). Members still see it, disabled, with the reason. */}
            {!isEditing && (requiredOk || !canManage) && (
              <Tooltip content={!canManage ? ADMIN_ONLY_HINT : requiredOk ? 'Edit credentials' : 'Configure integration'}>
                <Btn kind="save" glyph="edit"
                  variant={requiredOk ? 'ghost' : 'primary'}
                  onClick={onStartEdit}
                  disabled={!canManage}
                  aria-label={requiredOk ? 'Edit integration' : 'Configure integration'}
                  className={requiredOk ? 'px-2' : undefined}
                >
                  {requiredOk ? <IconPencil size={14} /> : 'Configure'}
                </Btn>
              </Tooltip>
            )}
            {isEditing && (
              <Btn kind="quiet" variant="cancel" onClick={onCancelEdit}>
                Cancel
              </Btn>
            )}
            {/* Overflow menu — "Apply to all projects" + "Remove key" */}
            {canManage && !isEditing && (showApplyToAll || showRemoveKey) && (
              <div className="relative" onBlur={handleOverflowBlur}>
                <Tooltip content="More actions">
                  <Btn kind="open" glyph="none"
                    variant="ghost"
                    aria-label="More actions"
                    className="px-1.5"
                    onClick={() => setOverflowOpen((o) => !o)}
                  >
                    <IconDots size={14} />
                  </Btn>
                </Tooltip>
                {overflowOpen && (
                  // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
                  <div className="absolute right-0 top-full mt-1 z-20 min-w-[220px] rounded-md border border-edge bg-surface shadow-lg py-1">
                    {showApplyToAll && onApplyToAll && (
                      <Btn
                        variant="ghost"
                        size="sm"
                        className="flex w-full items-center justify-start gap-2 rounded-none px-3 py-2.5 text-left text-xs font-normal text-fg hover:bg-surface-hover"
                        onClick={() => {
                          setOverflowOpen(false)
                          onApplyToAll()
                        }}
                        disabled={applyingToAll}
                        loading={applyingToAll}
                      >
                        {applyingToAll ? 'Applying to all projects…' : 'Copy credentials to all projects in org'}
                      </Btn>
                    )}
                    {showRemoveKey && onRemoveKey && (
                      <Btn
                        variant="ghost"
                        size="sm"
                        className="flex w-full items-center justify-start gap-2 rounded-none px-3 py-2.5 text-left text-xs font-normal text-danger hover:bg-surface-hover"
                        onClick={() => {
                          setOverflowOpen(false)
                          onRemoveKey()
                        }}
                        disabled={removingKey}
                        loading={removingKey}
                      >
                        {removingKey ? 'Removing key…' : 'Remove key'}
                      </Btn>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Full width of the card. Sharing the title row with the icon
            buttons left this copy in a ~130px column at 390px. */}
        <div className="mt-1.5 min-w-0" data-testid="platform-card-summary">
          <div title={connection.raw && connection.raw !== connection.detail ? connection.raw : undefined}>
            <ConnectionStatus
              state={testing ? 'checking' : connection.state}
              label={testing ? 'Testing…' : undefined}
              detail={testing ? undefined : connection.detail}
              action={testing ? undefined : connectionAction}
            />
          </div>

          <p className="text-xs text-fg-secondary mt-1.5 pl-2 border-l border-brand/20 leading-snug">{def.whyItMatters}</p>

          {requiredOk && !isEditing && (
            <IntegrationCredentialChips fields={fields} config={config} />
          )}

          {def.webhookPath && requiredOk && <WebhookReceiveUrl path={def.webhookPath} latest={latestDelivery} />}

          {/* The vendor how-to and "what you get" stay folded until asked for:
              open by default they made the page 4,600 px tall (console
              journeys 2026-10-27). "Connect" opens the guide beside the form. */}
          {!requiredOk && ((def.setupSteps?.length ?? 0) > 0 || def.capabilitiesOnceConnected.length > 0) && (
            <details className="group mt-1.5" data-testid={`platform-howto-${def.kind}`}>
              <summary className="flex cursor-pointer list-none items-center gap-1 text-2xs font-medium text-fg-secondary hover:text-fg">
                <span aria-hidden="true" className="inline-block transition-transform group-open:rotate-90">›</span>
                How to connect {def.label}
              </summary>
              {def.setupSteps && def.setupSteps.length > 0 && (
                <IntegrationSetupGuide
                  label={def.label}
                  steps={def.setupSteps}
                  consoleUrl={def.consoleUrl}
                  consoleLabel={def.consoleLabel}
                />
              )}
              {def.capabilitiesOnceConnected.length > 0 && (
                <ul className="mt-1.5 space-y-1 text-2xs">
                  {def.capabilitiesOnceConnected.map((capability) => (
                    <li key={capability} className="flex gap-1.5 items-baseline">
                      <span aria-hidden="true" className="shrink-0 text-ok font-semibold leading-tight">✓</span>
                      <span className="text-fg-secondary leading-snug">{capability}</span>
                    </li>
                  ))}
                </ul>
              )}
            </details>
          )}
        </div>

        {/* Probe metadata + sparkline */}
        {(latestProbe || sparkline.length > 0) && (
          <div className="mt-2 flex items-center gap-3 text-2xs text-fg-faint">
            {latestProbe?.checked_at && (
              <span>Last probe <RelativeTime value={latestProbe.checked_at} /></span>
            )}
            {latestProbe?.latency_ms != null && (
              <span>{latestProbe.latency_ms}ms</span>
            )}
            {sparkline.length > 1 && <HealthSparkline rows={sparkline.slice(0, 14)} />}
          </div>
        )}
      </div>

      {isEditing && (
        <div className="mt-0 space-y-2 border-t border-edge-subtle bg-surface-raised/40 px-3 pt-3 pb-3">
          {def.setupSteps && def.setupSteps.length > 0 && (
            <IntegrationSetupGuide
              label={def.label}
              steps={def.setupSteps}
              consoleUrl={def.consoleUrl}
              consoleLabel={def.consoleLabel}
              compact
            />
          )}
          {def.docsUrl && (
            <p className="text-xs text-fg-faint">
              Need a token?{' '}
              <a
                href={def.docsUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="text-accent-foreground hover:text-accent underline underline-offset-2"
              >
                {def.label} docs <IconExternalLink size={10} className="inline -mt-0.5" />
              </a>
            </p>
          )}
          {fields.map((field) => {
            // The catalog belongs to the saved Cursor key; an unsaved key may not offer it.
            const cursorKeyChanged =
              def.kind === 'cursor_cloud' &&
              (draft.cursor_api_key_ref ?? '') !== String(config.cursor_api_key_ref ?? '')
            const fieldSource = sourceByField?.[field.name]
            const isDraftEmpty = !(draft[field.name] ?? '').trim()
            const isCursorModel = field.name === 'cursor_default_model' || field.name === 'cursor_fallback_model'
            return (
              <div key={field.name}>
                <label className="text-2xs text-fg-muted mb-0.5 flex items-center gap-1">
                  <span>
                    {field.label}
                    {field.required && <span className="text-danger ml-0.5">*</span>}
                  </span>
                  {field.helpId && <ConfigHelp helpId={field.helpId} />}
                </label>
                {/* Secrets use SecretInput (type="text", CSS-masked, reveal
                    toggle) so password managers never offer to save an API
                    token as the site login. */}
                {isCursorModel && cursorKeyChanged ? (
                  <div>
                    <Input
                      aria-label={field.label}
                      value={draft[field.name] ?? ''}
                      placeholder="e.g. grok-4.7?reasoning_effort=xhigh"
                      onChange={(e) => onChangeField(field.name, e.target.value)}
                      autoComplete="off"
                    />
                    {field.name === 'cursor_default_model' ? (
                    <HelpNote className="mt-1" data-testid="cursor-model-after-save">
                      The model list is for the saved key. Save the new key to pick from its models, or type a model id now.
                    </HelpNote>
                    ) : null}
                  </div>
                ) : isCursorModel ? (
                  <CursorModelPicker
                    value={draft[field.name] ?? ''}
                    onChange={(spec) => onChangeField(field.name, spec)}
                    label={field.label}
                    labelled={false}
                    emptyLabel={
                      field.name === 'cursor_fallback_model'
                        ? 'None: the review settings decide'
                        : isDraftEmpty && fieldSource === 'env'
                        ? 'Environment variable'
                        : isDraftEmpty && fieldSource === 'org'
                          ? 'Organization default'
                          : 'None: no Cursor agent starts'
                    }
                  />
                ) : (
                (() => {
                  const FieldInput = field.type === 'password' ? SecretInput : Input
                  return (
                <FieldInput
                  type={field.type === 'password' ? undefined : (field.type ?? 'text')}
                  placeholder={
                    isDraftEmpty && fieldSource === 'env'
                      ? '(set by environment variable)'
                      : isDraftEmpty && fieldSource === 'org'
                        ? '(inherited from org)'
                        : field.placeholder
                  }
                  value={draft[field.name] ?? ''}
                  onChange={(e) => onChangeField(field.name, e.target.value)}
                  validate={resolveValidator(field.validator)}
                  autoComplete="off"
                />
                  )
                })()
                )}
                {/* Source coverage hint — shown when the draft is empty but covered */}
                {isDraftEmpty && fieldSource === 'env' && (
                  <p className="mt-0.5 text-xs text-fg-faint leading-snug">
                    ↳ Provided by environment variable — leave empty to keep using it, or enter a value to override.
                  </p>
                )}
                {isDraftEmpty && fieldSource === 'org' && (
                  <HelpNote className="mt-0.5">
                    ↳ Inherited from org defaults — leave empty to keep using it, or enter a value to set a project override.
                  </HelpNote>
                )}
                {field.help ? <InlineProof className="mt-1">{field.help}</InlineProof> : null}
              </div>
            )
          })}
          {inlineError && (
            <div ref={errorRef}>
              <ErrorAlert title="Save failed" message={inlineError} />
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <Btn kind="save" onClick={onSave} disabled={saving} loading={saving}>
              Save
            </Btn>
            <Btn kind="quiet" variant="cancel" onClick={onCancelEdit}>Cancel</Btn>
          </div>
        </div>
      )}

      {def.kind === 'claude_code_agent' && !isEditing && (
        <ClaudeCodeSetupPanel
          configured={requiredOk}
          workflowEvent={typeof config.claude_workflow_event === 'string' ? config.claude_workflow_event : null}
        />
      )}

      {def.kind === 'sentry' && !isEditing && requiredOk && (
        <>
          {secretMissing && (
            <SentrySecretMissingPanel
              orgSlug={typeof config.sentry_org_slug === 'string' ? config.sentry_org_slug : null}
              autoImportOn={config.sentry_auto_import === true || autoImportTurnedOn}
              canManage={canManage}
              onPasteSecret={onStartEdit}
              onChanged={() => setAutoImportTurnedOn(true)}
              onSecretSaved={() => setSecretSaved(true)}
            />
          )}
          <SentryAutoImportToggle
            key={autoImportTurnedOn ? 'on' : 'saved'}
            enabled={config.sentry_auto_import === true || autoImportTurnedOn}
            lastRunAt={typeof config.sentry_auto_import_last_at === 'string' ? config.sentry_auto_import_last_at : null}
          />
          <SentryIntakePanel canManage={canManage} autoImportOn={config.sentry_auto_import === true || autoImportTurnedOn} />
          <SentryImportPanel sentryProjects={sentryProjectsFromConfig(config)} />
        </>
      )}
    </Card>
  )
}
