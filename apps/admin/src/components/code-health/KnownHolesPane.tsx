/**
 * FILE: apps/admin/src/components/code-health/KnownHolesPane.tsx
 * PURPOSE: Known holes in this app's dependencies and runtime (ADR 0038), in hand on Full-stack audit: one
 *          upgrade per row (package or runtime → the version that fixes every advisory on it), with its
 *          report, its fix prompt and Dismiss. Not a "Security" page: a hole is a bug the user has not hit
 *          yet, so each one that ships and has a fix becomes a normal report. Before the first check, or
 *          when a check could not read the repo or a feed, it says so; it is never green by default.
 *
 * Data: GET …/vulnerabilities (read by the page), PATCH …/vulnerabilities/groups dismiss / reopen,
 *       PUT …/vulnerabilities/settings reports a day (HoleReportsDialog)
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { apiErrorText } from '../../lib/apiErrorText'
import { LINK_ACCENT } from '../../lib/chipTone'
import { pluralizeWithCount } from '../../lib/format'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT, type StatusWordState } from '../../lib/statusWords'
import { apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { fixAllHolesPrompt, holeRowsFromGroups, holesSplit, holesSplitWords } from '../recipe/dependencyHoles'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { Badge, Btn, Callout, RelativeTime } from '../ui'
import { Details } from '../ui/Details'
import { HelpNote } from '../ui/HelpNote'
import { HoleReportsDialog } from './HoleReportsDialog'

type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info'

export interface KnownHoleGroup {
  groupKey: string
  kind: 'package' | 'runtime'
  ecosystem: string
  package: string
  installed: string[]
  target: string | null
  direct: boolean
  dev: boolean
  severity: Severity
  kev: boolean
  epss: number | null
  imported: boolean
  sources: Array<{ path: string; line: number | null }>
  status: 'open' | 'dismissed'
  dismissedReason: string | null
  reportId: string | null
  firstSeenAt: string
  advisories: Array<{ id: string; title: string; url: string; cves: string[]; fixedVersion: string | null; severity: Severity; kev: boolean }>
}

export interface KnownHolesView {
  available: boolean
  lastRun: {
    checkedAt: string
    status: string
    commitSha: string | null
    lockfiles: string[]
    runtimes: Array<{ runtime: string; version: string; exact: boolean; source: string }>
    packages: number | null
    filed: number
    capped: number
    warnings: string[]
    results: Array<{ ruleId: string; state: string; reason: string }>
    error: string | null
  } | null
  dailyLimit: number
  filedToday: number
  counts: Record<Severity, number> | null
  groups: KnownHoleGroup[]
}

const SEVERITY: Record<Severity, { label: string; mark: RunStatus }> = {
  critical: { label: 'Critical', mark: 'failed' },
  high: { label: 'High', mark: 'failed' },
  medium: { label: 'Medium', mark: 'waiting' },
  low: { label: 'Low', mark: 'idle' },
  info: { label: 'Dev only', mark: 'idle' },
}

const RUNTIME_LABEL: Record<string, string> = { php: 'PHP', node: 'Node.js', python: 'Python', go: 'Go' }

/** @internal Exported for tests only. */
export function groupTitle(g: Pick<KnownHoleGroup, 'kind' | 'package'>): string {
  return g.kind === 'runtime' ? RUNTIME_LABEL[g.package] ?? g.package : g.package
}

/**
 * The fix prompt to paste into the editor: facts and the rule, no exploit.
 * @internal Exported for tests only.
 */
export function fixPrompt(g: KnownHoleGroup): string {
  const name = groupTitle(g)
  const where = g.sources.map((s) => s.path).join(', ')
  const ids = g.advisories.map((a) => a.id).slice(0, 8).join(', ')
  const how = g.kind === 'runtime'
    ? `Upgrade ${name} to ${g.target} or newer where it is pinned (${where}) and rebuild.`
    : g.direct
      ? `Change ${name} to ${g.target} in the manifest, then run the package manager's install so it rewrites ${where}. Do not edit the lockfile by hand.`
      : `${name} comes in through another package: add an override in the manifest (npm "overrides", pnpm "pnpm.overrides", yarn "resolutions") so ${g.target} or newer is installed, or upgrade the package that pulls it in, then run the package manager's install so it rewrites ${where}.`
  return `${name} ${g.installed.join(', ')} has known security holes (${ids}). ${how} Run the tests. Do not write exploit or proof-of-concept code.`
}

const resultOf = (view: KnownHolesView, ruleId: string) => view.lastRun?.results.find((r) => r.ruleId === ruleId)

/** The state of the dependency check, from what it holds now. Never OK without a check that says so. */
export function holesWord(view: KnownHolesView): StatusWordState {
  const shipped = view.groups.filter((g) => g.status === 'open' && g.severity !== 'info')
  if (shipped.some((g) => g.severity === 'critical' || g.severity === 'high')) return 'blocks'
  if (shipped.length > 0) return 'needs_you'
  return resultOf(view, 'known_vulnerable_dependency')?.state === 'ok' ? 'ok' : 'not_checked'
}

export function KnownHolesPane({ projectId, view, locked, checking, onCheck, onChanged }: {
  projectId: string
  view: KnownHolesView
  /** Why this person cannot change anything here; null when they can. */
  locked: string | null
  /** A check started here is running. */
  checking: boolean
  onCheck: () => void
  onChanged: () => void
}) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [limiting, setLimiting] = useState(false)
  const path = `/v1/admin/projects/${projectId}/vulnerabilities`

  const setStatus = async (g: KnownHoleGroup, status: 'dismissed' | 'open') => {
    setBusy(g.groupKey)
    try {
      const res = await apiFetchMutate(`${path}/groups`, { method: 'PATCH', body: JSON.stringify({ groupKey: g.groupKey, status }) })
      if (res.ok) onChanged()
      else toast.error('Not changed', apiErrorText(res.error, 'Try again in a moment.'))
    } catch {
      toast.error('Not changed', 'Check your connection and try again.')
    } finally {
      setBusy(null)
    }
  }

  const run = view.lastRun
  const open = view.groups.filter((g) => g.status === 'open')
  const shipped = open.filter((g) => g.severity !== 'info')
  const devOnly = open.filter((g) => g.severity === 'info')
  const dismissed = view.groups.filter((g) => g.status === 'dismissed')
  const rows = holeRowsFromGroups(view.groups)
  const pkg = resultOf(view, 'known_vulnerable_dependency')
  const eol = resultOf(view, 'runtime_end_of_life')
  const word = holesWord(view)
  const runtimes = run?.runtimes.filter((r) => r.exact) ?? []
  const list = (groups: KnownHoleGroup[], act: 'dismissed' | 'open') => (
    <ul className="flex flex-col">
      {groups.map((g) => <HoleRow key={g.groupKey} g={g} limit={view.dailyLimit} locked={locked !== null} busy={busy === g.groupKey} act={act} onAct={() => void setStatus(g, act)} />)}
    </ul>
  )

  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="known-holes">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={STATUS_WORD_MARK[word]} label={STATUS_WORD_TEXT[word]} />
          {run ? <span>Checked <RelativeTime value={run.checkedAt} />{run.commitSha ? <> at commit <code>{run.commitSha.slice(0, 7)}</code></> : null}</span> : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty">Known holes in your dependencies</h3>
        <p className="max-w-reading text-sm text-fg">
          {!view.available
            ? 'Not set up on this server yet: the known-vulnerabilities migration has not been applied.'
            : !run
              ? 'Not checked yet. Mushi Mushi checks every day at 05:25 UTC.'
              : rows.length > 0
                ? `${rows.length === 1 ? '1 package has' : `${rows.length} packages have`} known holes. ${holesSplitWords(holesSplit(rows)) || 'All of it ships to your users'}.`
                : pkg?.state === 'ok'
                  ? 'No known holes in what ships to your users.'
                  : 'The last check gave no result.'}
        </p>
        <HelpNote label="Where the data comes from" className="text-sm">
          Published security advisories that match the exact versions in your lockfiles and pinned runtimes, from{' '}
          <a className={LINK_ACCENT} href="https://osv.dev" target="_blank" rel="noreferrer">OSV.dev</a> (GitHub, PyPI and Go advisories, CC-BY 4.0), CISA KEV, FIRST EPSS and endoflife.date. Only package names and versions are sent. Each hole that ships and has a fix becomes a bug report with the upgrade to make.
        </HelpNote>
      </header>

      {view.available ? (
        <div className="flex flex-wrap items-center gap-2">
          {rows.some((r) => r.target) ? <CopyPromptButton variant="primary" text={fixAllHolesPrompt(rows)} label="Fix all: copy prompt" title="One prompt for your editor that makes every upgrade" testId="copy-fix-all-holes" /> : null}
          <Btn kind="run" size="sm" variant="ghost" onClick={onCheck} loading={checking} disabled={checking || locked !== null} title={locked ?? 'Check the lockfiles and pinned runtimes now'}>
            Check now
          </Btn>
        </div>
      ) : null}

      {run?.error ? <Callout tone="danger">The last check failed: {run.error}</Callout> : null}
      {pkg && (pkg.state === 'unknown' || pkg.state === 'error') ? <Callout tone={pkg.state === 'error' ? 'danger' : 'warn'}>{pkg.reason}</Callout> : null}
      {eol?.state === 'finding' ? (
        <Callout tone="warn">
          {eol.reason} <Link to="/recipe?item=runtime_end_of_life" className={LINK_ACCENT}>See which pins</Link>
        </Callout>
      ) : null}

      {shipped.length > 0 ? <PanePart title="Ships to your users">{list(shipped, 'dismissed')}</PanePart> : null}
      {devOnly.length > 0 ? (
        <Details summary={`Only used in development, no report (${devOnly.length})`}>{list(devOnly, 'dismissed')}</Details>
      ) : null}
      {dismissed.length > 0 ? <Details summary={`Dismissed (${dismissed.length})`}>{list(dismissed, 'open')}</Details> : null}

      {run ? (
        <PanePart title="About this check">
          <dl
            // mushi-mushi-allowlist: label column / value column, so the values start at one x
            className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-sm">
            {run.lockfiles.length > 0 ? <><dt className="text-fg-secondary">Lockfiles</dt><dd className="text-fg wrap-anywhere">{run.lockfiles.join(', ')}</dd></> : null}
            {run.packages !== null ? <><dt className="text-fg-secondary">Packages</dt><dd className="text-fg tabular-nums">{run.packages.toLocaleString()}</dd></> : null}
            {runtimes.length > 0 ? <><dt className="text-fg-secondary">Runtime</dt><dd className="text-fg">{runtimes.map((r) => `${RUNTIME_LABEL[r.runtime] ?? r.runtime} ${r.version}`).join(', ')}</dd></> : null}
            <dt className="text-fg-secondary">Reports filed</dt>
            <dd className="text-fg tabular-nums">{run.filed} by the last check, {view.filedToday} today</dd>
            <dt className="text-fg-secondary">Reports a day</dt>
            <dd className="flex flex-wrap items-center gap-x-3 text-fg tabular-nums">
              {view.dailyLimit === 0 ? 'Off: listed here only' : `At most ${view.dailyLimit}`}
              {locked ? null : <Btn kind="open" size="sm" variant="ghost" onClick={() => setLimiting(true)} aria-label="Change how many reports a day">Change</Btn>}
            </dd>
          </dl>
          {run.warnings.length > 0 ? (
            <Details summary={pluralizeWithCount(run.warnings.length, 'note')}>
              <ul className="flex flex-col gap-1 text-fg-secondary">{run.warnings.map((w, i) => <li key={i} className="wrap-anywhere">{w}</li>)}</ul>
            </Details>
          ) : null}
        </PanePart>
      ) : null}
      {limiting ? <HoleReportsDialog projectId={projectId} limit={view.dailyLimit} onSaved={onChanged} onClose={() => setLimiting(false)} /> : null}
    </article>
  )
}

const ADVISORIES = 4

function HoleRow({ g, limit, locked, busy, act, onAct }: { g: KnownHoleGroup; limit: number; locked: boolean; busy: boolean; act: 'dismissed' | 'open'; onAct: () => void }) {
  const sev = SEVERITY[g.severity]
  const facts = [
    pluralizeWithCount(g.advisories.length, 'hole'),
    g.kind === 'runtime' ? 'in the runtime' : g.direct ? 'a direct dependency' : 'comes in through another package',
    g.imported ? 'imported in your code' : null,
    g.epss != null && g.epss >= 0.01 ? `${(g.epss * 100).toFixed(0)}% chance of attack in 30 days (EPSS)` : null,
    g.target ? null : 'no fixed version yet',
  ].filter(Boolean)
  return (
    <li className="flex flex-col items-start gap-1.5 border-b border-rule-subtle py-3 text-sm first:pt-0 last:border-b-0" data-testid="known-hole">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusPill status={sev.mark} label={sev.label} />
        <span className="text-fg wrap-anywhere">
          <span className="font-semibold">{groupTitle(g)}</span> {g.installed.join(', ')}
          {g.target ? <> → <span className="font-semibold">{g.target}</span></> : null}
        </span>
        {g.kev ? <Badge tone="danger" title="On CISA's list of vulnerabilities attackers already use">Exploited</Badge> : null}
      </p>
      <p className="max-w-reading text-fg-secondary">{facts.join(', ')}</p>
      <p className="wrap-anywhere"><code className="text-fg-secondary">{g.sources.map((s) => s.path).join(', ')}</code></p>
      {/* The upgrade and its buttons lead; what each hole is opens on request (2026-11-19). */}
      <Details summary={g.advisories.length === 1 ? 'Show the advisory' : 'Show the advisories'}>
        <ul className="flex flex-col gap-1">
          {g.advisories.slice(0, ADVISORIES).map((a) => (
            <li key={a.id} className="wrap-anywhere text-fg-secondary">
              <a href={a.url} target="_blank" rel="noreferrer" className={LINK_ACCENT}>{a.id}</a> {a.title}
            </li>
          ))}
          {g.advisories.length > ADVISORIES ? <li className="text-fg-secondary">and {g.advisories.length - ADVISORIES} more</li> : null}
        </ul>
      </Details>
      {/* The server never files a low-interest (info) hole, nor one its advisory marks as disputed; the second is not in this answer. */}
      {g.status === 'open' && !g.reportId && g.target && !g.dev && g.severity !== 'info' ? (
        <p className="max-w-reading text-fg-secondary">{limit === 0 ? 'No report: filing reports is off for this app.' : "No report yet. The next check files one, unless today's limit is reached or the hole is disputed."}</p>
      ) : null}
      {g.dismissedReason ? <p className="max-w-reading text-fg-secondary">Dismissed: {g.dismissedReason}</p> : null}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {g.reportId ? <Btn kind="open" to={`/reports/${g.reportId}`} size="sm" variant="ghost">Open the report</Btn> : null}
        {g.target ? <CopyPromptButton text={fixPrompt(g)} testId="copy-hole-prompt" /> : null}
        {locked ? null : act === 'dismissed' ? (
          <Btn kind="quiet" size="sm" variant="ghost" onClick={onAct} loading={busy} disabled={busy} title="Hide it here and stop filing it. It stays under Dismissed.">Dismiss</Btn>
        ) : (
          <Btn kind="save" glyph="undo" size="sm" variant="ghost" onClick={onAct} loading={busy} disabled={busy}>Undo dismiss</Btn>
        )}
      </div>
    </li>
  )
}
