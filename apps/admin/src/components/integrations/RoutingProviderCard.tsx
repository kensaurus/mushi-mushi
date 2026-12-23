/**
 * FILE: apps/admin/src/components/integrations/RoutingProviderCard.tsx
 * PURPOSE: One Jira/GitHub-Issues/PagerDuty card. Same shape as the
 *          platform card but with pause/resume + disconnect actions and a
 *          Test button that probes the provider's credentials live.
 */

import { useEffect, useRef } from 'react'
import { Card, Btn, Input, SecretInput, RelativeTime, Tooltip } from '../ui'
import { ConfigHelp } from '../ConfigHelp'
import { resolveValidator } from '../../lib/validators'
import { HealthSparkline } from './HealthSparkline'
import { IconPause, IconPlay, IconPencil, IconClose, IconExternalLink, IconRefresh } from '../icons'
import { ServiceFavicon } from './ServiceFavicon'
import { InlineProof } from '../report-detail/ReportSurface'
import type { HealthRow, RoutingIntegration, RoutingProviderDef } from './types'
import { ConnectionStatus } from '../ui/ConnectionStatus'
import { connectionFromProbe } from '../../lib/integrationConnection'
import { ROUTE_PAUSED } from './connectionGridModel'
import { ADMIN_ONLY_HINT } from '../../lib/orgPermissions'

/** Maps probe status to a left-border color class on the card. */
function statusBorderClass(status: HealthRow['status'], isConnected: boolean): string {
  if (!isConnected) return 'border-l-2 border-l-edge'
  switch (status) {
    case 'ok': return 'border-l-2 border-l-ok/70'
    case 'degraded': return 'border-l-2 border-l-warn/80'
    case 'down': return 'border-l-2 border-l-danger/80'
    default: return 'border-l-2 border-l-edge'
  }
}

/** The word of an icon button on a phone, where no tooltip says it. */
function PhoneWord({ children }: { children: string }) {
  return <span className="sm:hidden">{children}</span>
}

interface Props {
  provider: RoutingProviderDef
  existing: RoutingIntegration | undefined
  isEditing: boolean
  draft: Record<string, string>
  saving: boolean
  testing: boolean
  latestProbe: HealthRow | undefined
  sparkline: HealthRow[]
  onStartEdit: () => void
  onCancelEdit: () => void
  onChangeField: (name: string, value: string) => void
  onSave: () => void
  onTest: () => void
  onTogglePause: () => void
  onDisconnect: () => void
  /** False for members and viewers: routing writes are owner/admin only. */
  canManage?: boolean
}

export function RoutingProviderCard({
  provider,
  existing,
  isEditing,
  draft,
  saving,
  testing,
  latestProbe,
  sparkline,
  onStartEdit,
  onCancelEdit,
  onChangeField,
  onSave,
  onTest,
  onTogglePause,
  onDisconnect,
  canManage = true,
}: Props) {
  // Status comes only from the probe history. A saved, active row used to read
  // as "ok" with no check at all; that is "not checked yet".
  const probeStatus: HealthRow['status'] = latestProbe?.status ?? 'unknown'
  const probed = connectionFromProbe({ configured: Boolean(existing), probe: latestProbe })
  const paused = Boolean(existing && !existing.is_active)
  const connection = paused
    ? { state: 'paused' as const, detail: ROUTE_PAUSED }
    : probed
  // Pause and Resume sit in different places, so the pressed button is gone (or has become "Test now")
  // once the change is saved. The focus goes to the one that undoes it, unless the person moved on.
  const body = useRef<HTMLDivElement>(null)
  const statusRow = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const togglePause = () => {
    pressed.current = true
    onTogglePause()
  }
  useEffect(() => {
    if (!pressed.current) return
    pressed.current = false
    const at = document.activeElement
    if (at && at !== document.body && !statusRow.current?.contains(at)) return
    const next = paused ? statusRow.current?.querySelector('button') : body.current?.querySelector<HTMLButtonElement>('button[aria-label="Pause integration"]')
    next?.focus()
  }, [paused])
  const probeFailing = latestProbe?.status === 'down' || latestProbe?.status === 'degraded'
  const connectionAction = isEditing
    ? undefined
    : connection.state === 'not_connected'
      ? canManage ? { label: 'Connect', kind: 'open' as const, glyph: 'link' as const, onClick: onStartEdit } : undefined
      : paused
        ? canManage ? { label: 'Resume', kind: 'save' as const, glyph: 'play' as const, onClick: togglePause } : undefined
        : connection.state === 'checking'
          ? { label: 'Test now', kind: 'run' as const, glyph: 'refresh' as const, onClick: onTest }
          : connection.state === 'attention'
            ? probeFailing
              ? canManage ? { label: 'Edit credentials', kind: 'open' as const, glyph: 'edit' as const, onClick: onStartEdit } : undefined
              : { label: 'Test again', kind: 'run' as const, glyph: 'refresh' as const, onClick: onTest }
            : undefined

  return (
    <Card className={`p-0 overflow-hidden ${statusBorderClass(paused ? 'unknown' : probeStatus, !!existing)}`}>
      <div ref={body} className="px-3 pt-3 pb-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          {/* Left: icon + label + status chips */}
          <div className="min-w-0 flex-1 basis-44">
            <div className="flex items-center gap-2 flex-wrap">
              {/* Service brand favicon — real brand icon via Google's favicon CDN */}
              <ServiceFavicon
                domain={provider.domain}
                label={provider.label}
                FallbackIcon={provider.Icon}
                colorClass={provider.color}
              />
              <h3 className="text-sm font-semibold text-fg">{provider.label}</h3>
            </div>

            <div ref={statusRow} className="mt-1.5" title={probed.raw && probed.raw !== connection.detail ? probed.raw : undefined}>
              <ConnectionStatus
                state={testing ? 'checking' : connection.state}
                label={testing ? 'Testing…' : undefined}
                detail={testing ? undefined : connection.detail}
                action={testing ? undefined : connectionAction}
              />
            </div>

            <p className="text-xs text-fg-secondary mt-1.5 pl-2 border-l border-brand/20 leading-snug">{provider.whyItMatters}</p>
            {!existing && provider.capabilitiesOnceConnected.length > 0 && (
              <ul className="mt-1.5 space-y-1 text-2xs">
                {provider.capabilitiesOnceConnected.map((capability) => (
                  <li key={capability} className="flex gap-1.5 items-baseline">
                    <span aria-hidden="true" className="shrink-0 text-ok font-semibold leading-tight">✓</span>
                    <span className="text-fg-secondary leading-snug">{capability}</span>
                  </li>
                ))}
              </ul>
            )}
            {existing?.last_synced_at && (
              <p className="text-xs text-fg-faint mt-0.5">
                Last sync <RelativeTime value={existing.last_synced_at} />
              </p>
            )}
          </div>

          {/* Right: probe chip + action buttons */}
          <div className="flex items-center gap-1.5 max-sm:flex-wrap">
            {existing && (
              <>
                <Tooltip content={testing ? 'Testing…' : 'Test connection'}>
                  <Btn kind="run" glyph="none"
                    variant="ghost"
                    onClick={onTest}
                    disabled={testing}
                    loading={testing}
                    aria-label="Test connection"
                    className="px-2"
                  >
                    <IconRefresh size={14} />
                    <PhoneWord>Test</PhoneWord>
                  </Btn>
                </Tooltip>
                {/* Paused: the status row carries the one Resume button. */}
                {!(paused && connectionAction) && (
                  <Tooltip content={!canManage ? ADMIN_ONLY_HINT : existing.is_active ? 'Pause' : 'Resume'}>
                    <Btn kind="save" glyph="none"
                      variant="ghost"
                      onClick={togglePause}
                      disabled={!canManage}
                      aria-label={existing.is_active ? 'Pause integration' : 'Resume integration'}
                      className="px-2"
                    >
                      {existing.is_active ? <IconPause size={14} /> : <IconPlay size={14} />}
                      <PhoneWord>{existing.is_active ? 'Pause' : 'Resume'}</PhoneWord>
                    </Btn>
                  </Tooltip>
                )}
                <Tooltip content={canManage ? 'Disconnect' : ADMIN_ONLY_HINT}>
                  <Btn kind="destructive" glyph="none"
                    variant="ghost"
                    onClick={onDisconnect}
                    disabled={!canManage}
                    aria-label="Disconnect integration"
                    className="px-2"
                  >
                    <IconClose size={14} />
                    <PhoneWord>Disconnect</PhoneWord>
                  </Btn>
                </Tooltip>
              </>
            )}

            {/* External link to the service */}
            <Tooltip content={`Open ${provider.label}`}>
              <a
                href={provider.externalUrl}
                target="_blank"
                rel="noreferrer noopener"
                aria-label={`Open ${provider.label} in a new tab`}
                className="inline-flex items-center justify-center w-7 h-7 max-sm:h-10 max-sm:w-auto max-sm:gap-2 max-sm:px-2 rounded-sm text-sm font-medium text-fg-faint max-sm:text-fg-secondary hover:text-fg-muted transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              >
                <IconExternalLink size={13} />
                <PhoneWord>Open</PhoneWord>
              </a>
            </Tooltip>

            {/* Not connected: the status row already carries the one Connect button. */}
            {!isEditing && existing && (
              <Tooltip content={canManage ? 'Edit credentials' : ADMIN_ONLY_HINT}>
                <Btn kind="save" glyph="none"
                  variant="ghost"
                  onClick={onStartEdit}
                  disabled={!canManage}
                  aria-label="Edit integration"
                  className="px-2"
                >
                  <IconPencil size={14} />
                  <PhoneWord>Edit</PhoneWord>
                </Btn>
              </Tooltip>
            )}
            {isEditing && (
              <Btn kind="quiet" variant="cancel" onClick={onCancelEdit}>
                Cancel
              </Btn>
            )}
          </div>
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
            {!paused && sparkline.length > 1 && <HealthSparkline rows={sparkline.slice(0, 14)} />}
          </div>
        )}
      </div>

      {isEditing && (
        <div className="mt-0 space-y-2 border-t border-edge-subtle bg-surface-raised/40 px-3 pt-3 pb-3">
          {provider.fields.map((field) => (
            <div key={field.name}>
              <label className="text-2xs text-fg-muted mb-0.5 flex items-center gap-1">
                <span>
                  {field.label}
                  {field.required && <span className="text-danger ml-0.5">*</span>}
                </span>
                {field.helpId && <ConfigHelp helpId={field.helpId} />}
              </label>
              {field.type === 'password' ? (
                // type="text" + CSS mask: password managers never offer to
                // save a routing token as the site login.
                <SecretInput
                  placeholder={field.placeholder}
                  value={draft[field.name] ?? ''}
                  onChange={(e) => onChangeField(field.name, e.target.value)}
                  validate={resolveValidator(field.validator)}
                />
              ) : (
                <Input
                  type={field.type ?? 'text'}
                  placeholder={field.placeholder}
                  value={draft[field.name] ?? ''}
                  onChange={(e) => onChangeField(field.name, e.target.value)}
                  validate={resolveValidator(field.validator)}
                  autoComplete="off"
                />
              )}
              {field.help ? <InlineProof className="mt-1">{field.help}</InlineProof> : null}
            </div>
          ))}
          <div className="flex items-center gap-2 pt-1">
            <Btn kind="save" onClick={onSave} disabled={saving} loading={saving}>
              Save
            </Btn>
            <Btn kind="quiet" variant="cancel" onClick={onCancelEdit}>Cancel</Btn>
          </div>
        </div>
      )}
    </Card>
  )
}
