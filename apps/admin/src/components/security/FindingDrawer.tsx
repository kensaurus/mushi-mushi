/**
 * FILE: apps/admin/src/components/security/FindingDrawer.tsx
 * PURPOSE: One Security finding, opened from its row (console IA r13: list, then drawer). Everything
 *          a person reads and decides about it lives here: the evidence, the proposed migration
 *          (CodeBlock: collapsed, 20 lines, Copy), the objects to keep or remove, Fix it or Re-test,
 *          and "Meant to be this way?". The Findings view keeps one line and one action per finding.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmDialog } from '../ConfirmDialog'
import { Drawer } from '../Drawer'
import { Btn, Input, SelectField } from '../ui'
import { CodeBlock } from '../ui/CodeBlock'
import { Details } from '../ui/Details'
import { LINK_ACCENT } from '../../lib/chipTone'
import { humanizeFixError } from '../../lib/humanizeFixError'
import { DriftObjectsTable } from './DriftMigration'
import {
  ADVICE_ONLY_SHORT,
  adviceOnly,
  advisorTargetsWord,
  isTenancyRule,
  canDecide,
  dayAfter,
  driftGroups,
  driftObjects,
  evidenceLine,
  findingAction,
  sharedDatabaseLine,
  type SecFindingView,
} from '../../lib/securityCheckView'
import { HelpNote } from '../ui/HelpNote'

export type SecurityDecision = 'accept' | 'later' | 'reopen'

/** "Fix later" choices, in days from today. */
const LATER_DAYS = [
  { days: 30, label: 'in 30 days' },
  { days: 90, label: 'in 90 days' },
  { days: 180, label: 'in 6 months' },
  { days: 365, label: 'in a year' },
] as const

export interface FindingActions {
  onFix: () => void
  onChooseFix: (remove: string[], reason: string | null) => void
  onRetest: () => void
  onDecide: (action: SecurityDecision, reason: string, until: string | null) => void
}

export function FindingDrawer({ f, open, onClose, ...rest }: FindingActions & { f: SecFindingView | null; open: boolean; onClose: () => void; primary: boolean; busy: boolean; sharedDb?: { apps: string[]; elsewhere: number } | null }) {
  return (
    <Drawer open={open && f != null} onClose={onClose} title={f?.title ?? 'Finding'} width="lg">
      {f && (
        <div data-testid="security-finding-detail" className="flex flex-col px-4 py-3">
          <Link to={`/reports/${f.reportId}`} className={`text-sm ${LINK_ACCENT}`}>Open the bug report</Link>
          <FindingDetail f={f} {...rest} />
        </div>
      )}
    </Drawer>
  )
}

export function LaterPicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  return (
    <SelectField label="Comes back" value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
      {LATER_DAYS.map((o) => (
        <option key={o.days} value={o.days}>{o.label}</option>
      ))}
    </SelectField>
  )
}

function FindingDetail({ f, primary, busy, onFix, onChooseFix, onRetest, onDecide, sharedDb = null }: FindingActions & { f: SecFindingView; primary: boolean; busy: boolean; sharedDb?: { apps: string[]; elsewhere: number } | null }) {
  // A database other apps share. A scan that sorted the objects by owner (f.drift) offers only this app's
  // own for removal and lists the unclaimed ones read-only; an older report stays read-only as a whole.
  const attributed = f.ruleId === 'live_only' && f.drift != null
  const driftReadOnly = f.ruleId === 'live_only' && sharedDb !== null && !attributed
  const ownedOnly = attributed ? new Set(f.drift!.owned) : null
  const action = driftReadOnly || (attributed && !f.migration) ? null : findingAction(f)
  const [reason, setReason] = useState('')
  // "Made outside your migrations": set the objects that should not exist to Remove; Fix it drops those and writes the rest down.
  const objects = f.ruleId === 'live_only' && f.state === 'open' ? driftObjects(f.migration).filter((o) => !ownedOnly || ownedOnly.has(o.target)) : []
  const unclaimed = attributed && f.state === 'open' ? f.drift!.unclaimed : []
  const saved = f.ruleId === 'live_only' && f.state === 'open' ? (f.savedRemove ?? []) : []
  // Everything starts on Keep: a removal is always a person's own choice, never a default.
  const [remove, setRemove] = useState<ReadonlySet<string>>(() => new Set())
  const [confirmFix, setConfirmFix] = useState(false)
  const [fixWhy, setFixWhy] = useState('')
  const changed = objects.some((o) => o.remove !== remove.has(o.target))
  const [days, setDays] = useState<number>(90)
  const why = reason.trim()
  return (
    <div>
      <p className="mt-1 text-sm text-fg-secondary">{evidenceLine(f)}</p>
      {f.remediation && (
        <p className="mt-1 text-sm">
          <a href={f.remediation} target="_blank" rel="noreferrer" className={LINK_ACCENT}>Supabase's steps for this</a>
        </p>
      )}
      {/* The objects the advisor named, so nobody accepts a lint without seeing what it is about (F13). */}
      {f.advisorTargets && f.advisorTargets.names.length > 0 && (
        <Details className="mt-1" summary={isTenancyRule(f.ruleId) ? `See all ${f.advisorTargets.total}` : `See the ${advisorTargetsWord(f.advisorTargets.total)} the advisor named`} testId="security-advisor-targets">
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
      {objects.length > 0 && driftReadOnly && (
        <div className="mt-2 text-sm" data-testid="security-drift-shared">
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
        <p className="mt-2 text-sm text-fg" data-testid="security-drift-saved">
          {f.savedRemoveConfirmed
            ? `Saved to remove earlier: ${objectsWord(saved.length)}, marked in the list below. Set ${saved.length === 1 ? 'it' : 'them'} to Remove again to keep that choice; otherwise Fix it keeps ${saved.length === 1 ? 'it' : 'them'} and asks why.`
            : `Waiting for your confirmation: ${objectsWord(saved.length)} ${saved.length === 1 ? 'was' : 'were'} saved to remove before this page asked again, marked in the list below. Nothing drops ${saved.length === 1 ? 'it' : 'them'} until you set ${saved.length === 1 ? 'it' : 'them'} to Remove there and press Fix it.`}
        </p>
      )}
      {objects.length > 0 && !driftReadOnly && (
        <div className="mt-2 text-sm">
          <HelpNote>
            {attributed
              ? `This app's own ${objectsWord(objects.length)} (its migrations and name prefix match them): live, but in none of your repo's SQL files.`
              : `${objectsWord(objects.length, true)} live but in none of your repo's SQL files.`}{' '}
            Fix it writes them into a migration as they are, so your repo matches. Set any that should not exist to Remove.
          </HelpNote>
          <Details className="mt-1" summary={`Review the ${objectsWord(objects.length)}${remove.size ? ` (${remove.size} to remove)` : ''}`}>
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
          </Details>
        </div>
      )}
      {attributed && f.state === 'open' && (unclaimed.length > 0 || f.drift!.excludedCount > 0) && (
        <div className="mt-2 text-sm" data-testid="security-drift-unclaimed">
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
          {f.drift!.excludedCount > 0 && <p className="mt-1 text-xs text-fg-muted">{f.drift!.excludedCount} more are in {f.drift!.sharedWith.length === 1 ? `${f.drift!.sharedWith[0]}'s` : "the other apps'"} migrations, so they are theirs and left out here.</p>}
        </div>
      )}
      {/* The SQL comes after the objects it is about. G7 (2026-12-06): on a shared database scanned before
          Mushi could sort objects by app, the draft listed other apps' objects as "keep" blocks; pasted or
          read by an agent, it would write their policies into this repo. Not offered until a scan sorts them. */}
      {f.migration && !driftReadOnly && (
        <div className="mt-2">
          {f.state === 'open' && adviceOnly(f.migration) && <p className="text-sm text-fg-secondary" data-testid="security-advice-only">{ADVICE_ONLY_SHORT}</p>}
          <CodeBlock title={objects.length > 0 ? 'View SQL' : 'Proposed migration'} code={f.migration} language="sql" data-testid="security-migration" />
          {objects.length > 0 && (
            <p className="mt-1 text-xs text-fg-muted" data-testid="security-migration-original">This is the original draft. Your Keep and Remove choices apply when you press Fix it.</p>
          )}
        </div>
      )}
      {action && (
        <div className="mt-2">
          <Btn kind={action === 'fix' ? 'fix' : 'run'} size="sm" variant={action === 'fix' && primary ? 'primary' : 'ghost'} onClick={action === 'fix' ? (objects.length ? () => setConfirmFix(true) : onFix) : onRetest} disabled={busy} aria-busy={busy || undefined} data-testid="security-fix">
            {action === 'fix' ? 'Fix it' : 'Re-test'}
          </Btn>
        </div>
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
      {canDecide(f) && (
        <details className="mt-2 text-sm" data-testid="security-accept">
          <summary className="cursor-pointer text-fg-secondary">Meant to be this way?</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Input label="Why (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="A public product catalog" />
            <Btn kind="save" size="sm" variant="ghost" disabled={busy || !why} onClick={() => onDecide('accept', why, null)}>
              Accept for this app
            </Btn>
            <LaterPicker value={days} onChange={setDays} />
            <Btn kind="save" size="sm" variant="ghost" disabled={busy || !why} onClick={() => onDecide('later', why, dayAfter(days))}>
              Fix later
            </Btn>
          </div>
        </details>
      )}
    </div>
  )
}

/** "100 objects" / "100 objects exist" (the drift list's count, in its own words). */
function objectsWord(n: number, exist = false): string {
  return `${n} ${n === 1 ? 'object' : 'objects'}${exist ? (n === 1 ? ' exists' : ' exist') : ''}`
}

/** The stopped fix's reason in words (" The agent needs a decision from you."), or "" when no rule knows it. */
export function lastFixReason(why: string): string {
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
