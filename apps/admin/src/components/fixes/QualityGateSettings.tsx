/**
 * FILE: apps/admin/src/components/fixes/QualityGateSettings.tsx
 * PURPOSE: The app's quality gate policy (ADR 0102), next to "Decide for me":
 *          its mode (Block / Warn / Off; a change asks why, for the audit
 *          log), which models may ship screen or copy changes without a
 *          person, how big a screen score drop holds a fix, whether a screen
 *          change needs a score, and the deploy workflow "Roll back" may run.
 *          Above it, any merge freeze a rollback set, with "Lift"; below it,
 *          each model's record and whether it lost trust.
 *          An owner or admin changes it; anyone else reads the same in words.
 *          Closed it is one line; "Change" opens the form; Save says what
 *          changed or what is wrong.
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, SegmentedControl, Toggle } from '../ui'
import { HOLD_LABEL, HOLD_MEANS } from '../../lib/holdWords'
import { HelpNote } from '../ui/HelpNote'
import { StatusGlyph } from '../signal/StatusGlyph'
import {
  liftReleaseFreeze,
  loadQualityPolicy,
  MODE_META,
  modelRecordLine,
  parseModelList,
  saveQualityPolicy,
  type ModelRecordRow,
  type QualityMode,
  type QualityPolicy,
  type ReleaseFreeze,
  saveScreensScoring,
  type ScreensScoringView,
} from '../../lib/qualityGate'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { AdminOnlyLine } from '../settings/AdminOnlyLine'
import { ACTIVE_PROJECT_QUERY_PARAM } from '../../lib/activeProject'
import { consoleDate } from '../../lib/format'

interface Props {
  projectId: string
  /** The rollback workflow, for the release list. */
  onWorkflow?: (path: string | null) => void
}

const INPUT = 'w-full rounded-sm border border-edge bg-surface px-2 py-1 text-2xs text-fg font-mono'
const REASON = 'min-w-0 flex-1 rounded-sm border border-edge bg-surface px-2 py-1 text-2xs text-fg'
const MODE_OPTIONS = (['block', 'warn', 'off'] as const).map((id) => ({ id, label: MODE_META[id].word }))
const LINK = 'text-link underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50'

export function QualityGateSettings({ projectId, onWorkflow }: Props) {
  const { canEditProject, projectRole } = useEntitlements()
  const manage = mayManageActiveOrg(projectRole)
  const [policy, setPolicy] = useState<QualityPolicy | null>(null)
  const [unread, setUnread] = useState(false)
  const [installed, setInstalled] = useState(true)
  const [workflow, setWorkflow] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [models, setModels] = useState('')
  const [drop, setDrop] = useState(2)
  const [wf, setWf] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null)
  const [freezes, setFreezes] = useState<ReleaseFreeze[]>([])
  const [records, setRecords] = useState<ModelRecordRow[]>([])
  const [recordDays, setRecordDays] = useState(30)
  /** A mode the person picked, waiting for their reason. */
  const [pendingMode, setPendingMode] = useState<QualityMode | null>(null)
  const [reason, setReason] = useState('')
  /** The freeze being lifted, waiting for a reason. */
  const [lifting, setLifting] = useState<string | null>(null)
  // ADR 0112: how a worker serves the app for a fix's screens, and the owner's standing sign-in grant.
  const [screens, setScreens] = useState<ScreensScoringView | null>(null)
  const [serve, setServe] = useState('')
  const [grantOpen, setGrantOpen] = useState(false)
  const [grantDays, setGrantDays] = useState(30)
  const [grantReason, setGrantReason] = useState('')

  useEffect(() => {
    let live = true
    void loadQualityPolicy(projectId).then((res) => {
      if (!live) return
      setUnread(!res.ok || !res.data)
      if (!res.ok || !res.data) return
      setPolicy(res.data.policy)
      setInstalled(res.data.installed)
      setWorkflow(res.data.rollbackWorkflow)
      setFreezes(res.data.freezes ?? [])
      setRecords(res.data.models ?? [])
      setRecordDays(res.data.recordDays ?? 30)
      setScreens(res.data.screens ?? null)
      setServe(res.data.screens?.serveCommand ?? '')
      onWorkflow?.(res.data.rollbackWorkflow)
    })
    return () => {
      live = false
    }
  }, [projectId, onWorkflow])

  const saveScreens = async (patch: { serveCommand?: string | null; signInGrant?: { days: number; reason: string } | null }, message: string) => {
    setSaving(true)
    setNotice(null)
    const res = await saveScreensScoring(projectId, patch)
    setSaving(false)
    if (!res.ok) {
      setNotice({ ok: false, message: res.error?.message ?? 'Not saved.' })
      return
    }
    setNotice({ ok: true, message })
    setGrantOpen(false)
    setGrantReason('')
    const fresh = await loadQualityPolicy(projectId)
    if (fresh.ok && fresh.data?.screens) {
      setScreens(fresh.data.screens)
      setServe(fresh.data.screens.serveCommand ?? '')
    }
  }

  // An open row with nothing in it would say nothing is wrong.
  if (!policy) return unread ? <p role="status" className="text-xs text-warn-foreground">Could not read the quality gate. Reload the page to try again.</p> : null
  if (!installed) return <p className="text-xs text-fg-muted">Quality gate: not set up on this server yet.</p>

  const save = async (patch: Partial<QualityPolicy> & { rollbackWorkflow?: string | null; reason?: string }, message: string) => {
    setSaving(true)
    setNotice(null)
    const res = await saveQualityPolicy(projectId, patch)
    setSaving(false)
    if (!res.ok || !res.data?.policy) {
      setNotice({ ok: false, message: res.error?.message ?? 'Could not save the quality gate.' })
      return false
    }
    setPolicy(res.data.policy)
    if (patch.rollbackWorkflow !== undefined) {
      setWorkflow(patch.rollbackWorkflow)
      onWorkflow?.(patch.rollbackWorkflow)
    }
    setNotice({ ok: true, message })
    return true
  }

  const changeMode = async () => {
    if (!pendingMode) return
    const ok = await save({ mode: pendingMode, reason: reason.trim() }, `Quality gate: ${MODE_META[pendingMode].word}. ${MODE_META[pendingMode].sentence}`)
    if (ok) {
      setPendingMode(null)
      setReason('')
    }
  }

  const lift = async (id: string) => {
    setSaving(true)
    setNotice(null)
    const res = await liftReleaseFreeze(projectId, id, reason.trim())
    setSaving(false)
    if (!res.ok) {
      setNotice({ ok: false, message: res.error?.message ?? 'Could not lift the freeze.' })
      return
    }
    setFreezes((f) => f.filter((x) => x.id !== id))
    setLifting(null)
    setReason('')
    setNotice({ ok: true, message: 'Freeze lifted. Fixes on that repository merge again once they pass every check.' })
  }

  const reasonRow = (onConfirm: () => void, confirmLabel: string, testId: string) => (
    <div className="flex flex-wrap items-center gap-1.5" data-testid={testId}>
      <input
        className={REASON}
        value={reason}
        maxLength={300}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Why? It goes to the audit log."
        aria-label="Why (goes to the audit log)"
      />
      <Btn kind="save" size="sm" onClick={onConfirm} loading={saving} disabled={reason.trim().length < 3}>
        {confirmLabel}
      </Btn>
      <Btn kind="quiet"
        size="sm"
        variant="ghost"
        onClick={() => {
          setPendingMode(null)
          setLifting(null)
          setReason('')
        }}
      >
        Cancel
      </Btn>
    </div>
  )

  const startEdit = () => {
    setModels(policy.uiModels.join(', '))
    setDrop(policy.scoreDrop)
    setWf(workflow ?? '')
    setNotice(null)
    setOpen(true)
  }

  const submit = async () => {
    const ok = await save(
      { uiModels: parseModelList(models), scoreDrop: drop, rollbackWorkflow: wf.trim() || null },
      'Saved. New checks use it; press Check again on a fix to apply it now.',
    )
    if (ok) setOpen(false)
  }

  return (
    <div className="space-y-1 text-2xs" id="quality-gate" data-testid="quality-gate-settings">
      {freezes.map((f) => (
        <div key={f.id} role="status" className="space-y-1" data-testid="release-freeze">
          <p className="flex flex-wrap items-center gap-1 text-fg-secondary">
            <StatusGlyph tone="danger" />
            <span className="font-semibold text-fg">Frozen:</span>
            <span className="min-w-0">{f.message}</span>
            {manage && lifting !== f.id && (
              <Btn kind="save" size="sm" variant="ghost" onClick={() => { setLifting(f.id); setPendingMode(null); setReason('') }} data-testid="release-freeze-lift">
                Lift
              </Btn>
            )}
          </p>
          {lifting === f.id && reasonRow(() => void lift(f.id), 'Lift the freeze', 'release-freeze-reason')}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {!manage ? <span className="text-fg-secondary">Quality gate: <span className="font-semibold text-fg">{MODE_META[policy.mode].word}</span></span> : <SegmentedControl
          label="Quality gate"
          ariaLabel="Quality gate: block, warn or off"
          size="sm"
          value={pendingMode ?? policy.mode}
          options={MODE_OPTIONS}
          disabled={saving}
          onChange={(mode) => {
            setNotice(null)
            setLifting(null)
            setReason('')
            setPendingMode(mode === policy.mode ? null : mode)
          }}
        />}
        {/* The policy as chips; the sentence is the hover title and screen-reader text (text walls round 3). */}
        {(() => {
          const text = `${policy.mode === 'off'
            ? 'Off: fixes are not held for quality.'
            : `${policy.mode === 'warn' ? 'Warn only · ' : ''}Screens may ship without you from: ${policy.uiModels.length ? policy.uiModels.join(', ') : 'no model'} · holds a ${policy.scoreDrop}-point score drop · risky files and vague titles wait for you`}${workflow ? ` · rollback redeploys with ${workflow}` : ''}`
          const chip = 'rounded-sm border border-edge-subtle px-1 text-2xs whitespace-nowrap'
          return (
            <span className="flex min-w-0 flex-wrap items-center gap-1 text-fg-muted" data-testid="quality-gate-summary" title={text}>
              <span className="sr-only">{text}</span>
              {policy.mode === 'off' ? (
                <span aria-hidden="true">Off: fixes are not held for quality.</span>
              ) : (
                <>
                  {policy.mode === 'warn' ? <span aria-hidden="true" className="font-semibold">Warn only</span> : null}
                  <span aria-hidden="true" className={chip}>
                    screens ship alone: {policy.uiModels.length ? `${policy.uiModels.length} model${policy.uiModels.length === 1 ? '' : 's'}` : 'no model'}
                  </span>
                  <span aria-hidden="true" className={chip}>holds −{policy.scoreDrop} pts</span>
                  <span aria-hidden="true" className={chip}>risky files wait</span>
                  <span aria-hidden="true" className={chip}>vague titles wait</span>
                </>
              )}
              {workflow ? <span aria-hidden="true" className={chip}>rollback: {workflow}</span> : null}
            </span>
          )
        })()}
        {policy.mode === 'off' ? null : <HelpNote label={HOLD_LABEL} data-testid="hold-note">{HOLD_MEANS}</HelpNote>}
        {manage && !open && (
          <Btn kind="open" size="sm" variant="ghost" onClick={startEdit} data-testid="quality-gate-change">
            Change
          </Btn>
        )}
      </div>
      <AdminOnlyLine />
      {pendingMode && (
        <div className="space-y-1">
          <p className="text-fg-secondary">
            {MODE_META[pendingMode].word}: {MODE_META[pendingMode].sentence}
          </p>
          {reasonRow(() => void changeMode(), `Change to ${MODE_META[pendingMode].word}`, 'quality-gate-mode-reason')}
        </div>
      )}
      {open && (
        <div className="space-y-1.5 border-l-2 border-rule pl-2" data-testid="quality-gate-form">
          <label className="block space-y-0.5">
            <span className="text-fg-secondary">Models that may ship screen and copy changes without you (comma-separated, * matches any text)</span>
            <input className={INPUT} value={models} onChange={(e) => setModels(e.target.value)} placeholder="claude-opus-*, grok-4.7-*" />
          </label>
          <label className="block space-y-0.5">
            <span className="text-fg-secondary">Hold a fix when a screen&apos;s 0–10 score drops by</span>
            <select className={INPUT} value={drop} onChange={(e) => setDrop(Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? 'point' : 'points'} or more
                </option>
              ))}
            </select>
          </label>
          <Toggle
            label="A screen change needs a screen score"
            ariaLabel="Wait for a person when a screen change has no screen score"
            checked={policy.requireScreens}
            disabled={saving}
            onChange={(requireScreens) => void save({ requireScreens }, requireScreens ? 'Screen changes without a score now wait for you.' : 'A first visit test alone is enough again; with neither, a screen change still waits for you.')}
          />
          <label className="block space-y-0.5">
            <span className="text-fg-secondary">Deploy workflow &quot;Roll back&quot; runs (optional)</span>
            <input className={INPUT} value={wf} onChange={(e) => setWf(e.target.value)} placeholder=".github/workflows/deploy.yml" />
          </label>
          <div className="flex gap-1.5">
            <Btn kind="save" variant="ghost" size="sm" onClick={() => void submit()} loading={saving} data-testid="quality-gate-save">
              Save
            </Btn>
            <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Btn>
          </div>
        </div>
      )}
      {records.length > 0 && (
        <p className="text-fg-muted" data-testid="quality-model-records">
          <span className="text-fg-secondary">Models here, last {recordDays} days: </span>
          {records.map((m, i) => (
            <span key={m.model} className={m.demoted ? 'text-warn' : undefined} title={m.why ?? undefined}>
              {i > 0 ? ' · ' : ''}
              {modelRecordLine(m)}
            </span>
          ))}
        </p>
      )}
      {screens && (
        <div className="space-y-1" id="fix-screens" data-testid="screens-scoring">
          <p className="text-fg-muted">
            <span className="text-fg-secondary">Fix screens: </span>
            {screens.serveCommand
              ? 'a worker serves each fix\'s base and head with the command below and compares the same pages.'
              : // A state and its consequence, short (text walls round 4); the field below is the fix.
                'no serve command yet: screen changes wait for you.'}
          </p>
          {!manage ? (screens.serveCommand ? <code className="block text-xs text-fg wrap-anywhere">{screens.serveCommand}</code> : null) : <div className="flex flex-wrap items-center gap-1.5">
            <input
              className={`${INPUT} max-w-md`}
              value={serve}
              onChange={(e) => setServe(e.target.value)}
              placeholder="npm run dev -- --port {port}"
              aria-label="Command that serves the app locally ({port} is filled in)"
              data-testid="screens-serve-command"
            />
            <Btn kind="save" size="sm" variant="ghost" loading={saving} disabled={saving || serve.trim() === (screens.serveCommand ?? '')} onClick={() => void saveScreens({ serveCommand: serve.trim() || null }, serve.trim() ? 'Saved: fix screens are served with this command.' : 'Removed: fix screens are not scored until a command is set.')} data-testid="screens-serve-save">
              Save
            </Btn>
          </div>}
          {screens.signInGrant ? (
            <p className="text-fg-muted" data-testid="screens-signin-grant">
              Automatic captures sign in with this app&apos;s test accounts until {consoleDate(screens.signInGrant.until)}
              {screens.signInGrant.reason ? ` (${screens.signInGrant.reason})` : ''}.{' '}
              {screens.testAccounts === false && (
                <span className="text-warn" data-testid="screens-signin-no-accounts">
                  This app has no test accounts yet, so they still run signed out.{' '}
                  {canEditProject && <Link to={`/personas?${ACTIVE_PROJECT_QUERY_PARAM}=${encodeURIComponent(projectId)}`} className={LINK}>
                    Set up test accounts
                  </Link>}{' '}
                </span>
              )}
              {manage && <Btn kind="destructive" size="sm" variant="ghost" loading={saving} disabled={saving} onClick={() => void saveScreens({ signInGrant: null }, 'Revoked: automatic captures run signed out from now on.')} data-testid="screens-signin-revoke">
                Revoke
              </Btn>}
            </p>
          ) : screens.testAccounts === false ? (
            // A grant acts only through the app's test accounts: offering it here would change nothing.
            // The setup step is one visible line with its link (text walls round 3, regression fix).
            <p className="text-fg-muted" data-testid="screens-signin-no-accounts">
              <span title="Signed-out captures leave pages behind a sign-in Not checked: this app needs test accounts first.">
                Pages behind sign-in: Not checked · needs test accounts first.
              </span>{' '}
              {canEditProject && <Link to={`/personas?${ACTIVE_PROJECT_QUERY_PARAM}=${encodeURIComponent(projectId)}`} className={LINK}>
                Set up test accounts
              </Link>}
            </p>
          ) : grantOpen ? (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="screens-signin-form">
              <select className={`${INPUT} w-auto`} value={grantDays} onChange={(e) => setGrantDays(Number(e.target.value))} aria-label="How long">
                {[7, 14, 30].filter((d) => d <= screens.grantMaxDays).map((d) => (
                  <option key={d} value={d}>
                    {d} days
                  </option>
                ))}
              </select>
              <input className={REASON} value={grantReason} onChange={(e) => setGrantReason(e.target.value)} placeholder="Why (kept in the audit log)" aria-label="Why automatic captures may sign in" />
              <Btn kind="save" variant="ghost" size="sm" loading={saving} disabled={saving || grantReason.trim().length < 3} onClick={() => void saveScreens({ signInGrant: { days: grantDays, reason: grantReason.trim() } }, `On: automatic captures sign in with test accounts for ${grantDays} days.`)} data-testid="screens-signin-grant-save">
                Turn on
              </Btn>
              <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setGrantOpen(false)}>
                Cancel
              </Btn>
            </div>
          ) : (
            <p className="text-fg-muted">
              Automatic captures run signed out: pages behind a sign-in are Not checked.{' '}
              {manage && <Btn kind="save" size="sm" variant="ghost" onClick={() => setGrantOpen(true)} data-testid="screens-signin-open">
                Let them sign in
              </Btn>}
            </p>
          )}
        </div>
      )}
      {notice && (
        <p role="status" data-testid="quality-gate-notice" className={notice.ok ? 'text-fg-secondary' : 'text-warn'}>
          <span aria-hidden="true">{notice.ok ? '✓ ' : '! '}</span>
          {notice.message}
        </p>
      )}
    </div>
  )
}
