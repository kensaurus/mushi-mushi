/**
 * FILE: apps/admin/src/components/fixes/FixStopsAndon.tsx
 * PURPOSE: The Fixes queue's andon (ADR 0092, ADR 0131 N3, plan B4): what holds or stops fixes
 *          for this app, one row per cause: why, how many, since when, a mark (stopped ✕,
 *          held ◷), and one decision for that cause. When nothing is held or stopped, one
 *          line (`quiet`): whether fixes are paused, and the way to pause them, so "stop the
 *          agents" is always one press away (newcomer test, 2026-12-27). That line shows only
 *          what was read: a failed read says nothing.
 *
 *            stopped (an open safety stop)   Reset: resets every open stop of that cause, with
 *                                            the person's reason (POST …/safety/stops/:id/reset)
 *            held (the quality gate, 0102)   Open the oldest: the oldest held fix's bug page
 *
 *          With one cause, its Reset is the filled button beside the heading: starting fixes again is what
 *          a person comes for. With more, each row has its own, outlined (ADR 0130 §7: no filled button in
 *          a row). While a stop is on, the pause buttons are plain, not red (console walk, 2027-01-01).
 *
 *          Beside each decision, "Pause …" turns on the one pause switch that stops the cause
 *          (shown once per switch, on the first row it stops: causes share switches),
 *          and "Pause all fixes" turns on New fixes, Coding agents and Merges (AI calls stay as
 *          they are: that switch also stops triage). Both write PUT …/safety/switches, which
 *          takes every flag, so the current flags are read first (GET …/safety) and only the
 *          asked-for ones change: a pause the owner set by hand is never turned off here.
 *          The read also says whether this person may change them (owner or admin, signed in);
 *          if not, only the links show. Every change asks for a reason first (the audit log).
 *
 *          Which switch stops which cause (the narrowest that stops it):
 *            regressions      Merges          merged fixes broke things: stop merging
 *            failure_streak   Coding agents   fixes keep failing: stop agents starting work
 *            spend_spike      Coding agents   AI spend: the agents are the spend a fix makes;
 *            spend_ceiling    Coding agents     AI calls (triage too) is left to Safety stops
 *            a held check     New fixes       fixes keep failing this check: queue no more
 *          An open safety stop already pauses its scope until reset; its switch keeps the cause
 *          paused after the reset, until a person turns it off.
 *          Data: `stops` and `held` on GET /v1/admin/fixes/queue (_shared/fix-queue-stops.ts).
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { StatusWord } from '../ui/StatusWord'
import { StatusMark } from '../signal/StatusMark'
import { Btn } from '../ui'
import { FixStartLine } from './FixStartLine'
import { PromptDialog } from '../ConfirmDialog'
import { consoleDate } from '../../lib/format'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { reportDetailPath } from '../../lib/reportUrl'
import { pausedByStops, SWITCH_LABELS, type SafetyStop, type SwitchState } from '../../lib/safetyStops'
import { useToast } from '../../lib/toast'
import { useFocusRefresh } from '../../lib/useFocusRefresh'

export interface OpenStopGroup {
  cause: string
  count: number
  since: string
}

/** Open fixes the quality gate holds, by the check that failed (fix-queue-stops.ts HeldGroup). */
export interface HeldGroup {
  check: string
  count: number
  since: string
  reportId: string | null
}

type SwitchKey = 'dispatch' | 'fix' | 'merge' | 'llm'

/** What paused the fixes, in plain words (safety_stops.cause, migration 20261202230000). */
const STOP_CAUSE_LABEL: Readonly<Record<string, string>> = {
  regressions: 'Merged fixes broke things',
  spend_spike: 'AI spend jumped far above usual',
  spend_ceiling: 'AI spend reached its ceiling',
  failure_streak: 'Fixes failed many times in a row',
}

/** Why the quality gate holds a fix, in plain words (quality-gate.ts QualityCheckId). */
const HELD_CHECK_LABEL: Readonly<Record<string, string>> = {
  model: 'The model may not ship this here',
  risk: 'A risky change',
  title: 'The pull request title says nothing',
  ai_review: 'The AI review says do not merge',
  design_rules: 'It breaks the design rules',
  screens: 'Screens got worse',
  journey: 'A first-time visitor got stuck',
  guard: 'The test does not prove the fix',
}

/** The switch that stops each stop cause (see the header). */
const STOP_CAUSE_SWITCH: Readonly<Record<string, SwitchKey>> = {
  regressions: 'merge',
  failure_streak: 'fix',
  spend_spike: 'fix',
  spend_ceiling: 'fix',
}

/** What a pause stops, in its confirm dialog. */
const PAUSE_WHAT: Readonly<Record<SwitchKey, string>> = {
  dispatch: 'No new fix is queued, by a person, a key or the automatic fixer.',
  fix: 'Cloud agents and local lanes do not start work.',
  merge: 'No fix is merged, not even one you ask for.',
  llm: 'No triage, fix or chat calls to an AI model.',
}

/** A held check: queue no more fixes. */
const HELD_SWITCH: SwitchKey = 'dispatch'
/** Every switch that can hold a fix up, for saying what is paused. */
const ANY_SWITCH: readonly SwitchKey[] = ['dispatch', 'fix', 'merge', 'llm']
/** "Pause all fixes": every switch a fix goes through. */
const ALL_FIX_SWITCHES: readonly SwitchKey[] = ['dispatch', 'fix', 'merge']

/** @internal Exported for tests. */
export function stopCauseLabel(cause: string): string {
  return STOP_CAUSE_LABEL[cause] ?? 'Paused for safety'
}

/** @internal Exported for tests. */
export function heldCheckLabel(check: string): string {
  return HELD_CHECK_LABEL[check] ?? 'Held by the quality gate'
}

/** @internal Exported for tests. The switch a stop cause turns on; unknown causes stop new fixes. */
export function switchForStopCause(cause: string): SwitchKey {
  return STOP_CAUSE_SWITCH[cause] ?? 'dispatch'
}

/** "merges", "AI calls" (an acronym keeps its capitals). */
function inSentence(k: SwitchKey): string {
  const l = SWITCH_LABELS[k].label
  return /^[A-Z]{2}/.test(l) ? l : l.charAt(0).toLowerCase() + l.slice(1)
}

function pauseLabel(k: SwitchKey): string {
  return `Pause ${inSentence(k)}`
}

/** @internal Exported for tests. The PUT body: the current flags, with `on` turned on. Never turns one off. */
export function switchesWith(current: SwitchState, on: readonly SwitchKey[], reason: string): Record<SwitchKey, boolean> & { reason: string } {
  const next = { dispatch: current.dispatch, fix: current.fix, merge: current.merge, llm: current.llm }
  for (const k of on) next[k] = true
  return { ...next, reason }
}

interface SafetyRead {
  canManage: boolean
  switches: { project: SwitchState; /** Paused for every app, by Mushi Mushi's operator: it wins over the app's own. */ platform?: SwitchState | null }
  stops: SafetyStop[]
}

type Pending =
  | { kind: 'pause'; on: readonly SwitchKey[]; title: string; body: string; reason: string; destructive: boolean }
  | { kind: 'reset'; cause: string; ids: string[] }

export function FixStopsAndon({
  stops,
  held,
  projectId,
  onChanged,
  quiet = false,
  now,
}: {
  stops: readonly OpenStopGroup[] | null | undefined
  held?: readonly HeldGroup[] | null
  projectId?: string | null
  /** After a change: read the queue again. */
  onChanged?: () => void
  /** Nothing is stopped or held: still say whether fixes are paused. */
  quiet?: boolean
  now?: Date
}) {
  const toast = useToast()
  const stopRows = stops ?? []
  const heldRows = held ?? []
  const any = stopRows.length + heldRows.length > 0
  const [safety, setSafety] = useState<SafetyRead | null>(null)
  /** The first read of the switches has not ended: who may change them is not known yet. */
  const [reading, setReading] = useState(true)
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)

  // The switches and who may change them: read only while the strip shows something.
  useEffect(() => {
    if (!(any || quiet) || !projectId) return
    let live = true
    void apiFetch<SafetyRead>(`/v1/admin/projects/${projectId}/safety`).then((res) => {
      if (!live) return
      setSafety(res.ok && res.data ? res.data : null)
      setReading(false)
    })
    return () => {
      live = false
    }
  }, [any, quiet, projectId, version])
  // Someone else can pause while this page is open: read again when the person comes back to it.
  useFocusRefresh(() => setVersion((v) => v + 1), { enabled: (any || quiet) && Boolean(projectId) })

  if (!any && !quiet) return null

  const base = projectId ? `/v1/admin/projects/${projectId}/safety` : null
  // Until the read ends the controls are drawn unseen (visibility: hidden, so out of reach for every
  // reader and key), and the queue under the strip stays where it is when they show.
  const unseen = Boolean(base) && reading
  const manage = unseen || Boolean(base && safety?.canManage)
  const current = safety?.switches?.project
  const paused = (ks: readonly SwitchKey[]) => !!current && ks.every((k) => current[k])
  const allPaused = paused(ALL_FIX_SWITCHES)

  async function run(p: Pending, reason: string) {
    if (!base || !current) return
    setBusy(true)
    let ok = true
    let message: string | undefined
    let reset = 0
    if (p.kind === 'pause') {
      // All four switches are sent, so start from what they are now: an old read would undo another person's pause.
      const read = await apiFetch<SafetyRead>(base)
      const newest = read.ok ? read.data?.switches?.project : null
      if (newest) {
        const res = await apiFetchMutate(`${base}/switches`, { method: 'PUT', body: JSON.stringify(switchesWith(newest, p.on, reason)) })
        ok = res.ok
        message = res.error?.message
      } else {
        ok = false
        message = 'What is paused now could not be read, so nothing was changed. Try again in a minute.'
      }
    } else {
      for (const id of p.ids) {
        const res = await apiFetchMutate(`${base}/stops/${id}/reset`, { method: 'POST', body: JSON.stringify({ reason }) })
        if (!res.ok) {
          ok = false
          message = res.error?.message
          break
        }
        reset += 1
      }
    }
    setBusy(false)
    // Refused: the dialog stays with what was typed, for the stops that are still on.
    setPending(ok ? null : p.kind === 'reset' ? { ...p, ids: p.ids.slice(reset) } : p)
    if (ok) toast.success(p.kind === 'pause' ? 'Paused.' : 'Stops reset.')
    else if (p.kind === 'reset' && reset > 0) {
      const left = p.ids.length - reset
      toast.warn(`Reset ${reset} of ${p.ids.length} stops`, `${message ?? 'The request failed.'} ${left} more ${left === 1 ? 'is' : 'are'} still on.`)
    } else toast.error('Not saved', message ?? 'Try again in a minute.')
    setVersion((v) => v + 1)
    onChanged?.()
  }

  const pauseKind = stopRows.length > 0 ? 'quiet' : 'destructive'
  // Several causes share one switch: its control shows once, on the first row it stops (group repeats).
  const shownSwitches = new Set<SwitchKey>()
  function pauseButton(on: readonly SwitchKey[], cause: string, testId: string) {
    if (!manage || shownSwitches.has(on[0]!)) return null
    shownSwitches.add(on[0]!)
    if (paused(on)) {
      return (
        <span className="inline-flex items-center gap-1 text-2xs text-fg-muted" data-testid={`${testId}-paused`}>
          <StatusMark status="cancelled" />
          {SWITCH_LABELS[on[0]!].label} paused
        </span>
      )
    }
    return (
      <Btn
        kind={pauseKind}
        glyph="stop"
        variant="link"
        size="sm"
        data-testid={testId}
        onClick={() =>
          setPending({
            kind: 'pause',
            on,
            title: `${pauseLabel(on[0]!)}?`,
            body: `${PAUSE_WHAT[on[0]!]} It stays paused until a person turns it back on in Safety stops.`,
            reason: `Paused from the Fixes queue: ${cause}.`,
            destructive: false,
          })
        }
      >
        {pauseLabel(on[0]!)}
      </Btn>
    )
  }

  const pauseAll = (
    <Btn
      kind={pauseKind}
      glyph="stop"
      variant="ghost"
      size="sm"
      data-testid="fix-stops-andon-stop-all"
      onClick={() =>
        setPending({
          kind: 'pause',
          on: ALL_FIX_SWITCHES,
          title: 'Pause all fixes for this app?',
          body: 'No new fix is queued, no coding agent starts and no fix is merged, until a person turns them back on. New bugs still come in and are still sorted.',
          reason: 'Paused all fixes from the Fixes queue.',
          destructive: true,
        })
      }
    >
      Pause all fixes
    </Btn>
  )
  const dialogs = (
    <>
      {pending?.kind === 'pause' && (
        <PromptDialog
          title={pending.title}
          body={pending.body}
          label="Why?"
          defaultValue={pending.reason}
          confirmLabel={pending.destructive ? 'Pause all fixes' : 'Pause'}
          confirmKind="destructive"
          loading={busy}
          validate={(v) => (v.length < 5 ? 'Say why in a few words (at least 5 characters).' : null)}
          onConfirm={(reason) => run(pending, reason)}
          onCancel={() => setPending(null)}
        />
      )}
      {pending?.kind === 'reset' && (
        <PromptDialog
          title={`Reset: ${stopCauseLabel(pending.cause)}?`}
          body={pending.ids.length === 1 ? 'Automatic work this stop paused starts again.' : `Automatic work these ${pending.ids.length} stops paused starts again.`}
          label="Why is it safe to resume?"
          placeholder="For example: the CI runner was broken, it is fixed now."
          confirmLabel="Reset and resume"
          confirmKind="save"
          loading={busy}
          validate={(v) => (v.length < 5 ? 'Say why it is safe to resume (at least 5 characters).' : null)}
          onConfirm={(reason) => run(pending, reason)}
          onCancel={() => setPending(null)}
        />
      )}
    </>
  )

  if (!any) {
    const on = (s: SwitchState | null | undefined) => (s ? ANY_SWITCH.filter((k) => s[k]) : [])
    const off = on(current)
    const everyApp = on(safety?.switches?.platform)
    // The queue's own list of stops can fail to load while this read answers.
    const stopped = pausedByStops(safety?.stops ?? [])
    const list = (ks: readonly SwitchKey[]) => ks.map(inSentence).join(', ')
    const said = everyApp.length
      ? `Paused by Mushi Mushi for every app: ${list(everyApp)}`
      : stopped ? `${stopped} by a safety stop` : allPaused ? 'All fixes are paused' : off.length ? `Paused: ${list(off)}` : 'Fixes are not paused'
    if (!reading && !current) return null
    return (
      <section aria-label="Pause fixes" className={`flex min-h-8 flex-wrap items-center gap-x-3 text-sm ${reading ? 'invisible' : ''}`} data-testid="fix-pause-line">
        <span className="inline-flex items-center gap-1.5 font-medium text-fg">
          <StatusMark status={everyApp.length || stopped || off.length ? 'cancelled' : 'passed'} />
          {said}
        </span>
        {/* While something is paused, Fix starts nothing: then only the pause is said. */}
        {projectId && !everyApp.length && !stopped && !off.length ? <FixStartLine projectId={projectId} /> : null}
        {manage ? (
          <span className="ml-auto flex flex-wrap items-center gap-3">
            {stopped || off.length > 0 ? <Link to="/health?view=safety" className="font-medium text-link underline-offset-2 hover:underline max-sm:min-h-10">{stopped ? 'See why' : 'Turn back on'}</Link> : null}
            {allPaused ? null : pauseAll}
          </span>
        ) : everyApp.length ? null : <span className="text-fg-secondary" data-testid="fix-pause-who">An owner or admin can {stopped ? 'reset it' : off.length ? 'turn them back on' : 'pause them'}.</span>}
        {dialogs}
      </section>
    )
  }

  const resetButton = (cause: string, variant: 'primary' | 'ghost') => {
    const ids = (safety?.stops ?? []).filter((x) => !x.reset_at && x.cause === cause).map((x) => x.id)
    if (!manage || ids.length === 0) return null
    return (
      <Btn kind="save" glyph="undo" variant={variant} size="sm" data-testid={`fix-stops-andon-reset-${cause}`} onClick={() => setPending({ kind: 'reset', cause, ids })}>
        Reset
      </Btn>
    )
  }
  const onlyStop = stopRows.length === 1 ? stopRows[0]! : null
  // Until the stops themselves are read, only that one is on is known.
  const title = stopRows.length > 0 ? (pausedByStops(safety?.stops ?? []) ?? 'A safety stop is on') : 'Fixes are held'
  return (
    <section aria-label={title} className="layout-section" data-testid="fix-stops-andon">
      <h2 className="mb-1 flex flex-wrap items-center gap-2 text-base font-semibold text-fg">
        <StatusWord state={stopRows.length > 0 ? 'blocks' : 'needs_you'} />
        {title}
        <span className={`ml-auto flex flex-wrap items-center gap-3 ${unseen ? '[&>button]:invisible' : ''}`}>
          {stopRows.length > 0 && (
            <Link to="/health?view=safety" className="text-xs font-medium text-link underline-offset-2 hover:underline max-sm:min-h-10" data-testid="fix-stops-andon-link">
              Review and reset in Safety stops
            </Link>
          )}
          {onlyStop && resetButton(onlyStop.cause, 'primary')}
          {manage &&
            (allPaused ? (
              <span className="inline-flex items-center gap-1 text-2xs text-fg-muted" data-testid="fix-stops-andon-all-paused">
                <StatusMark status="cancelled" />
                All fixes paused
              </span>
            ) : (
              pauseAll
            ))}
        </span>
      </h2>
      <ul className={`divide-y divide-rule-subtle text-xs ${unseen ? '[&_button]:invisible' : ''}`}>
        {stopRows.map((s) => {
          const label = stopCauseLabel(s.cause)
          return (
            <li key={`stop:${s.cause}`} className="flex flex-wrap items-center gap-x-3 py-1" data-testid="fix-stops-andon-row">
              <StatusMark status="failed" />
              <span className="min-w-0 grow basis-56 font-medium text-fg">{label}</span>
              <span className="tabular-nums text-fg-secondary">
                {s.count} {s.count === 1 ? 'stop' : 'stops'}
              </span>
              <span className="text-fg-secondary">since {consoleDate(s.since, { time: true, now })}</span>
              {onlyStop ? null : resetButton(s.cause, 'ghost')}
              {pauseButton([switchForStopCause(s.cause)], label, `fix-stops-andon-pause-${s.cause}`)}
            </li>
          )
        })}
        {heldRows.map((h) => {
          const label = heldCheckLabel(h.check)
          return (
            <li key={`held:${h.check}`} className="flex flex-wrap items-center gap-x-3 py-1" data-testid="fix-stops-andon-held-row">
              <StatusMark status="waiting" />
              <span className="min-w-0 grow basis-56 font-medium text-fg">{label}</span>
              <span className="tabular-nums text-fg-secondary">{h.count} held</span>
              <span className="text-fg-secondary">since {consoleDate(h.since, { time: true, now })}</span>
              {h.reportId && (
                <Btn kind="open" variant="link" size="sm" to={reportDetailPath(h.reportId, projectId ?? null, { from: 'fixes' })} data-testid={`fix-stops-andon-open-${h.check}`}>
                  Open the oldest
                </Btn>
              )}
              {pauseButton([HELD_SWITCH], label, `fix-stops-andon-pause-held-${h.check}`)}
            </li>
          )
        })}
      </ul>
      {dialogs}
    </section>
  )
}
