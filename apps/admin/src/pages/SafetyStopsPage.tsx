/**
 * FILE: apps/admin/src/pages/SafetyStopsPage.tsx
 * PURPOSE: Health > Safety stops (ADR 0092). Shows why Mushi paused automatic
 *          work for this app, lets an owner or admin reset a stop with a
 *          reason, pause fixes, merges or AI calls by hand, tune when Mushi
 *          stops, and read the behaviour trend in plain words. The Mushi
 *          operator also sees the platform switches. Every change is checked
 *          again and audited on the server (routes/safety.ts).
 */
import { saveSetting, useSettingMarks, type SettingMarks } from '../lib/settingMarks'
import { SettingMarkChip } from '../components/settings/SettingMarkChip'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import { NoAppState } from '../components/NoAppState'
import { useEffect, useState, type ReactNode } from 'react'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PageLoadError } from '../components/PageLoadError'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { Btn, Input, Section, Textarea } from '../components/ui'
import { PageStatus } from '../components/ui/page-status'
import { StatusGlyph } from '../components/signal/StatusGlyph'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageData } from '../lib/usePageData'
import { apiFetchMutate } from '../lib/supabase'
import { useToast } from '../lib/toast'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { consoleDate } from '../lib/format'
import {
  SWITCH_LABELS,
  THRESHOLD_LABELS,
  cfrRateWords,
  cfrSourceWord,
  changeFailureSummary,
  checkThreshold,
  driftRows,
  driftSummary,
  earlyChanges,
  operatorsOnlyNote,
  openStops,
  lastChangeLine,
  parseWidgetVersions,
  ringStatusLine,
  safetyStatusLine,
  scopeLabel,
  widgetStatusLine,
  type ReleaseFlagView,
  type ReleaseRingView,
  type ReleaseStage,
  type SafetyStop,
  type SafetyView,
  type SwitchState,
  type WidgetSwitchState,
} from '../lib/safetyStops'
import { HelpNote } from '../components/ui/HelpNote'
import { Details } from '../components/ui/Details'

const STAGE_WORDS: Record<ReleaseStage, string> = { off: 'Off', ring0: 'Early access only', everyone: 'Everyone' }

/** A release flag's code name in words: "scan_closes_advisory" -> "Scan closes advisory". */
function flagTitle(name: string): string {
  const words = name.replace(/[_-]+/g, ' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : name
}

/** ADR 0122: "Get Mushi changes first", and what that means right now. */
function RingEditor({ ring, canEdit, onSave }: { ring: ReleaseRingView; canEdit: boolean; onSave: (value: 0 | 1, reason: string) => Promise<boolean> }) {
  const [early, setEarly] = useState(ring.value === 0)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setEarly(ring.value === 0), [ring.value])
  const changed = early !== (ring.value === 0)
  const changes = earlyChanges(ring)
  return (
    <div className="space-y-3" data-testid="safety-ring">
      <p className="text-sm text-fg" data-testid="safety-ring-status">{ringStatusLine(ring)}</p>
      <div className="flex items-start gap-2">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={early} disabled={!canEdit} onChange={(e) => setEarly(e.target.checked)} />
          <span className="font-medium text-fg">Get Mushi Mushi changes first</span>
        </label>
        {/* text walls round 3: the explanation moved behind the (i). */}
        <HelpNote label="About early access" className="mt-0.5">
          Changes to how Mushi Mushi holds, merges or reverts fixes reach this app at least a day before everyone else, so a problem shows up on apps that chose it. Off by default; turn it off any time.
        </HelpNote>
      </div>
      {changes.length > 0 && (
        // text walls round 3: each change is a name + end date; its description opens per row.
        <Details summary={`${changes.length} change${changes.length === 1 ? '' : 's'} in early access`} className="text-xs">
          <ul className="grid gap-x-4 gap-y-0.5 text-xs text-fg-secondary sm:grid-cols-2" data-testid="safety-ring-changes">
            {changes.map((f) => (
              <li key={f.name}>
                <details>
                  <summary className="cursor-pointer text-fg hover:text-fg">
                    {flagTitle(f.name)} <span className="rounded-sm border border-edge-subtle px-1 text-2xs text-fg-faint">{f.operatorsOnly ? 'operators only' : `until ${f.removeBy}`}</span>
                  </summary>
                  <p className="mt-0.5 pl-3">
                    {f.description} <span className="text-fg-faint">{f.operatorsOnly ? operatorsOnlyNote(f).trim() : `(early access until ${f.removeBy} at the latest)`}</span>
                  </p>
                </details>
              </li>
            ))}
          </ul>
        </Details>
      )}
      {canEdit && changed && (
        <div className="space-y-2">
          <Input label="Why?" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="At least 5 characters" />
          <Btn kind="save"
            size="sm"
            disabled={reason.trim().length < 5}
            loading={busy}
            onClick={async () => {
              setBusy(true)
              const saved = await onSave(early ? 0 : 1, reason.trim())
              setBusy(false)
              if (saved) setReason('')
            }}
          >
            {early ? 'Get changes first' : 'Get changes with everyone'}
          </Btn>
        </div>
      )}
    </div>
  )
}

/** The Mushi operator moves a release flag on, or pulls it back, without a deploy. */
function FlagRow({ flag, onSave, marks }: { flag: ReleaseFlagView; onSave: (stage: ReleaseStage, reason: string) => Promise<boolean>; marks?: SettingMarks | null }) {
  const [stage, setStage] = useState<ReleaseStage>(flag.stage)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setStage(flag.stage), [flag.stage])
  return (
    <li className="space-y-1 text-sm" data-testid="safety-flag">
      {/* text walls round 3: name + stage chips on one line; the description and any override note open per row. */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="font-medium text-fg">{flagTitle(flag.name)}</span>
        <span className="rounded-sm border border-edge-subtle px-1 text-2xs text-fg-secondary">Stage: {STAGE_WORDS[flag.stage]}</span>
        <span className="rounded-sm border border-edge-subtle px-1 text-2xs text-fg-secondary">{flag.override ? 'set by the operator' : 'from the code'}</span>
        <span className="rounded-sm border border-edge-subtle px-1 text-2xs text-fg-faint">{flag.operatorsOnly ? 'operators only' : `remove by ${flag.removeBy}`}</span>
        <SettingMarkChip marks={marks} keys={[`release_flag.${flag.name}`]} />
      </div>
      <details className="text-xs text-fg-secondary">
        <summary className="cursor-pointer select-none hover:text-fg">What it changes</summary>
        <p className="mt-1">
          <code className="text-2xs">{flag.name}</code> · {flag.description}
          {operatorsOnlyNote(flag)}
          {flag.override ? ` Set by the operator: ${flag.override.reason}` : ''}
        </p>
      </details>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-fg-secondary">
          Stage{' '}
          <select className="rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1 text-xs text-fg" value={stage} onChange={(e) => setStage(e.target.value as ReleaseStage)}>
            {(Object.keys(STAGE_WORDS) as ReleaseStage[]).filter((s) => !(flag.operatorsOnly && s === 'everyone')).map((s) => (
              <option key={s} value={s}>{STAGE_WORDS[s]}</option>
            ))}
          </select>
        </label>
        {stage !== flag.stage && (
          <>
            <Input label="Why?" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="At least 5 characters" />
            <Btn kind="save"
              size="sm"
              disabled={reason.trim().length < 5}
              loading={busy}
              onClick={async () => {
                setBusy(true)
                const saved = await onSave(stage, reason.trim())
                setBusy(false)
                if (saved) setReason('')
              }}
            >
              Save stage
            </Btn>
          </>
        )}
      </div>
    </li>
  )
}

const SWITCH_KEYS = ['dispatch', 'fix', 'merge', 'llm'] as const
type SwitchKey = (typeof SWITCH_KEYS)[number]

const EVENT_WORDS: Record<string, string> = {
  stop_tripped: 'Mushi Mushi stopped automatic work',
  stop_reset: 'A stop was reset',
  switch_changed: 'Pause switches changed',
  settings_changed: 'Stop thresholds changed',
  widget_switch_changed: 'Widget switch changed',
}

/** The console's own date format ("11 Dec 09:00"), never the browser's locale string (walk r8 #42). */
function when(iso: string): string {
  return consoleDate(iso, { time: true })
}

/** A switch's last change: a plain line from its state, the note behind a labelled "raw" disclosure (walk r9 #35). */
function LastChange({ state }: { state: Parameters<typeof lastChangeLine>[0] }) {
  const line = lastChangeLine(state)
  if (!line) return null
  return (
    <div className="space-y-1 text-xs text-fg-secondary" data-testid="safety-last-change">
      <p>{line.head}</p>
      {line.note ? (
        <details>
          <summary className="cursor-pointer select-none">The note left with this change (raw text)</summary>
          <p className="mt-1 whitespace-pre-wrap break-words">{line.note}</p>
        </details>
      ) : null}
    </div>
  )
}

function StopRow({ stop, canManage, onReset }: { stop: SafetyStop; canManage: boolean; onReset: (id: string, reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const short = reason.trim().length < 5
  return (
    <li className="space-y-2 bg-danger-muted/30 px-4 py-3" data-testid="safety-stop">
      <p className="flex items-start gap-1.5 text-sm font-medium text-fg">
        <StatusGlyph tone="danger" label="Stopped" className="mt-1" />
        {stop.message}
      </p>
      <p className="text-xs text-fg-secondary">
        Paused: {scopeLabel(stop.scope)} · since {when(stop.tripped_at)}
      </p>
      {canManage ? (
        <div className="space-y-2">
          <Textarea
            label="Why is it safe to resume?"
            value={reason}
            rows={2}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: the CI runner was broken, it is fixed now."
          />
          <Btn kind="save" glyph="undo"
            size="sm"
            variant="success"
            disabled={short}
            loading={busy}
            onClick={async () => {
              setBusy(true)
              await onReset(stop.id, reason.trim())
              setBusy(false)
            }}
          >
            Reset and resume
          </Btn>
        </div>
      ) : (
        <p className="text-xs text-fg-secondary">An owner or admin can reset this stop.</p>
      )}
    </li>
  )
}

function SwitchEditor({
  title,
  state,
  canEdit,
  onSave,
  testId,
}: {
  title: string
  state: SwitchState
  canEdit: boolean
  onSave: (next: Record<SwitchKey, boolean>, reason: string) => Promise<boolean>
  testId: string
}) {
  const [draft, setDraft] = useState<Record<SwitchKey, boolean>>(() => ({ dispatch: state.dispatch, fix: state.fix, merge: state.merge, llm: state.llm }))
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setDraft({ dispatch: state.dispatch, fix: state.fix, merge: state.merge, llm: state.llm }), [state.dispatch, state.fix, state.merge, state.llm])
  const changed = SWITCH_KEYS.some((k) => draft[k] !== state[k])
  return (
    <div className="space-y-3" data-testid={testId}>
      <p className="text-sm font-medium text-fg">{title}</p>
      <ul className="space-y-2">
        {SWITCH_KEYS.map((k) => (
          <li key={k}>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={draft[k]}
                disabled={!canEdit}
                onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.checked }))}
              />
              <span>
                <span className="font-medium text-fg">Pause: {SWITCH_LABELS[k].label}</span>
                <span className="block text-xs text-fg-secondary">{SWITCH_LABELS[k].hint}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <LastChange state={state} />
      {canEdit && changed && (
        <div className="space-y-2">
          <Input label="Why?" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="At least 5 characters" />
          <Btn kind="save"
            size="sm"
            disabled={reason.trim().length < 5}
            loading={busy}
            onClick={async () => {
              setBusy(true)
              const saved = await onSave(draft, reason.trim())
              setBusy(false)
              if (saved) setReason('')
            }}
          >
            Save switches
          </Btn>
        </div>
      )}
    </div>
  )
}

/**
 * The platform load freeze (Mushi operator only): while it is on, the e2e suite refuses to run
 * against production (examples/e2e-dogfood/tests/prod-guard.ts reads it from /health).
 */
function LoadFreezeEditor({ frozen, canEdit, onSave }: { frozen: boolean; canEdit: boolean; onSave: (next: boolean, reason: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(frozen)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setDraft(frozen), [frozen])
  return (
    <div className="space-y-3" data-testid="safety-load-freeze">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={draft} disabled={!canEdit} onChange={(e) => setDraft(e.target.checked)} />
        <span>
          <span className="font-medium text-fg">Load freeze: no test suites or bulk runs against production</span>
          <span className="block text-xs text-fg-secondary">
            While it is on, the end-to-end suite refuses to start against the live console. Lift it once the database has
            had a quiet day.
          </span>
        </span>
      </label>
      {canEdit && draft !== frozen && (
        <div className="space-y-2">
          <Input label="Why?" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="At least 5 characters" />
          <Btn kind={draft ? 'destructive' : 'save'}
            size="sm"
            variant={draft ? 'danger' : 'primary'}
            disabled={reason.trim().length < 5}
            loading={busy}
            onClick={async () => {
              setBusy(true)
              const saved = await onSave(draft, reason.trim())
              setBusy(false)
              if (saved) setReason('')
            }}
          >
            {draft ? 'Turn the load freeze on' : 'Lift the load freeze'}
          </Btn>
        </div>
      )}
    </div>
  )
}

/** ADR 0122: turn the SDK widget off on the app's sites, for every version or the listed ones. */
function WidgetSwitchEditor({
  title,
  state,
  canEdit,
  onSave,
  testId,
}: {
  title: string
  state: WidgetSwitchState
  canEdit: boolean
  onSave: (body: { paused: boolean; versions: string[] | null }, reason: string) => Promise<boolean>
  testId: string
}) {
  const [paused, setPaused] = useState(state.paused)
  const [versions, setVersions] = useState((state.versions ?? []).join(', '))
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const savedVersions = (state.versions ?? []).join(', ')
  useEffect(() => {
    setPaused(state.paused)
    setVersions(savedVersions)
  }, [state.paused, savedVersions])
  const parsed = parseWidgetVersions(paused ? versions : '')
  const changed = paused !== state.paused || (paused && parsed.ok && (parsed.versions ?? []).join(', ') !== savedVersions)
  return (
    <div className="space-y-3" data-testid={testId}>
      <p className="text-sm font-medium text-fg">{title}</p>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={paused} disabled={!canEdit} onChange={(e) => setPaused(e.target.checked)} />
        <span>
          <span className="font-medium text-fg">Turn the widget off</span>
          <span className="block text-xs text-fg-secondary">
            Sites stop showing it on their next page load, within about 6 minutes. Older SDK versions without this switch keep running.
          </span>
        </span>
      </label>
      {paused && (
        <Input
          label="Only these SDK versions (empty: every version)"
          value={versions}
          disabled={!canEdit}
          placeholder="1.42.0, 1.42.1"
          error={parsed.ok ? undefined : parsed.message}
          onChange={(e) => setVersions(e.target.value)}
        />
      )}
      <LastChange state={state} />
      {canEdit && changed && (
        <div className="space-y-2">
          <Input label="Why?" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="At least 5 characters" />
          <Btn kind={paused ? 'destructive' : 'save'}
            size="sm"
            variant={paused ? 'danger' : 'primary'}
            disabled={reason.trim().length < 5 || !parsed.ok}
            loading={busy}
            onClick={async () => {
              if (!parsed.ok) return
              setBusy(true)
              const saved = await onSave({ paused, versions: paused ? parsed.versions : null }, reason.trim())
              setBusy(false)
              if (saved) setReason('')
            }}
          >
            {paused ? 'Turn the widget off' : 'Turn the widget back on'}
          </Btn>
        </div>
      )}
    </div>
  )
}

function ThresholdEditor({ view, onSave }: { view: SafetyView; onSave: (patch: Record<string, number | null>) => Promise<unknown> }) {
  const keys = Object.keys(THRESHOLD_LABELS)
  const initial = () => Object.fromEntries(keys.map((k) => [k, view.thresholds[k] == null ? '' : String(view.thresholds[k])]))
  const [draft, setDraft] = useState<Record<string, string>>(initial)
  const [busy, setBusy] = useState(false)
  const checks = Object.fromEntries(keys.map((k) => [k, checkThreshold(k, draft[k] ?? '', view.bounds)]))
  const changed = keys.filter((k) => (draft[k] ?? '') !== (view.thresholds[k] == null ? '' : String(view.thresholds[k])))
  const invalid = changed.some((k) => !checks[k].ok)
  return (
    <div className="space-y-3">
      {/* One line each, the numbers in one column: seven fields in a row were 600 px of a phone (2026-12-24). */}
      <ul className="divide-y divide-rule-subtle border-b border-rule-subtle" data-testid="safety-thresholds">
        {keys.map((k) => {
          const c = checks[k]
          return (
            <li key={k} className="py-1.5">
              <div className="flex min-h-9 items-center justify-between gap-4">
                <span className="min-w-0 text-sm text-fg">{THRESHOLD_LABELS[k]}</span>
                {view.canManage ? (
                  <span className="w-24 shrink-0">
                    <Input
                      aria-label={THRESHOLD_LABELS[k]}
                      inputMode="decimal"
                      className="text-right tabular-nums"
                      value={draft[k] ?? ''}
                      placeholder={view.bounds[k]?.nullable ? 'off' : undefined}
                      aria-invalid={!c.ok}
                      aria-describedby={c.ok ? undefined : `safety-${k}-error`}
                      onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                    />
                  </span>
                ) : (
                  <span className="shrink-0 text-sm font-medium tabular-nums text-fg">{draft[k] || 'off'}</span>
                )}
              </div>
              {c.ok ? null : <p id={`safety-${k}-error`} role="alert" className="mt-1 text-right text-xs text-danger-foreground">{c.message}</p>}
            </li>
          )
        })}
      </ul>
      {/* text walls round 3: spend guidance stays on screen as one line (money copy never hides). */}
      <p className="text-xs text-fg-secondary" data-testid="safety-threshold-money">
        Empty monthly alert = off. It only alerts; to stop AI calls, set a monthly AI budget in Settings.
      </p>
      {view.canManage && changed.length > 0 && (
        <Btn kind="save"
          size="sm"
          disabled={invalid}
          loading={busy}
          onClick={async () => {
            setBusy(true)
            const patch: Record<string, number | null> = {}
            for (const k of changed) {
              const c = checks[k]
              if (c.ok) patch[k] = c.value
            }
            await onSave(patch)
            setBusy(false)
          }}
        >
          Save thresholds
        </Btn>
      )}
    </div>
  )
}

/** A number that went the wrong way: its shape, its colour and the number. */
function Worse({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-danger-foreground">
      <StatusGlyph tone="danger" label="Worse" />
      {children}
    </span>
  )
}

export function SafetyStopsPage() {
  const projectId = useActiveProjectId()
  const toast = useToast()
  const path = projectId ? `/v1/admin/projects/${projectId}/safety` : null
  const { data, loading, error, errorCode, reload } = usePageData<SafetyView>(path, { deps: [projectId] })

  const proof = useVerifyItsYou()
  const marks = useSettingMarks(projectId)

  /** True when it was saved: the editors empty the typed reason only then. */
  async function send(label: string, url: string, method: string, body: unknown, change?: string): Promise<boolean> {
    // A change that lets agents do more is refused until the person verifies it (ADR 0144).
    const res = change ? await saveSetting(proof.ask, change, () => apiFetchMutate(url, { method, body: JSON.stringify(body) })) : await apiFetchMutate(url, { method, body: JSON.stringify(body) })
    if (!res) return false
    if (res.ok) {
      toast.success(label)
      reload()
    } else {
      toast.error('Not saved', res.error?.message ?? 'Try again in a minute.')
    }
    return res.ok
  }

  if (!projectId) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        <PageHeaderBar title="Safety stops" />
        <NoAppState purpose="see its safety stops" />
      </div>
    )
  }

  const base = `/v1/admin/projects/${projectId}/safety`
  const status = data ? safetyStatusLine(data) : null
  const open = data ? openStops(data) : []

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-safety-stops">
      {proof.dialog}
      <PageHeaderBar
        title="Safety stops"
        helpTitle="About safety stops"
        helpWhatIsIt="Mushi Mushi pauses its own automatic work for an app when merged fixes keep breaking things, when AI spend jumps far above the usual, or when fixes fail many times in a row. You can also pause fixes, merges or AI calls by hand."
        helpHowToUse="Read why it stopped, fix the cause, then reset the stop with a short reason. Only an owner or admin can reset a stop or change a switch, and every change is recorded in the audit log."
        helpFlowPath="/health?view=safety"
      />
      <ReadOnlyLine />

      {error && <PageLoadError error={error} code={errorCode} resource="safety stops" onRetry={reload} />}
      {loading && !data && <p className="text-sm text-fg-secondary">Loading…</p>}

      {data && status && (
        <>
          <PageStatus ariaLabel="Safety status" tone={status.tone} sentence={status.text} data-testid="safety-status" />

          {/* The status line above already says when none is on. */}
          {open.length ? (
            <Section title="Open safety stops">
              <ul className="panel-bleed -mb-3 divide-y divide-rule-subtle border-t border-rule-subtle">
                {open.map((s) => (
                  <StopRow
                    key={s.id}
                    stop={s}
                    canManage={data.canManage}
                    onReset={(id, reason) => send('Stop reset. Automatic work resumes.', `${base}/stops/${id}/reset`, 'POST', { reason })}
                  />
                ))}
              </ul>
            </Section>
          ) : null}

          {/* What you can stop on the left, when it stops itself on the right; the record below (ADR 0147). */}
          <div className="grid grid-cols-1 items-start gap-[var(--page-gap,1.5rem)] lg:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-[var(--page-gap,1.5rem)]">
          <Section title="Pause switches">
            {/* mushi-mushi-allowlist: this app and every app side by side while each keeps 14rem, one above the other in a narrow column; no grid token does auto-fit */}
            <div className="grid gap-6 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))]">
              <SwitchEditor
                testId="safety-switches-project"
                title="This app"
                state={data.switches.project}
                canEdit={data.canManage}
                onSave={(v, reason) => send('Switches saved.', `${base}/switches`, 'PUT', { ...v, reason })}
              />
              {(data.canManagePlatform || SWITCH_KEYS.some((k) => data.switches.platform[k])) && (
                <SwitchEditor
                  testId="safety-switches-platform"
                  title="Every app (Mushi Mushi operator)"
                  state={data.switches.platform}
                  canEdit={data.canManagePlatform}
                  onSave={(v, reason) => send('Platform switches saved.', '/v1/admin/safety/platform', 'PUT', { ...v, reason })}
                />
              )}
            </div>
            {typeof data.loadFreeze === 'boolean' && (data.canManagePlatform || data.loadFreeze) && (
              <div className="mt-6">
                <LoadFreezeEditor
                  frozen={data.loadFreeze}
                  canEdit={data.canManagePlatform}
                  onSave={(next, reason) => {
                    const p = data.switches.platform
                    const body = { fix: p.fix, dispatch: p.dispatch, merge: p.merge, llm: p.llm, loadFreeze: next, reason }
                    return send(next ? 'Load freeze is on.' : 'Load freeze lifted.', '/v1/admin/safety/platform', 'PUT', body)
                  }}
                />
              </div>
            )}
          </Section>

          {data.widget && (
            <Section title="Widget on your sites">
              <p className="mb-3 text-sm text-fg" data-testid="safety-widget-status">{widgetStatusLine(data.widget)?.text}</p>
              {/* mushi-mushi-allowlist: this app and every app side by side while each keeps 14rem, one above the other in a narrow column; no grid token does auto-fit */}
              <div className="grid gap-6 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))]">
                <WidgetSwitchEditor
                  testId="safety-widget-project"
                  title="This app"
                  state={data.widget.project}
                  canEdit={data.canManage}
                  onSave={(v, reason) => send(v.paused ? 'Widget turned off.' : 'Widget turned back on.', `${base}/widget`, 'PUT', { ...v, reason })}
                />
                {(data.canManagePlatform || data.widget.platform.paused) && (
                  <WidgetSwitchEditor
                    testId="safety-widget-platform"
                    title="Every app (Mushi Mushi operator)"
                    state={data.widget.platform}
                    canEdit={data.canManagePlatform}
                    onSave={(v, reason) => send(v.paused ? 'Widget turned off on every app.' : 'Widget turned back on.', '/v1/admin/safety/platform/widget', 'PUT', { ...v, reason })}
                  />
                )}
              </div>
            </Section>
          )}

          </div>
          <div className="flex min-w-0 flex-col gap-[var(--page-gap,1.5rem)]">
          <Section title="When Mushi Mushi stops on its own">
            <ThresholdEditor key={JSON.stringify(data.thresholds)} view={data} onSave={(patch) => send('Thresholds saved.', `${base}/settings`, 'PATCH', patch)} />
          </Section>

          {data.ring && (
            <Section title="Early access to Mushi Mushi changes">
              <RingEditor ring={data.ring} canEdit={data.canManage} onSave={(value, reason) => send(value === 0 ? 'This app gets Mushi Mushi changes first.' : 'This app gets Mushi Mushi changes with everyone.', `${base}/ring`, 'PUT', { ring: value, reason }, value === 0 ? 'Early access: on' : 'Early access: off')} />
              <SettingMarkChip marks={marks.marks} keys={['release_ring']} className="mt-1" />
              {data.canManagePlatform && data.ring.flags.length > 0 && (
                <ul className="mt-4 space-y-3 border-t border-edge-subtle pt-3" data-testid="safety-flags">
                  {data.ring.flags.map((f) => (
                    <FlagRow key={f.name} flag={f} marks={marks.marks} onSave={(stage, reason) => send('Release flag saved.', `/v1/admin/safety/flags/${encodeURIComponent(f.name)}`, 'PUT', { stage, reason }, `Release flag ${f.name}: ${stage}`)} />
                  ))}
                </ul>
              )}
            </Section>
          )}

          </div>
          <Section title="Behaviour trend">
            <p className="mb-2 text-sm text-fg" data-testid="safety-drift-summary">{driftSummary(data.drift)}</p>
            {data.drift && (
              <div className="panel-bleed overflow-x-auto"><table className="w-full text-sm">
                <thead>
                  <tr className="border-y border-rule-subtle bg-surface-root text-2xs text-fg-secondary">
                    <th className="px-4 py-1.5 text-left font-semibold">Measure</th>
                    <th className="px-4 py-1.5 text-right font-semibold">Last 7 days</th>
                    <th className="px-4 py-1.5 text-right font-semibold">28 days before</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule-subtle">
                  {driftRows(data.drift).map((r) => (
                    <tr key={r.id} className="text-fg">
                      <td className="px-4 py-2">{r.label}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{r.worse ? <Worse>{r.now}</Worse> : r.now}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{r.before}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Section>

          {data.changeFailure !== undefined && (
            <Section title="Fixes that broke something">
              <p className="mb-2 text-sm text-fg" data-testid="safety-cfr-summary">{changeFailureSummary(data.changeFailure)}</p>
              {data.changeFailure && data.changeFailure.rows.length > 0 && (
                <div className="panel-bleed overflow-x-auto"><table className="w-full text-sm" data-testid="safety-cfr-table">
                  <thead>
                    <tr className="border-y border-rule-subtle bg-surface-root text-2xs text-fg-secondary">
                      <th className="px-4 py-1.5 text-left font-semibold">Model</th>
                      <th className="hidden px-4 py-1.5 text-left font-semibold sm:table-cell">Report from</th>
                      <th className="px-4 py-1.5 text-right font-semibold">Shipped</th>
                      <th className="px-4 py-1.5 text-right font-semibold">Broke something</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule-subtle">
                    {data.changeFailure.rows.map((r) => (
                      <tr key={`${r.model}|${r.source}`} className="text-fg">
                        <td className="px-4 py-2">
                          <span className="whitespace-nowrap">{r.model}</span>
                          <span className="block text-xs text-fg-secondary sm:hidden">{cfrSourceWord(r.source)}</span>
                        </td>
                        <td className="hidden whitespace-nowrap px-4 py-2 sm:table-cell">{cfrSourceWord(r.source)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">
                          {r.shipped}
                          {r.watching ? <span className="block whitespace-nowrap text-xs text-fg-secondary">{r.watching} still watched</span> : null}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums">{r.failed > 0 ? <Worse>{cfrRateWords(r)}</Worse> : cfrRateWords(r)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )}
            </Section>
          )}

          </div>

          <Section title="History">
            {data.events.length ? (
              <ul className="space-y-1 text-sm">
                {data.events.map((e, i) => (
                  <li key={`${e.created_at}-${i}`} className="text-fg wrap-break-word">
                    <span className="text-fg-secondary">{when(e.created_at)}</span> · {EVENT_WORDS[e.kind] ?? e.kind}
                    {e.reason ? `: ${e.reason}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-fg-secondary">Nothing yet.</p>
            )}
          </Section>
        </>
      )}
    </div>
  )
}
