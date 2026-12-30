/**
 * FILE: apps/admin/src/components/SetupChecklist.tsx
 * PURPOSE: Reusable, DB-backed setup checklist primitive used in two modes:
 *            - mode="banner": collapsible card pinned to the top of the
 *              dashboard. Auto-expanded while required steps are incomplete;
 *              collapses to a single-line "Setup complete" pill once `done`.
 *            - mode="wizard": full-page list with inline CTAs, used by the
 *              `/onboarding` page.
 *
 *          Drives every "what should I configure first" surface in the admin so
 *          end users always see one canonical answer instead of guessing. The
 *          "do this next" row comes from useNextStep (the same rule as the
 *          docked setup guide and the onboarding lanes). While the list shows
 *          that row it claims the setup slot, so the <NextStep> banner names
 *          real work only and never repeats a setup step beside it.
 */

import { useEntitlements } from '../lib/useEntitlements'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { SetupProject, SetupStep } from '../lib/useSetupStatus'
import { CHIP_TONE } from '../lib/chipTone'
import { useClaimNextStep, useNextStep } from '../lib/useNextStep'
import { setupCountLabel } from '../lib/setupProgress'
import { plainSetupSteps } from '../lib/setupStepWords'
import { Badge, Btn, Card, ListRow, ListRows, RefreshIconButton } from './ui'
import { SdkHealthPanel } from './SdkHealthPanel'
import { Sign } from './signal/Sign'
import { StatusPill } from './signal/StatusMark'
import { BrandIcon } from './ui/BrandIcon'
import type { BrandId } from './ui/brandMarks'
import { IconFixes, IconKey, IconQaCoverage } from './icons'

/** What each optional tool looks like: the real logo where it has one. */
const EXTRA_BRAND: Readonly<Record<string, BrandId>> = { github_connected: 'github', sentry_connected: 'sentry', slack_connected: 'slack' }
const EXTRA_ICON: Readonly<Record<string, typeof IconKey>> = {
  byok_anthropic: IconKey,
  first_fix_dispatched: IconFixes,
  first_qa_story_passing: IconQaCoverage,
}

function ExtraSign({ id }: { id: string }) {
  const brand = EXTRA_BRAND[id]
  if (brand) return <BrandIcon brand={brand} size={20} decorative />
  const Icon = EXTRA_ICON[id]
  return Icon ? <Icon className="size-5 text-fg-secondary" /> : null
}

interface SetupChecklistProps {
  project: SetupProject
  mode: 'banner' | 'wizard'
  /** Wizard only: list just the optional steps (Set up's rail counts the required ones). */
  extrasOnly?: boolean
  onRefresh?: () => void
  /**
   * Hostname this admin is reading from (from /v1/admin/setup's
   * `admin_endpoint_host`). When the SDK heartbeat shows a different host
   * the `sdk_installed` row renders a backend-mismatch warning instead of
   * silently nagging — the canonical fix for cross-env confusion (e.g.
   * SDK pointed at local Supabase, admin reading cloud).
   */
  adminEndpointHost?: string | null
}

/**
 * Minimal-spec relative-time label tuned for the setup checklist diagnostic.
 * Avoids pulling in date-fns just for one row; collapses to "just now" inside
 * the heartbeat throttle window so concurrent SDK pings don't make the label
 * flip-flop. Returns null on garbage input so callers can fall back gracefully.
 */
function formatRelativeTime(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return null
  const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (seconds < 30) return 'just now'
  if (seconds < 90) return '1 minute ago'
  if (seconds < 60 * 60) return `${Math.round(seconds / 60)} minutes ago`
  if (seconds < 60 * 90) return '1 hour ago'
  if (seconds < 60 * 60 * 24) return `${Math.round(seconds / 3600)} hours ago`
  if (seconds < 60 * 60 * 36) return '1 day ago'
  return `${Math.round(seconds / 86400)} days ago`
}

export function SetupChecklist({ project: serverProject, mode, extrasOnly, onRefresh, adminEndpointHost }: SetupChecklistProps) {
  // Plain words, and one button per page (lib/setupStepWords.ts, audit 2026-11-11).
  const project = useMemo(() => ({ ...serverProject, steps: plainSetupSteps(serverProject.steps) }), [serverProject])
  const requiredDone = project.required_complete >= project.required_total
  const allDone = project.complete >= project.total
  const pct = Math.round((project.required_complete / Math.max(1, project.required_total)) * 100)
  // Highlight the next step with a "Do this next" chip + brand ring. Same
  // rule as the docked setup guide and the onboarding lanes.
  const nextRequiredId = useNextStep({ kind: 'setup', project }).stepId

  if (mode === 'banner') {
    return (
      <BannerChecklist
        project={project}
        requiredDone={requiredDone}
        allDone={allDone}
        pct={pct}
        nextRequiredId={nextRequiredId}
        onRefresh={onRefresh}
        adminEndpointHost={adminEndpointHost}
      />
    )
  }

  return (
    <WizardChecklist
      project={project}
      requiredDone={requiredDone}
      pct={pct}
      nextRequiredId={nextRequiredId}
      onRefresh={onRefresh}
      adminEndpointHost={adminEndpointHost}
      extrasOnly={extrasOnly}
    />
  )
}

interface InternalProps {
  project: SetupProject
  requiredDone: boolean
  pct: number
  nextRequiredId: string | null
  onRefresh?: () => void
  adminEndpointHost?: string | null
  extrasOnly?: boolean
}

function BannerChecklist({
  project,
  requiredDone,
  allDone,
  pct,
  nextRequiredId,
  onRefresh,
  adminEndpointHost,
}: InternalProps & { allDone: boolean }) {
  // Default: collapsed once required steps pass OR the user is >=80% through
  // overall setup so the dashboard hero stops fighting a near-complete
  // checklist for attention. .
  const overallPct = project.complete / Math.max(1, project.total)
  const [open, setOpen] = useState(!(requiredDone || overallPct >= 0.8))
  useClaimNextStep('setup', open && nextRequiredId !== null)

  if (!open) {
    const collapsedCopy = allDone
      ? <><Sign char="✓" className="mr-1" />Setup complete</>
      : requiredDone
        ? <><Sign char="✓" className="mr-1" />All set. Optional integrations are available.</>
        : `Set up: ${setupCountLabel(project)}`
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`mb-4 inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-2xs motion-safe:transition-opacity ${
          allDone || requiredDone
            ? CHIP_TONE.ok
            : CHIP_TONE.warn
        } hover:brightness-110`}
        aria-label="Show setup checklist"
      >
        <span className="font-medium">{collapsedCopy}</span>
        <span className="text-2xs text-fg-muted">expand</span>
      </button>
    )
  }

  return (
    <div className={`mb-4 rounded-md border ${requiredDone ? 'border-ok/30 bg-ok-muted/10' : 'border-warn/30 bg-warn/5'}`}>
      <div className="flex items-center justify-between gap-3 border-b border-edge-subtle px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={`text-xs font-semibold ${requiredDone ? 'text-ok-foreground' : 'text-warn-foreground'}`}>
              {requiredDone ? 'Setup complete' : 'Finish setting up Mushi Mushi'}
            </span>
            {/* One count everywhere: "4/10 done · 75% required" sat beside "3 of 4"
                in the header and "Set up · 3/4" in the sidebar (2026-10-28). */}
            <span className="text-2xs text-fg-muted" data-testid="setup-checklist-count">
              {setupCountLabel(project)}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-fg-muted truncate">
            {requiredDone
              ? 'Optional extras below: Mushi Mushi can open fixes for you, or use your own AI key.'
              : `App: ${project.project_name}`}
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {onRefresh && (
            <RefreshIconButton onClick={onRefresh} label="Refresh setup status" />
          )}
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="text-2xs text-fg-muted hover:text-fg-secondary"
            aria-label="Collapse setup checklist"
          >
            Hide
          </button>
        </div>
      </div>

      {/* progress bar */}
      <div className="px-3 pt-2">
        <div className="h-1 w-full overflow-hidden rounded-sm bg-surface-overlay">
          <div
            className={`h-full ${requiredDone ? 'bg-ok' : 'bg-warn'}`}
            style={{ width: `${Math.max(2, pct)}%` }}
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          />
        </div>
      </div>

      {/* The count above is of the required steps, so those are the rows
          under it. "2 of 4 done" over ten rows did not add up (re-audit
          2026-11-11); the optional ones sit apart, named as not counted. */}
      <ol className="space-y-1 p-3" data-testid="setup-required-steps">
        {requiredSteps(project).map(step => (
          <ChecklistRow
            key={step.id}
            step={step}
            current={step.id === nextRequiredId}
            adminEndpointHost={adminEndpointHost}
            projectId={project.project_id}
          />
        ))}
      </ol>
      {optionalSteps(project).length > 0 && (
        <details className="border-t border-edge-subtle px-3 py-2" open={requiredDone} data-testid="setup-optional-steps">
          <summary className="cursor-pointer select-none text-2xs text-fg-muted hover:text-fg-secondary">
            {optionalLabel(project)}
          </summary>
          <ol className="mt-1 space-y-1">
            {optionalSteps(project).map(step => (
              <ChecklistRow
                key={step.id}
                step={step}
                current={step.id === nextRequiredId}
                adminEndpointHost={adminEndpointHost}
                projectId={project.project_id}
              />
            ))}
          </ol>
        </details>
      )}
    </div>
  )
}

/** The steps the "N of M done" count is about. An older API with no `required` flags counts every step. */
function requiredSteps(project: SetupProject): SetupStep[] {
  const required = project.steps.filter((s) => s.required)
  return required.length > 0 ? required : project.steps
}

function optionalSteps(project: SetupProject): SetupStep[] {
  return project.steps.some((s) => s.required) ? project.steps.filter((s) => !s.required) : []
}

/**
 * "Optional: 2 of 6 on", also beside Set up's "More to connect". It read "6 optional extras, not counted above (2 on)",
 * which the owner's walkthrough could not parse (2026-11-17).
 */
export function optionalLabel(project: Pick<SetupProject, 'steps'>): string {
  const extras = optionalSteps(project as SetupProject)
  const done = extras.filter((s) => s.complete).length
  return `Optional: ${done} of ${extras.length} on`
}

function WizardChecklist({ project, requiredDone, pct, nextRequiredId, adminEndpointHost, extrasOnly }: InternalProps) {
  useClaimNextStep('setup', nextRequiredId !== null)
  const { canEditProject } = useEntitlements()
  // On Set up the rail already counts the required steps; a second count
  // and progress bar here made three trackers (first-time user test).
  if (extrasOnly) {
    return (
      <ListRows data-testid="setup-extras" aria-label="Optional tools">
        {project.steps.filter((step) => !step.required).map((step) => (
          <ListRow
            key={step.id}
            data-testid={`setup-extra-${step.id}`}
            data={{ 'step-done': step.complete ? 'true' : undefined }}
            mark={<span aria-hidden="true" className="flex size-6 items-center justify-center"><ExtraSign id={step.id} /></span>}
            title={
              <span className="flex flex-wrap items-center gap-x-2 font-semibold">
                {stepLabel(step)}
                <StatusPill status={step.complete ? 'passed' : 'idle'} label={step.complete ? 'On' : 'Off'} />
              </span>
            }
            sub={<span className="block whitespace-normal">{step.description}</span>}
            actions={
              canEditProject && !step.complete && step.cta_label ? (
                <Btn kind="open" size="sm" variant="ghost" to={step.cta_to}>
                  {step.cta_label}
                </Btn>
              ) : null
            }
          />
        ))}
      </ListRows>
    )
  }
  return (
    <div className="space-y-3">
      <Card  className="px-3 py-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-fg">
            {requiredDone ? 'You\u2019re set up' : 'Setup progress'}
          </span>
          <span className="text-2xs text-fg-muted" data-testid="setup-checklist-count">
            {setupCountLabel(project)}
          </span>
        </div>
        <div className="mt-2 h-1 w-full overflow-hidden rounded-sm bg-surface-overlay">
          <div
            className={`h-full ${requiredDone ? 'bg-ok' : 'bg-brand'}`}
            style={{ width: `${Math.max(2, pct)}%` }}
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          />
        </div>
      </Card>

      <ol className="space-y-2" data-testid="setup-required-steps">
        {requiredSteps(project).map(step => (
          <li key={step.id}>
            <ChecklistCard
              step={step}
              current={step.id === nextRequiredId}
              adminEndpointHost={adminEndpointHost}
              projectId={project.project_id}
            />
          </li>
        ))}
      </ol>
      {optionalSteps(project).length > 0 && (
        <div className="space-y-2" data-testid="setup-optional-steps">
          <p className="text-xs text-fg-muted">{optionalLabel(project)}</p>
          <ol className="space-y-2">
            {optionalSteps(project).map(step => (
              <li key={step.id}>
                <ChecklistCard
                  step={step}
                  current={step.id === nextRequiredId}
                  adminEndpointHost={adminEndpointHost}
                  projectId={project.project_id}
                />
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  )
}

/**
 * Diagnostic copy for the `sdk_installed` row. Returns:
 *   - `null` when the step has no diagnostic envelope (older deploys)
 *   - `{ tone: 'ok' }` when the SDK has been seen on this admin's backend
 *   - `{ tone: 'warn' }` when the SDK was seen, but on a DIFFERENT backend
 *   - `{ tone: 'info' }` when the step is incomplete and the SDK has never
 *     been seen anywhere — gives users an explicit "we are still waiting"
 *     state instead of letting an incomplete step look like a silent bug.
 *
 * Tone drives both color and copy so the single signal that matters most —
 * "is your SDK actually reaching this backend?" — is visible at a glance.
 */
/** @internal Exported for tests. */
export function buildSdkDiagnostic(
  step: SetupStep,
  adminEndpointHost: string | null | undefined,
): { tone: 'ok' | 'warn' | 'info'; lines: string[] } | null {
  if (step.id !== 'sdk_installed' || !step.diagnostic) return null
  const { last_sdk_seen_at, last_sdk_origin, last_sdk_endpoint_host, last_sdk_user_agent } =
    step.diagnostic

  // UW-KEY: the app still sends a key that was revoked or replaced. Its reports are refused, so
  // "never been used" (and "add the report button") was the wrong advice.
  const revokedAt = step.diagnostic.revoked_key_seen_at
  if (revokedAt) {
    return {
      tone: 'warn',
      lines: [
        `A revoked key is still in use (last seen ${formatRelativeTime(revokedAt) ?? 'recently'}). Put the new key in your app and deploy it; reports sent meanwhile wait on the device.`,
      ],
    }
  }

  if (!last_sdk_seen_at) {
    if (step.complete) return null
    return {
      tone: 'info',
      lines: [
        'API key has never been used. After dropping the widget into your app, load any page once to register the SDK.',
      ],
    }
  }

  const seenAgo = formatRelativeTime(last_sdk_seen_at) ?? 'recently'
  const originLabel = last_sdk_origin ?? 'an unknown origin'
  const platformBits: string[] = []
  if (last_sdk_user_agent) {
    // Pull the first space-token (e.g. `Mozilla/5.0`) plus a hint at the
    // browser/runtime if we can spot one. Keeps the line scannable.
    const ua = last_sdk_user_agent
    const hint =
      /CapacitorWebView/i.test(ua) ? 'iOS / Capacitor'
      : /Mushi-Capacitor/i.test(ua) ? 'Capacitor SDK'
      : /Chrome\/(\d+)/.exec(ua)?.[0]
      ?? /Firefox\/(\d+)/.exec(ua)?.[0]
      ?? /Safari\/(\d+)/.exec(ua)?.[0]
      ?? null
    if (hint) platformBits.push(hint)
  }
  const platformSuffix = platformBits.length ? ` (${platformBits.join(', ')})` : ''

  // Mismatch detection: only warn when we have BOTH sides of the comparison.
  // Otherwise we'd false-positive on older deploys where the admin host
  // wasn't yet emitted.
  const haveBoth = Boolean(adminEndpointHost && last_sdk_endpoint_host)
  const hostsMatch = haveBoth && adminEndpointHost === last_sdk_endpoint_host

  if (haveBoth && !hostsMatch) {
    return {
      tone: 'warn',
      lines: [
        `SDK was last seen ${seenAgo} from ${originLabel}${platformSuffix}, but it is talking to ${last_sdk_endpoint_host}.`,
        `This admin reads from ${adminEndpointHost}. Point the SDK's NEXT_PUBLIC_MUSHI_API_ENDPOINT (or equivalent) at ${adminEndpointHost} so reports land here.`,
      ],
    }
  }

  return {
    tone: 'ok',
    lines: [`SDK was last seen ${seenAgo} from ${originLabel}${platformSuffix}.`],
  }
}

function SdkDiagnostic({ tone, lines }: { tone: 'ok' | 'warn' | 'info'; lines: string[] }) {
  const palette =
    tone === 'warn'
      ? CHIP_TONE.warn
      : tone === 'ok'
        ? CHIP_TONE.ok
        : 'border-edge-subtle bg-surface-overlay/40 text-fg-secondary'
  const label = tone === 'warn' ? 'Wrong server' : 'App check-in'
  return (
    <div className={`mt-1.5 rounded-sm border px-2 py-1 text-2xs ${palette}`}>
      <span className="mr-1.5 font-semibold uppercase tracking-wider">{label}</span>
      {lines.map((line, i) => (
        <p key={i} className={i === 0 ? 'inline' : 'mt-0.5'}>
          {line}
        </p>
      ))}
    </div>
  )
}

/** The step's name; an optional step already carries the OPTIONAL chip, so no "(optional)" twice. */
function stepLabel(step: SetupStep): string {
  return step.required ? step.label : step.label.replace(/\s*\(optional\)\s*$/i, '')
}

/** The sdk_installed step's Fix button and, once pressed, the SDK health panel with its fixes. */
function useSdkFix(step: SetupStep, projectId: string) {
  const [open, setOpen] = useState(false)
  if (step.id !== 'sdk_installed' || step.complete || !projectId) return { button: null, panel: null }
  // Never checked in: steps to take, not a fault ("Fix it" read as broken on a new app).
  const neverSeen = !step.diagnostic?.last_sdk_seen_at
  return {
    button: (
      <Btn kind="open" glyph="down" size="sm" variant={open ? 'ghost' : 'primary'} className="shrink-0" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? 'Hide' : neverSeen ? 'Show me how' : 'Fix it'}
      </Btn>
    ),
    panel: open ? (
      <div className="mt-2">
        <SdkHealthPanel projectId={projectId} bare />
      </div>
    ) : null,
  }
}

function ChecklistRow({
  step,
  current,
  adminEndpointHost,
  projectId,
}: {
  step: SetupStep
  current?: boolean
  adminEndpointHost?: string | null
  projectId: string
}) {
  const diag = buildSdkDiagnostic(step, adminEndpointHost)
  const fix = useSdkFix(step, projectId)
  const { canEditProject } = useEntitlements()
  return (
    // On a phone the button goes under the words: beside them, the current step was a 130 px column (walk of 2026-12-27).
    <li className={`flex items-start gap-2.5 rounded-sm px-1.5 py-1 motion-safe:transition-opacity ${
      current ? 'bg-brand/5 ring-1 ring-brand/30 max-sm:flex-wrap' : 'hover:bg-surface-overlay/40'
    }`}>
      <StepIcon complete={step.complete} required={step.required} current={current} />
      <div className={`min-w-0 flex-1 ${current ? 'max-sm:basis-[calc(100%-3rem)]' : ''}`}>
        <div className="flex flex-wrap items-center gap-x-2">
          <span className={`text-xs ${step.complete ? 'text-fg-secondary line-through' : 'text-fg'}`}>
            {stepLabel(step)}
          </span>
          {current && (
            <Badge tone="info">do this next</Badge>
          )}
          {!step.required && !current && (
            <span className="rounded-sm bg-surface-raised px-1 py-px text-2xs text-fg-faint">
              optional
            </span>
          )}
        </div>
        <p className={`text-xs text-fg-muted ${current ? 'sm:truncate' : 'truncate'}`}>{step.description}</p>
        {diag && <SdkDiagnostic tone={diag.tone} lines={diag.lines} />}
        {fix.panel}
      </div>
      {fix.button ? <span className="shrink-0 max-sm:pl-7">{fix.button}</span> : null}
      {/* One action per row: the fix button when there is one, else the step's link. */}
      {canEditProject && !step.complete && step.cta_label && !fix.button && (
        <Link
          to={step.cta_to}
          className="shrink-0 text-2xs text-accent-foreground hover:text-accent"
        >
          {step.cta_label} →
        </Link>
      )}
    </li>
  )
}

function ChecklistCard({
  step,
  current,
  adminEndpointHost,
  projectId,
}: {
  step: SetupStep
  current?: boolean
  adminEndpointHost?: string | null
  projectId: string
}) {
  const diag = buildSdkDiagnostic(step, adminEndpointHost)
  const fix = useSdkFix(step, projectId)
  const { canEditProject } = useEntitlements()
  return (
    // A done step is said once, by the ✓: no green fill and no "done" chip.
    <div data-step-done={step.complete ? 'true' : undefined} className={`rounded-md border p-3 motion-safe:transition-[transform,opacity] ${
      step.complete
        ? 'border-edge-subtle bg-surface-raised/30'
        : current
          ? 'border-brand/40 bg-brand/5 ring-2 ring-brand/40'
          : step.required
            ? 'border-brand/30 bg-brand/5'
            : 'border-edge-subtle bg-surface-raised/30'
    }`}>
      <div className="flex items-start gap-3">
        <StepIcon complete={step.complete} required={step.required} current={current} large />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className={`text-sm font-medium ${step.complete ? 'text-fg-secondary' : 'text-fg'}`}>
              {stepLabel(step)}
            </h4>
            {current && (
              <span className="rounded-sm bg-brand text-brand-fg px-1.5 py-0.5 text-2xs font-semibold">
                do this next
              </span>
            )}
            {/* Wizard cards sit under "Optional: N of M on" or the extras
                tab's "All optional" guide: no per-card "optional" chip. */}
          </div>
          <p className="mt-1 text-xs text-fg-muted">{step.description}</p>
          {diag && <SdkDiagnostic tone={diag.tone} lines={diag.lines} />}
          {fix.panel}
        </div>
        {fix.button}
        {canEditProject && !step.complete && step.cta_label && !fix.button && (
          <Link
            to={step.cta_to}
            className="shrink-0 inline-flex items-center gap-1 rounded-sm bg-brand px-2.5 py-1 text-xs font-medium text-brand-fg hover:bg-brand-hover motion-safe:transition-opacity"
          >
            {step.cta_label}
          </Link>
        )}
      </div>
    </div>
  )
}

function StepIcon({
  complete,
  required,
  current,
  large,
}: { complete: boolean; required: boolean; current?: boolean; large?: boolean }) {
  const size = large ? 'h-5 w-5 text-xs' : 'h-4 w-4 text-2xs'
  if (complete) {
    return (
      <span className={`${size} mt-0.5 inline-flex items-center justify-center rounded-full bg-ok text-ok-fg shrink-0`}>
        <Sign char="✓" label="Done" />
      </span>
    )
  }
  if (current) {
    return (
      <span
        className={`${size} mt-0.5 inline-flex items-center justify-center rounded-full bg-brand text-brand-fg shrink-0 motion-safe:animate-pulse`}
        aria-label="Current step"
      >
        →
      </span>
    )
  }
  return (
    <span
      className={`${size} mt-0.5 inline-flex items-center justify-center rounded-full border ${required ? 'border-brand text-brand' : 'border-edge text-fg-faint'} shrink-0`}
    >
      <Sign char="○" />
    </span>
  )
}
