/**
 * FILE: apps/admin/src/components/report-detail/RepairTrail.tsx
 * PURPOSE: The bug page's repair line (docs/experience/repair.md, ADR 0131): who noticed it, how
 *          it was fixed and who decided, when it reached the code and the app, and whether the
 *          reporter was told. One dense row under the "Felt · Broke · Saw" strip. The server
 *          derives every axis (view `report_repair`, `_shared/report-repair.ts`); this only puts
 *          words and marks on it. Shown once the report has a repair (fixed or closed); hidden
 *          while it is open and when the API has no row. Codes stay in data attributes.
 */

import type { ReportRepairView } from './types'

const NOTICED_BY: Readonly<Record<string, string>> = {
  user: 'A user',
  owner: 'Your team',
  agent: 'An agent',
  system: 'An automatic check',
  other_user: 'Another user',
}

const FIXED_BY: Readonly<Record<string, string>> = {
  agent_fix: 'An AI fix',
  // ADR 0139: a person closing it is not proof it works, so never "fixed".
  owner_fix: 'Closed by your team',
  none: 'Closed without a fix',
}

/** Who merged or folded the shipped fix (fix_decisions, ADR 0124). */
/**
 * How the decider was known (fix_decisions.actor_evidence, read beside the view). A console
 * decision nobody verified, or one stored before the check existed (console_session), is never
 * "a person": it says so.
 */
function decidedWords(kind: string | null, evidence: string | null | undefined): string | null {
  if (!kind) return null
  // R4-2: an AI agent's own account (the owner's decision, 2026-12-10) is never a person.
  if (kind === 'agent' || evidence === 'agent_account') return DECIDED_BY.agent!
  if (evidence === 'console_unverified' || evidence === 'console_session') return 'merged in the console (not verified)'
  if (kind === 'person' && evidence === 'person_verified') return 'merged by a person (verified)'
  if (kind === 'person' && evidence === 'github_login') return 'merged by a GitHub account'
  return DECIDED_BY[kind] ?? null
}

const DECIDED_BY: Readonly<Record<string, string>> = {
  person: 'merged by a person',
  agent: 'merged by an agent account (Claude)',
  fold_agent: 'shipped in a batch',
  mushi_policy: 'merged by Mushi Mushi',
  // R4-2: a console merge nobody verified (authenticator app or passkey) is recorded as external, not a person's.
  external: 'merged by another tool, or in the console without verifying',
}

/** Steps the reporter heard, out of two (a fix merged; it is in the app, does it work for you?). */
const TOLD: Readonly<Record<string, { steps: number; label: string; tone: string }>> = {
  narrated: { steps: 2, label: 'Told each step', tone: 'text-ok' },
  acknowledged: { steps: 1, label: 'Told once', tone: 'text-fg' },
  silent: { steps: 0, label: 'Not told', tone: 'text-warn' },
}

/**
 * Whether anybody was asked if the fix works. Only people are (server close-notice.ts hearsOfFix); the
 * page says so, or a missing answer reads like a person who did not care.
 */
function askedWords(repair: ReportRepairView): string | null {
  if (repair.initiator === 'agent') return 'Filed by an agent, so nobody was asked'
  if (repair.initiator === 'system') return 'Found by an automatic check, so nobody was asked'
  if (!repair.told_fixed_at) return null
  return repair.initiator === 'owner' ? 'Asked your teammate who reported it' : 'Asked the person who reported it'
}

function day(iso: string | null | undefined, timeZone?: string): string | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone })
}

/** A step that happened (●) or not yet (○), with its day. */
function Step({ done, label, at, hint }: { done: boolean; label: string; at: string | null; hint: string }) {
  return (
    <span className={done ? 'text-fg' : 'text-fg-muted'} title={hint} data-step={label} data-done={done}>
      <span aria-hidden="true">{done ? '●' : '○'}</span> {label}
      {at ? <span className="tabular-nums text-fg-secondary"> {at}</span> : null}
      {done ? null : <span className="sr-only">, not yet</span>}
    </span>
  )
}

export function RepairTrail({ repair, timeZone }: { repair: ReportRepairView | null | undefined; timeZone?: string }) {
  if (!repair?.path || !FIXED_BY[repair.path]) return null
  const fixed = repair.path !== 'none'
  const decided = repair.path === 'agent_fix' ? decidedWords(repair.decided_by, repair.decided_evidence) : null
  const told = repair.visibility ? TOLD[repair.visibility] : null
  const asked = fixed ? askedWords(repair) : null
  const noticed = repair.initiator ? NOTICED_BY[repair.initiator] : null

  return (
    <section aria-label="Repair" className="layout-section" data-testid="repair-trail" data-path={repair.path}>
      <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs">
        {noticed && (
          <div className="flex items-baseline gap-1.5" data-testid="repair-noticed" data-initiator={repair.initiator}>
            <dt className="text-2xs font-semibold text-fg-secondary">Noticed</dt>
            <dd className="text-fg">{noticed}</dd>
          </div>
        )}
        <div className="flex items-baseline gap-1.5" data-testid="repair-fixed">
          <dt className="text-2xs font-semibold text-fg-secondary">Repair</dt>
          <dd className="text-fg">
            <span aria-hidden="true" className={fixed ? 'text-ok' : 'text-fg-muted'}>
              {fixed ? '✓' : '–'}
            </span>{' '}
            <span className="font-semibold">{FIXED_BY[repair.path]}</span>
            {decided && <span className="text-fg-secondary"> · {decided}</span>}
          </dd>
        </div>
        <div className="flex items-baseline gap-1.5" data-testid="repair-when" data-timing={repair.timing ?? ''}>
          <dt className="text-2xs font-semibold text-fg-secondary">When</dt>
          <dd className="flex flex-wrap gap-x-2">
            {repair.path === 'agent_fix' ? (
              <>
                <Step done={Boolean(repair.shipped_at)} label="In the code" at={day(repair.shipped_at, timeZone)} hint="The fix reached the default branch." />
                <Step
                  done={Boolean(repair.live_at)}
                  label="In the app"
                  at={day(repair.live_at, timeZone)}
                  hint={repair.live_at ? 'A production deploy contains the fix.' : 'Mushi Mushi has not seen a production deploy with the fix.'}
                />
              </>
            ) : (
              <span className="tabular-nums text-fg">{day(repair.repaired_at, timeZone) ?? 'Date not recorded'}</span>
            )}
          </dd>
        </div>
        {(told || asked) && (
          <div className="flex items-baseline gap-1.5" data-testid="repair-told" data-visibility={repair.visibility ?? undefined}>
            <dt className="text-2xs font-semibold text-fg-secondary">Reporter</dt>
            {told && (
              <dd className={told.tone}>
                {/* A fix has two things to tell (merged, then in the app); a close has one. */}
                <span aria-hidden="true">{fixed ? '●'.repeat(told.steps) + '○'.repeat(2 - told.steps) : told.steps ? '●' : '○'}</span>{' '}
                {!fixed && told.steps ? 'Told' : told.label}
              </dd>
            )}
            {asked && <dd className="text-fg-secondary" data-testid="repair-asked">{asked}</dd>}
          </div>
        )}
      </dl>
    </section>
  )
}
