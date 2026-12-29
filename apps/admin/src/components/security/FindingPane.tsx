/**
 * FILE: apps/admin/src/components/security/FindingPane.tsx
 * PURPOSE: One Security finding, beside the list it was picked from. Everything a person reads and
 *          decides about it lives here: the evidence, what stands in its way, the objects to keep or
 *          remove, Fix it or Re-test, the proposed migration (CodeBlock: collapsed, 20 lines, Copy),
 *          and "Meant to be this way?".
 */

import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmDialog } from '../ConfirmDialog'
import { Badge, Btn, Input } from '../ui'
import { CodeBlock } from '../ui/CodeBlock'
import { Details } from '../ui/Details'
import { LINK_ACCENT } from '../../lib/chipTone'
import { humanizeFixError } from '../../lib/humanizeFixError'
import { DecideOne } from './BulkDecideDrawer'
import { DriftObjectsTable } from './DriftMigration'
import {
  ADVICE_ONLY_SHORT,
  adviceOnly,
  advisorTargetsWord,
  isTenancyRule,
  canDecide,
  driftGroups,
  driftObjects,
  evidenceLine,
  findingAction,
  SEVERITY_LABEL,
  sharedDatabaseLine,
  STATE_LABEL,
  type SecFindingView,
} from '../../lib/securityCheckView'
import { HelpNote } from '../ui/HelpNote'

export type SecurityDecision = 'accept' | 'later' | 'reopen'

interface Props {
  f: SecFindingView
  /** It left the list while it was being read. */
  gone: boolean
  /** False for a viewer: the finding is there to read, without its buttons. */
  mayChange: boolean
  /** Its Fix it is the page's one main button. */
  primary: boolean
  busy: boolean
  onFix: () => void
  onChooseFix: (remove: string[], reason: string | null) => void
  onRetest: () => void
  onDecide: (action: SecurityDecision, reason: string | null, until: string | null) => void
  sharedDb?: { apps: string[]; elsewhere: number } | null
}

export function FindingPane({ f, gone, mayChange, primary, busy, onFix, onChooseFix, onRetest, onDecide, sharedDb = null }: Props) {
  // A database other apps share. A scan that sorted the objects by owner (f.drift) offers only this app's
  // own for removal and lists the unclaimed ones read-only; an older report stays read-only as a whole.
  const attributed = f.ruleId === 'live_only' && f.drift != null
  const driftReadOnly = f.ruleId === 'live_only' && sharedDb !== null && !attributed
  const ownedOnly = attributed ? new Set(f.drift!.owned) : null
  const action = driftReadOnly || (attributed && !f.migration) ? null : findingAction(f)
  // "Made outside your migrations": set the objects that should not exist to Remove; Fix it drops those and writes the rest down.
  const objects = f.ruleId === 'live_only' && f.state === 'open' ? driftObjects(f.migration).filter((o) => !ownedOnly || ownedOnly.has(o.target)) : []
  const unclaimed = attributed && f.state === 'open' ? f.drift!.unclaimed : []
  const saved = f.ruleId === 'live_only' && f.state === 'open' ? (f.savedRemove ?? []) : []
  // Everything starts on Keep: a removal is always a person's own choice, never a default.
  const [remove, setRemove] = useState<ReadonlySet<string>>(() => new Set())
  const [confirmFix, setConfirmFix] = useState(false)
  const [fixWhy, setFixWhy] = useState('')
  const changed = objects.some((o) => o.remove !== remove.has(o.target))
  const sev = f.severity ? SEVERITY_LABEL[f.severity] : null
  const act = action === 'fix' ? (objects.length ? () => setConfirmFix(true) : onFix) : onRetest
  return (
    <article className="flex min-w-0 flex-col gap-3" data-testid="security-finding-detail">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {sev && <Badge tone={sev.tone} dot>{sev.label}</Badge>}
          <Badge tone={STATE_LABEL[f.state].tone}>{STATE_LABEL[f.state].label}</Badge>
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-break-word">{f.title}</h3>
        <p className="max-w-reading text-sm text-fg-secondary">{evidenceLine(f)}</p>
        {gone && <p role="status" className="text-sm text-fg-secondary">This finding is no longer on the list.</p>}
      </header>
      <Standing f={f} />
      {objects.length > 0 && driftReadOnly && (
        <div className="text-sm" data-testid="security-drift-shared">
          <p className="text-fg" data-testid="security-drift-shared-line">{sharedDatabaseLine(sharedDb!)}</p>
          <p className="mt-1 text-fg-secondary" data-testid="security-drift-shared-rescan">
            Press Scan now to sort them by app; until then Mushi Mushi proposes no migration for them.
          </p>
          <Details className="mt-1" summary={`See the ${objectsWord(objects.length)}`}>
            <DriftList objects={objects} />
          </Details>
        </div>
      )}
      {objects.length > 0 && !driftReadOnly && saved.length > 0 && (
        <p className="text-sm text-fg" data-testid="security-drift-saved">
          {f.savedRemoveConfirmed
            ? `Saved to remove earlier: ${objectsWord(saved.length)}, marked in the list below. Set ${saved.length === 1 ? 'it' : 'them'} to Remove again to keep that choice; otherwise Fix it keeps ${saved.length === 1 ? 'it' : 'them'} and asks why.`
            : `Waiting for your confirmation: ${objectsWord(saved.length)} ${saved.length === 1 ? 'was' : 'were'} saved to remove before this page asked again, marked in the list below. Nothing drops ${saved.length === 1 ? 'it' : 'them'} until you set ${saved.length === 1 ? 'it' : 'them'} to Remove there and press Fix it.`}
        </p>
      )}
      {objects.length > 0 && !driftReadOnly && (
        <div className="text-sm">
          <HelpNote>
            {attributed
              ? `This app's own ${objectsWord(objects.length)} (its migrations and name prefix match them): live, but in none of your repo's SQL files.`
              : `${objectsWord(objects.length, true)} live but in none of your repo's SQL files.`}{' '}
            Fix it writes them into a migration as they are, so your repo matches. Set any that should not exist to Remove.
          </HelpNote>
          <Details className="mt-1" summary={`Review the ${objectsWord(objects.length)}${remove.size ? ` (${remove.size} to remove)` : ''}`}>
            {mayChange ? (
              <DriftObjectsTable
                objects={objects}
                saved={saved}
                remove={remove}
                busy={busy}
                onToggle={(target, on) => setRemove((cur) => {
                  const next = new Set(cur)
                  if (on) next.add(target)
                  else next.delete(target)
                  return next
                })}
              />
            ) : (
              <DriftList objects={objects} />
            )}
          </Details>
        </div>
      )}
      {attributed && f.state === 'open' && (unclaimed.length > 0 || f.drift!.excludedCount > 0) && (
        <div className="text-sm" data-testid="security-drift-unclaimed">
          <p className="text-fg" data-testid="security-drift-shared-line">{sharedDatabaseLine({ apps: f.drift!.sharedWith, elsewhere: 0 }, true)}{f.drift!.ownerNote ? ` ${f.drift!.ownerNote}` : ''}</p>
          {unclaimed.length > 0 && (
            <>
              {/* The names fold away like the list above: a person reads the count, opens it to check one. */}
              <Details className="mt-1" summary={`Not in any connected app's migrations (${f.drift!.unclaimedCount}): listed, never removed`}>
                <ul className="flex flex-col gap-0.5">
                  {unclaimed.slice(0, 20).map((t) => <li key={t} className="min-w-0 wrap-break-word">{t}</li>)}
                </ul>
                {f.drift!.unclaimedCount > 20 && <p className="text-xs text-fg-muted">and {f.drift!.unclaimedCount - 20} more</p>}
              </Details>
            </>
          )}
          {f.drift!.excludedCount > 0 && <p className="mt-1 text-xs text-fg-muted">{f.drift!.excludedCount} more belong to {f.drift!.sharedWith.length === 1 ? f.drift!.sharedWith[0] : 'the other apps'}, so they are left out here.</p>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {mayChange && action && (
          <Btn kind={action === 'fix' ? 'fix' : 'run'} size="sm" variant={action === 'fix' && primary ? 'primary' : 'ghost'} onClick={act} loading={busy} data-testid="security-fix">
            {action === 'fix' ? 'Fix it' : 'Re-test'}
          </Btn>
        )}
        {mayChange && f.state === 'later' && (
          <Btn kind="save" glyph="undo" size="sm" variant="ghost" disabled={busy} onClick={() => onDecide('reopen', null, null)}>
            Bring back now
          </Btn>
        )}
        {mayChange && canDecide(f) && <DecideOne busy={busy} onDecide={onDecide} />}
        <Btn kind="open" size="sm" variant="ghost" to={`/reports/${f.reportId}`}>Open the bug report</Btn>
      </div>
      {/* The objects the advisor named, so nobody accepts a lint without seeing what it is about (F13). */}
      {f.advisorTargets && f.advisorTargets.names.length > 0 && (
        <Details summary={isTenancyRule(f.ruleId) ? `See all ${f.advisorTargets.total}` : `See the ${advisorTargetsWord(f.advisorTargets.total)} the advisor named`} testId="security-advisor-targets">
          <ul className="flex flex-col">
            {f.advisorTargets.names.map((name) => (
              <li key={name} className="min-w-0 wrap-break-word py-0.5"><code className="text-xs">{name}</code></li>
            ))}
          </ul>
          {f.advisorTargets.total > f.advisorTargets.names.length && (
            <p className="mt-1 text-xs text-fg-secondary">And {f.advisorTargets.total - f.advisorTargets.names.length} more{isTenancyRule(f.ruleId) ? '.' : " in Supabase's advisor."}</p>
          )}
        </Details>
      )}
      {/* The SQL comes after the objects it is about. G7 (2026-12-06): on a shared database scanned before
          Mushi could sort objects by app, the draft listed other apps' objects as "keep" blocks; pasted or
          read by an agent, it would write their policies into this repo. Not offered until a scan sorts them. */}
      {f.migration && !driftReadOnly && (
        <div>
          {f.state === 'open' && adviceOnly(f.migration) && <p className="text-sm text-fg-secondary" data-testid="security-advice-only">{ADVICE_ONLY_SHORT}</p>}
          <CodeBlock title={objects.length > 0 ? 'View SQL' : 'Proposed migration'} code={f.migration} language="sql" data-testid="security-migration" />
          {objects.length > 0 && (
            <p className="mt-1 text-xs text-fg-muted" data-testid="security-migration-original">This is the original draft. Your Keep and Remove choices apply when you press Fix it.</p>
          )}
        </div>
      )}
      {f.remediation && (
        <p className="text-sm">
          <a href={f.remediation} target="_blank" rel="noreferrer" className={LINK_ACCENT}>Supabase's steps for this</a>
        </p>
      )}
      {confirmFix && (
        <ConfirmDialog confirmKind="fix"
          title={`Fix it: remove ${remove.size}, keep ${objects.length - remove.size}?`}
          body="Mushi Mushi opens one pull request with a migration for you to review. Nothing changes live until you merge it and apply the migration."
          confirmLabel="Start the fix"
          confirmDisabled={changed && !fixWhy.trim()}
          onConfirm={() => {
            setConfirmFix(false)
            onChooseFix(objects.filter((o) => remove.has(o.target)).map((o) => o.target), fixWhy.trim() || null)
          }}
          onCancel={() => setConfirmFix(false)}
        >
          <div className="flex flex-col gap-2 text-sm" data-testid="security-drift-confirm">
            {remove.size > 0 && <p><span className="font-medium text-fg">Remove (dropped):</span> {objects.filter((o) => remove.has(o.target)).map((o) => o.target).join(', ')}</p>}
            {objects.length - remove.size > 0 && <p><span className="font-medium text-fg">Keep (written down as it is live):</span> {objects.filter((o) => !remove.has(o.target)).map((o) => o.target).join(', ')}</p>}
            <p className="text-fg-secondary" data-testid="security-drift-checks-note">
              Adding a migration can make checks that count files fail. Mushi Mushi updates the migration counts your READMEs state in the same pull request. If another check still fails, the pull request shows which one, and Mushi Mushi merges nothing until checks pass.
            </p>
            {changed && <Input label="Why (kept in the audit log)" value={fixWhy} onChange={(e) => setFixWhy(e.target.value.slice(0, 300))} placeholder="Nothing calls it any more" />}
          </div>
        </ConfirmDialog>
      )}
    </article>
  )
}

/** What stands in the finding's way, or when it comes back: open from the start; only why an accepted one is back is a word to press. */
function Standing({ f }: { f: SecFindingView }) {
  const names = f.newSinceAccepted ?? []
  const lastFix = f.state === 'open' ? f.lastFix : null
  return (
    <div className="flex flex-col gap-1.5 text-sm empty:hidden">
      {names.length > 0 && (
        <HelpNote label="Why it is open again" data-testid="security-new-since-accepted">
          {/* Mushi Mushi's sentence; the names are the app's own database objects, shown as names (walk r9 #38). */}
          Back open: you accepted it for the database objects it named then. It now also names {names.length === 1 ? '1 more' : `${names.length} more`}:{' '}
          {names.map((name, i) => (
            <Fragment key={name}>
              {i > 0 ? ', ' : null}
              <code className="rounded-sm bg-surface-overlay px-1 font-mono text-xs">{name}</code>
            </Fragment>
          ))}
          . Accept it again if {names.length === 1 ? 'this one is' : 'these are'} meant to be this way too.
        </HelpNote>
      )}
      {f.prChecks && (
        <p className="text-warn wrap-anywhere" data-testid="security-pr-checks">
          Checks failing on PR #{f.prChecks.prNumber}{f.prChecks.failing.length ? `: ${f.prChecks.failing.join(', ')}` : ''}. Mushi merges nothing until they pass.{' '}
          {f.fixPrUrl && (
            <a href={f.fixPrUrl} target="_blank" rel="noreferrer" className={LINK_ACCENT}>
              See the checks
            </a>
          )}
        </p>
      )}
      {f.state === 'merged_not_live' && <p className="text-fg-secondary">A fix is in, but the last check still finds this. If the fix is a migration, make sure it ran, then re-test. If it ran, read the finding again: it can name something new.</p>}
      {lastFix && (
        <p className="text-warn wrap-anywhere" data-testid="security-fix-stopped">
          The last fix stopped.{lastFixReason(lastFix.why)}{' '}
          <Link to={`/fixes?view=attempts&fix=${encodeURIComponent(lastFix.attemptId)}`} className={LINK_ACCENT}>
            See the attempt
          </Link>
        </p>
      )}
      {f.state === 'later' && (
        <p className="text-fg-secondary" data-testid="security-later-detail">
          Back on {f.later?.until ?? 'a set day'}.{f.later?.reason ? ` ${f.later.reason}` : ''}
        </p>
      )}
    </div>
  )
}

/** "100 objects" / "100 objects exist" (the drift list's count, in its own words). */
function objectsWord(n: number, exist = false): string {
  return `${n} ${n === 1 ? 'object' : 'objects'}${exist ? (n === 1 ? ' exists' : ' exist') : ''}`
}

/** The stopped fix's reason in words (" The agent needs a decision from you."), or "" when no rule knows it. */
function lastFixReason(why: string): string {
  const h = humanizeFixError(why)
  return h && h.known !== false ? ` ${h.title}` : ''
}

/** The read-only list (a database other apps share): grouped by table, functions together, names that wrap. */
function DriftList({ objects }: { objects: ReadonlyArray<{ target: string }> }) {
  return (
    <div className="flex flex-col gap-2">
      {driftGroups(objects).map((g) => (
        <div key={g.label}>
          <p className="text-xs font-medium text-fg-secondary wrap-break-word">{g.label}</p>
          <ul className="flex flex-col">
            {g.items.map((o) => (
              <li key={o.target} className="min-w-0">
                <span className="block min-w-0 wrap-break-word py-0.5" title={o.target}>{o.name}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
