/**
 * FILE: apps/admin/src/components/providers/RoutesOverview.tsx
 * PURPOSE: The top of the Routes tab. The page's picture first: one line per app with the providers
 *          of its default order from left to right, as they are tried, each with the mark of its
 *          health and its 24 h calls; a step that is turned off stands last with the off sign. It says
 *          who is tried first, not who answered. Under it one part per provider with its switch for
 *          every app, confirmed with the apps it affects.
 */

import { useState } from 'react'
import type { AiRoute } from '../../lib/kensaurusOpsTypes'
import { formatMicroUsd, PROVIDER_STATUS } from '../../lib/providersView'
import {
  killImpact,
  providerName,
  ROLE_WORD,
  routeUsers,
  type OverviewCell,
  type OverviewRow,
  type ProviderHealth,
  type ProviderRole,
} from '../../lib/routeChains'
import type { RunStatus } from '../signal/StatusMark'
import { StatusMark, StatusPill } from '../signal/StatusMark'
import { ButtonGlyphIcon } from '../ui/button-glyph'
import { ConfirmDialog } from '../ConfirmDialog'
import { Btn, Section } from '../ui'
import { Sign } from '../signal/Sign'

export const healthStatus = (h: ProviderHealth | undefined): RunStatus =>
  !h ? 'idle' : h.kind === 'no_check' ? 'idle' : h.kind === 'off' ? 'cancelled' : PROVIDER_STATUS[h.kind]

const ROLE_CLASS: Record<ProviderRole, string> = {
  primary: 'font-bold text-fg',
  backup: 'font-semibold text-fg-secondary',
  last: 'text-fg-secondary',
  // Muted beside the ⊘ mark, never struck: struck, "Off" read as "not off" (2026-11-21).
  off: 'text-fg-muted',
  none: 'text-fg-faint',
}

const calls = (n: number) => `${n.toLocaleString('en-US')} call${n === 1 ? '' : 's'}`

function cellStatus(cell: OverviewCell, h: ProviderHealth | undefined): RunStatus {
  if (cell.role === 'off') return 'cancelled'
  if (cell.crit) return 'failed'
  if (cell.incidents > 0) return 'slow'
  return healthStatus(h)
}

function cellTitle(app: string, provider: string, cell: OverviewCell, h: ProviderHealth | undefined): string {
  const role =
    cell.role === 'none'
      ? `${providerName(provider)} is not in ${app}'s default order`
      : cell.role === 'off'
        ? cell.offReason === 'provider'
          ? `${providerName(provider)} is switched off for every app`
          : `${providerName(provider)}'s step is turned off in ${app}'s default order`
        : `${ROLE_WORD[cell.role]} in ${app}'s default order`
  const parts = [role, h ? `health: ${h.word}` : null, cell.incidents > 0 ? `${cell.incidents} open incident${cell.incidents === 1 ? '' : 's'} reported` : null]
  if (cell.overrides > 0) parts.push(`${cell.overrides} feature${cell.overrides === 1 ? '' : 's'} with their own order try it too`)
  parts.push(`last 24 h: ${calls(cell.calls)}, ${cell.errors} failed, ${formatMicroUsd(cell.cost)}`)
  return parts.filter(Boolean).join(' · ')
}

export interface RoutesOverviewProps {
  routes: readonly AiRoute[]
  providers: readonly string[]
  health: ReadonlyMap<string, ProviderHealth>
  rows: readonly OverviewRow[]
  busy: ReadonlySet<string>
  appName: (app: string) => string
  onSwitch: (health: ProviderHealth, enabled: boolean) => void
  onOpen: (chainId: string) => void
  /** The provider the page's first action asks to switch off (its confirm is this one). */
  ask: string | null
  onAsked: () => void
}

export const switchPendingKey = (provider: string) => `switch:${provider}`

export function RoutesOverview({ routes, providers, health, rows, busy, appName, onSwitch, onOpen, ask, onAsked }: RoutesOverviewProps) {
  const [picked, setPicked] = useState<{ h: ProviderHealth; enabled: boolean } | null>(null)
  const asked = ask ? health.get(ask) : undefined
  const confirm = asked ? { h: asked, enabled: false } : picked
  const close = () => {
    setPicked(null)
    onAsked()
  }
  const totals = new Map(providers.map((p) => [p, rows.reduce((t, r) => ({ calls: t.calls + (r.cells.get(p)?.calls ?? 0), cost: t.cost + (r.cells.get(p)?.cost ?? 0) }), { calls: 0, cost: 0 })]))
  const impact = confirm ? killImpact(routes, confirm.h.provider, health) : null
  const users = confirm ? routeUsers(routes, confirm.h.provider, appName).map((u) => appName(u.app)) : []
  const names = (list: string[]) => (list.length === 0 ? 'none' : list.join(', '))

  return (
    <>
      <Section title="Who is tried first, and what steps in">
        <ul className="flex list-none flex-col divide-y divide-rule-subtle p-0" data-testid="routes-orders">
          {rows.map((r) => {
            const steps = providers
              .map((p) => ({ p, c: r.cells.get(p)! }))
              .filter((x) => x.c.inDefault)
              .sort((a, b) => ROLE_RANK[a.c.role] - ROLE_RANK[b.c.role] || a.c.pos - b.c.pos)
            return (
              // mushi-mushi-allowlist: app, its steps, its numbers: one line per app with the steps under each other
              <li key={r.app} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-2 lg:grid-cols-[8rem_minmax(0,1fr)_auto]" data-testid={`matrix-row-${r.app}`}>
                <span className="min-w-0 text-sm font-semibold text-fg" title={r.app}>
                  {appName(r.app)}
                  {r.incidents > 0 && <span className="ml-1.5 text-st-failed-ink" title={`${r.incidents} open incident${r.incidents === 1 ? '' : 's'}`}><Sign char="▲" /> {r.incidents}</span>}
                </span>
                <span className="flex items-baseline gap-3 text-sm text-fg-secondary tabular-nums lg:order-3">
                  <span>{calls(r.calls)} · {formatMicroUsd(r.cost)}</span>
                  {r.defaultChainId ? <Btn kind="open" glyph="none" size="sm" variant="link" aria-label={`Edit ${appName(r.app)}'s order`} onClick={() => onOpen(r.defaultChainId!)}>Edit</Btn> : null}
                </span>
                <div className="col-span-2 min-w-0 lg:order-2 lg:col-span-1">
                  <ol className="flex list-none flex-wrap items-start gap-y-1 p-0" aria-label={`${appName(r.app)}: tried in this order`}>
                    {steps.length === 0 ? <li className="text-sm text-fg-secondary">No default order</li> : null}
                    {steps.map(({ p, c }, i) => {
                      const st = cellStatus(c, health.get(p))
                      return (
                        <li key={p} className="flex w-44 items-start gap-1.5" title={cellTitle(appName(r.app), p, c, health.get(p))} data-testid={`matrix-cell-${r.app}-${p}`} data-role={c.role}>
                          {/* The off step is out of the line, so no arrow leads to it. */}
                          <span aria-hidden="true" className={`w-3 shrink-0 text-center text-fg-secondary ${i === 0 ? 'hidden lg:inline lg:invisible' : c.role === 'off' ? 'invisible' : ''}`}>→</span>
                          <span className="pt-0.5"><StatusMark status={st} /></span>
                          <span className="min-w-0 text-sm">
                            <span className={ROLE_CLASS[c.role]}>{providerName(p)}</span>
                            <span className="sr-only">, {ROLE_WORD[c.role].toLowerCase()}</span>
                            {c.role === 'off' ? <span className="text-fg-secondary"> off</span> : health.get(p)?.kind === 'down' ? <span className="font-semibold text-st-failed-ink"> down</span> : null}
                            {c.calls > 0 ? <span className="block text-xs text-fg-secondary tabular-nums">{calls(c.calls)}</span> : null}
                          </span>
                        </li>
                      )
                    })}
                  </ol>
                  {r.ownOrders > 0 ? <p className="text-xs text-fg-secondary lg:pl-4.5">{r.ownOrders === 1 ? '1 feature has its own order' : `${r.ownOrders} features have their own order`}</p> : null}
                </div>
              </li>
            )
          })}
        </ul>
        <p className="mt-1 text-xs text-fg-secondary">Calls and cost of the last 24 hours.</p>
      </Section>

      <Section title="Each provider, for every app">
      <ul className={`grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 ${providers.length === 3 ? 'xl:grid-cols-3' : 'xl:grid-cols-4'}`} aria-label="Providers the routes use">
        {providers.map((p) => {
          const h = health.get(p)!
          const t = totals.get(p)!
          const appsOn = new Set(routes.filter((r) => r.provider === p && r.enabled).map((r) => r.app)).size
          const isBusy = busy.has(switchPendingKey(p))
          return (
            <li key={p} className="flex flex-col gap-1" data-testid={`provider-card-${p}`} data-health={h.kind}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-fg">{providerName(p)}</span>
                <StatusPill status={healthStatus(h)} label={h.word} strike={false} />
              </div>
              <span className="text-sm text-fg-secondary tabular-nums">
                {appsOn === 1 ? '1 app tries it' : `${appsOn} apps try it`} · 24 h: {calls(t.calls)} · {formatMicroUsd(t.cost)}
              </span>
              {h.kind === 'no_check' ? (
                <span className="flex flex-col gap-1">
                  <Btn kind="quiet" leadingIcon={<ButtonGlyphIcon name="power" size={12} />} size="sm" variant="ghost" className="self-start" disabled aria-label={`Switch off ${providerName(p)} for every app (not available)`} data-testid={`provider-switch-${p}`}>
                    Switch off for every app
                  </Btn>
                  <span className="text-xs text-fg-muted">No account for it on kenji yet, so there is no health check or switch. Turn its steps off in each order instead.</span>
                </span>
              ) : (
                // One loud button per page is the exception, not one per provider: switching
                // back on is the primary step; switching off is a quiet button with an off sign (ADR 0099).
                // Nothing is thrown away, so no bin and no red: the question it asks first is red.
                <Btn kind={h.killed ? 'save' : 'quiet'}
                  leadingIcon={<ButtonGlyphIcon name="power" size={12} />}
                  className="self-start"
                  size="sm"
                  variant="ghost"
                  loading={isBusy}
                  disabled={isBusy}
                  onClick={() => setPicked({ h, enabled: h.killed })}
                  data-testid={`provider-switch-${p}`}
                >
                  {h.killed ? 'Switch on for every app' : 'Switch off for every app'}
                </Btn>
              )}
            </li>
          )
        })}
      </ul>

      </Section>

      {confirm && impact && (
        <ConfirmDialog confirmKind={confirm.enabled ? 'save' : 'destructive'}
          title={confirm.enabled ? `Switch ${providerName(confirm.h.provider)} on for every app?` : `Switch ${providerName(confirm.h.provider)} off for every app?`}
          body={
            confirm.enabled
              ? `The router tries it again within a minute, wherever an order has it. Apps whose orders have it: ${names(users)}.`
              : `The router stops trying it within a minute and moves to each order's next step. Apps that use it now: ${names(impact.apps.map(appName))}.`
          }
          details={
            !confirm.enabled && impact.stranded.length > 0 ? (
              <div className="rounded-sm border border-st-failed/55 bg-st-failed-soft px-2 py-1 text-st-failed-ink" data-testid="kill-stranded">
                Nothing left to try for:{' '}
                {impact.stranded.map((s) => `${appName(s.app)} (${s.features.map((f) => (f === '*' ? 'default' : f)).join(', ')})`).join('; ')}. Those calls will fail until it is back.
              </div>
            ) : undefined
          }
          confirmLabel={confirm.enabled ? 'Switch on' : 'Switch off'}
          tone={confirm.enabled ? 'default' : 'danger'}
          onCancel={close}
          onConfirm={() => {
            onSwitch(confirm.h, confirm.enabled)
            close()
          }}
        />
      )}
    </>
  )
}

const ROLE_RANK: Record<ProviderRole, number> = { primary: 0, backup: 1, last: 2, off: 3, none: 4 }
