/**
 * FILE: apps/admin/src/components/fixes/PrCheckSettings.tsx
 * PURPOSE: "Mushi check on pull requests" (ADR 0116), on Fixes → Pull requests
 *          beside the results it decides: Block / Report only / Off (a change
 *          asks why, for the audit log), the screens floor, and whether a
 *          failure blocks a pull request in this mode. What the check
 *          still needs on each repo (the GitHub App's Checks permission,
 *          whether GitHub requires the check, a serve command, a worker that
 *          serves branches), and the last checks, folded.
 *
 *          One switch, one place (2026-12-05): it lived only under the quality
 *          gate in All attempts, a page an app with no fix never showed, while
 *          its results showed on Pull requests. All attempts keeps one line
 *          with the mode and a link here (PrCheckLink).
 */

import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, SegmentedControl } from '../ui'
import { Details } from '../ui/Details'
import { StatusGlyph } from '../signal/StatusGlyph'
import { SeeTheScreens } from '../repo/CheckScreens'
import { InfoHint } from '../ui/fields'
import {
  loadMushiChecks,
  mushiCheckState,
  MUSHI_CHECK_MODE_META,
  mushiCheckPolicyText,
  saveMushiCheckSetting,
  type MushiCheckList,
  type MushiCheckMode,
  SERVE_COMMAND_HREF,
  SECURITY_SCAN_HREF,
  screensCoverageLine,
  policiesCoverageLine,
} from '../../lib/mushiCheck'

const REASON = 'min-w-0 flex-1 rounded-sm border border-edge bg-surface px-2 py-1 text-2xs text-fg'
const MODE_OPTIONS = (['block', 'warn', 'off'] as const).map((id) => ({ id, label: MUSHI_CHECK_MODE_META[id].word }))
const RECENT = 8

export function PrCheckSettings({ projectId }: { projectId: string }) {
  const [data, setData] = useState<MushiCheckList | null>(null)
  // The mode and the floor are an owner's or admin's to change (PUT quality-policy).
  const maySettle = mayManageActiveOrg(useEntitlements().projectRole)
  const [missing, setMissing] = useState(false)
  const [pending, setPending] = useState<MushiCheckMode | null>(null)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null)
  const [showGaps, setShowGaps] = useState(false)

  const load = async () => {
    const res = await loadMushiChecks(projectId, { setup: true })
    if (res.ok && res.data) setData(res.data)
    else setMissing(true)
  }
  useEffect(() => {
    let live = true
    void loadMushiChecks(projectId, { setup: true }).then((res) => {
      if (!live) return
      if (res.ok && res.data) setData(res.data)
      else setMissing(true)
    })
    return () => {
      live = false
    }
  }, [projectId])

  if (missing) return null
  if (!data) return null
  const coverage = data.mode === 'off' ? null : screensCoverageLine(data.screensCoverage)
  const policies = data.mode === 'off' ? null : policiesCoverageLine(data.policiesCoverage)
  const policy = mushiCheckPolicyText({ mode: data.mode, scoreDrop: data.scoreDrop, floor: data.floor })

  const save = async (patch: { prCheckMode?: MushiCheckMode; screensFloor?: number; reason?: string }, message: string) => {
    setSaving(true)
    setNotice(null)
    const res = await saveMushiCheckSetting(projectId, patch)
    setSaving(false)
    if (!res.ok) {
      setNotice({ ok: false, message: res.error?.message ?? 'Not saved.' })
      return
    }
    setNotice({ ok: true, message })
    setPending(null)
    setReason('')
    await load()
  }

  const setup = data.setup
  const needs: Array<{ key: string; text: ReactNode }> = []
  if (data.mode !== 'off' && setup) {
    for (const r of setup.repos) {
      if (!r.app) needs.push({ key: `app-${r.repo}`, text: <>{r.repo} is not connected through the Mushi GitHub App, so its pull requests are not checked.</> })
      else if (!r.canPostChecks) {
        needs.push({
          key: `perm-${r.repo}`,
          text: <>Mushi Mushi can't post checks on {r.repo} yet. Accept the new permission on GitHub so Mushi Mushi can post checks (“Checks: Read and write”, on <a className="underline" href="https://github.com/settings/installations" target="_blank" rel="noreferrer">GitHub, Applications</a>). Until then each pull request reads Not checked on GitHub, and the result shows here only.</>,
        })
      } else if (data.mode === 'block' && r.required === false && r.rulesUrl) {
        needs.push({
          key: `req-${r.repo}`,
          text: <>GitHub does not require “{data.checkName}” on {r.repo}{r.branch ? ` (${r.branch})` : ''}, so a merge on GitHub does not wait for it (the console’s Merge does). Add it under <a className="underline" href={r.rulesUrl} target="_blank" rel="noreferrer">Rules, required status checks</a>.</>,
        })
      }
    }
    if (!setup.serveCommand) needs.push({ key: 'serve', text: <>Screens are not compared before and after: set how your app is served locally under <Link className="underline" to={`/fixes?view=attempts&project=${encodeURIComponent(projectId)}#fix-screens`}>Fix screens, in All attempts</Link>. It serves pull requests too.</> })
    else if (!setup.branchWorker) needs.push({ key: 'worker', text: <>No worker of this app serves branches now (mushi work 0.46.0 or newer, with the sandbox), so screen changes read Not checked.</> })
  }

  const gapCount = needs.length + (coverage?.unconfigured ? 1 : 0) + (policies?.unconfigured ? 1 : 0)

  return (
    <div className="space-y-1.5 text-2xs" id="mushi-check" data-testid="pr-check-settings">
      <div className="flex flex-wrap items-center gap-2">
        {maySettle ? (
          <SegmentedControl
            label="Mushi check on pull requests"
            ariaLabel="Mushi check on pull requests: block, report only or off"
            size="sm"
            value={pending ?? data.mode}
            options={MODE_OPTIONS}
            disabled={saving}
            onChange={(mode) => {
              setNotice(null)
              setReason('')
              setPending(mode === data.mode ? null : mode)
            }}
          />
        ) : (
          <span className="text-sm text-fg" data-testid="pr-check-mode-word">Mushi check on pull requests: {MUSHI_CHECK_MODE_META[data.mode].word}{data.mode !== 'off' && data.floor > 0 ? `, floor ${data.floor} of 10` : ''}</span>
        )}
        {/* What the mode checks, in its tooltip: five lines of setup prose sat here (owner, 2026-12-15: "text walls"). */}
        <span className="sr-only" data-testid="pr-check-summary">{policy.summary}</span>
        <InfoHint content={policy.summary} />
        {maySettle && data.mode !== 'off' && (
          <label className="flex items-center gap-1 text-fg-secondary" data-testid="pr-check-floor-label">
            <span>Floor</span>
            <span className="sr-only">{policy.floorLabel}</span>
            <select
              className="rounded-sm border border-edge bg-surface px-1 py-0.5 text-2xs text-fg"
              value={data.floor}
              disabled={saving}
              title={policy.floorLabel}
              onChange={(e) => {
                const next = Number(e.target.value)
                void save({ screensFloor: next }, mushiCheckPolicyText({ mode: data.mode, scoreDrop: data.scoreDrop, floor: next }).floorSaved)
              }}
              data-testid="pr-check-floor"
            >
              <option value={0}>No floor</option>
              {[4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n} of 10</option>)}
            </select>
          </label>
        )}
        {gapCount > 0 ? (
          <a href="#pr-check-gaps" className="inline-flex items-center gap-1 font-medium text-warn-foreground underline-offset-2 hover:underline" onClick={() => setShowGaps(true)} data-testid="pr-check-gaps-chip">
            <StatusGlyph tone="warn" />
            {gapCount} setup gap{gapCount === 1 ? '' : 's'}
          </a>
        ) : null}
      </div>
      {pending && (
        <div className="space-y-1">
          <p className="text-fg-secondary">{MUSHI_CHECK_MODE_META[pending].word}: {MUSHI_CHECK_MODE_META[pending].sentence}</p>
          <div className="flex flex-wrap items-center gap-2">
            <input className={REASON} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Why (kept in the audit log)" aria-label="Why you change Mushi check" data-testid="pr-check-mode-reason" />
            <Btn kind="save" size="sm" loading={saving} disabled={reason.trim().length < 3} onClick={() => void save({ prCheckMode: pending, reason: reason.trim() }, `Mushi check: ${MUSHI_CHECK_MODE_META[pending].word}. ${MUSHI_CHECK_MODE_META[pending].sentence}`)}>
              Change to {MUSHI_CHECK_MODE_META[pending].word}
            </Btn>
            <Btn kind="quiet" size="sm" variant="ghost" disabled={saving} onClick={() => { setPending(null); setReason('') }}>
              Cancel
            </Btn>
          </div>
        </div>
      )}
      {(coverage || policies || needs.length > 0) && (
        <details id="pr-check-gaps" open={showGaps || undefined} onToggle={(e) => setShowGaps((e.target as HTMLDetailsElement).open)} data-testid="pr-check-gaps">
          <summary className="cursor-pointer text-fg-secondary hover:text-fg">
            Coverage{gapCount > 0 ? ` and ${gapCount} setup gap${gapCount === 1 ? '' : 's'}` : ''}
          </summary>
          <div className="mt-1 space-y-1">
      {coverage && (
        // A neutral line, never green: a gap here is not a pass (ADR 0116 promotion condition).
        <p className="text-fg-secondary" data-testid="pr-check-screens-coverage">
          {coverage.text}
          {coverage.unconfigured ? (
            <>
              {' '}
              <Link to={SERVE_COMMAND_HREF} className="font-medium text-fg underline-offset-2 hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                Set the serve command
              </Link>
            </>
          ) : null}
        </p>
      )}
      {policies && (
        // Same rule as the screens line: neutral, never green, with the one fix when setup is missing.
        <p className="text-fg-secondary" data-testid="pr-check-policies-coverage">
          {policies.text}
          {policies.unconfigured ? (
            <>
              {' '}
              <Link to={SECURITY_SCAN_HREF} className="font-medium text-fg underline-offset-2 hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                Run a Security scan
              </Link>
            </>
          ) : null}
        </p>
      )}
      {needs.length > 0 && (
        <ul className="space-y-0.5" data-testid="pr-check-needs">
          {needs.map((n) => (
            <li key={n.key} className="flex items-start gap-1 text-fg-secondary">
              <StatusGlyph tone="warn" />
              <span className="min-w-0">{n.text}</span>
            </li>
          ))}
        </ul>
      )}
          </div>
        </details>
      )}
      {/* Folded: the open pull requests below already show their own result (2026-12-05). */}
      {data.checks.length > 0 && (
        <Details summary={`Last ${Math.min(RECENT, data.checks.length)} pull requests checked`} testId="pr-check-recent">
          <ul className="divide-y divide-rule-subtle">
            {data.checks.slice(0, RECENT).map((c) => {
              const s = mushiCheckState({ ...c, stale: false }, data.mode)
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-2 py-1">
                  <Badge tone={s.tone}>{s.word}</Badge>
                  {/* The least width: on a phone the link takes its own line, not half of a long reason. */}
                  <span className="min-w-48 flex-1 wrap-break-word text-fg-secondary">
                    #{c.prNumber} {c.title ?? ''}
                    {c.override ? ` · let through by ${c.overrideBy ?? 'a member'}: ${c.override.reason}` : c.outcome !== 'pass' || c.status !== 'done' ? ` · ${s.line}` : ''}
                  </span>
                  {c.hasScreens && <SeeTheScreens link projectId={projectId} number={c.prNumber} checkId={c.id} />}
                </li>
              )
            })}
          </ul>
        </Details>
      )}
      {notice && (
        <p role="status" className={notice.ok ? 'text-fg-secondary' : 'text-warn'} data-testid="pr-check-notice">
          {notice.message}
        </p>
      )}
    </div>
  )
}

/**
 * All attempts' one line about Mushi check (2026-12-05): its mode and the way to its one switch,
 * on Pull requests. Nothing while it loads or when the app has no check data.
 */
export function PrCheckLink({ projectId }: { projectId: string }) {
  const [mode, setMode] = useState<MushiCheckMode | null>(null)
  const word = mayManageActiveOrg(useEntitlements().projectRole) ? 'Change' : 'See'
  useEffect(() => {
    let live = true
    void loadMushiChecks(projectId).then((res) => {
      if (live && res.ok && res.data) setMode(res.data.mode)
    })
    return () => {
      live = false
    }
  }, [projectId])
  if (!mode) return null
  return (
    <p className="text-xs text-fg-secondary" data-testid="pr-check-link">
      {/* A label, its state and the link; no sentence around them (text walls round 4). */}
      PR check: <span className="font-medium text-fg">{MUSHI_CHECK_MODE_META[mode].word}</span>{' '}
      <Link className="underline" to={`/fixes?view=prs&project=${encodeURIComponent(projectId)}#mushi-check`} aria-label={`${word} the Mushi check on pull requests on Pull requests`}>
        {word}
      </Link>
    </p>
  )
}
