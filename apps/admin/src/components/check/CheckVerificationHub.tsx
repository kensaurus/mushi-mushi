/**
 * FILE: apps/admin/src/components/check/CheckVerificationHub.tsx
 * PURPOSE: Verification hub landing at `/health?hub=check` — the checks in the sidebar's own groups
 *          (ADR 0148): Health › Tests, Health › Scans, and, for operators only, Operator.
 *
 * OVERVIEW:
 * - SegmentedControl switches the groups
 * - Each segment lists deep links from navRegistry (single source of truth), filtered by role
 *
 * DEPENDENCIES: navRegistry, PageHeaderBar, ui primitives
 */

import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { PageHeaderBar } from '../PageHeaderBar'
import { navGroupEntries, type NavGroupId } from '../../lib/navRegistry'
import { useEntitlements } from '../../lib/useEntitlements'
import { Card, SegmentedControl, Btn } from '../ui'
import { LINK_ACCENT } from '../../lib/chipTone'

type HubGroup = Extract<NavGroupId, 'health-tests' | 'health-scans' | 'operator'>

/** Same names and order as the sidebar. */
const HUB_GROUPS: ReadonlyArray<{ id: HubGroup; label: string; hint: string }> = [
  { id: 'health-tests', label: 'Tests', hint: 'Tests that use your app as a person would: scheduled tests, user stories and a first-time user test.' },
  { id: 'health-scans', label: 'Scans', hint: 'Scans of your app and its data: security, journeys, content and its blueprint.' },
  { id: 'operator', label: 'Operator', hint: 'Mushi Mushi’s own machinery: its health, jobs, CI runners, AI routes, grading and prompts.' },
]

export function CheckVerificationHub() {
  const { isOperator, isSuperAdmin } = useEntitlements()
  const [activeGroup, setActiveGroup] = useState<HubGroup>('health-tests')

  const groups = useMemo(() => HUB_GROUPS.filter((g) => g.id !== 'operator' || isOperator), [isOperator])
  const tabOptions = useMemo(() => groups.map((g) => ({ id: g.id, label: g.label })), [groups])
  const current = groups.find((g) => g.id === activeGroup) ?? groups[0]!

  const entries = useMemo(
    () =>
      navGroupEntries(current.id).filter(
        (e) => (!e.operatorOnly || isOperator) && (!e.superAdmin || isSuperAdmin),
      ),
    [current.id, isOperator, isSuperAdmin],
  )

  const groupMeta = current

  return (
    <div className="space-y-4" data-testid="mushi-check-verification-hub">
      <PageHeaderBar
        title="Verification hub"
        description="Your app's tests and scans in one place."
        helpTitle="About verification"
        helpWhatIsIt="A grouped index of the 4 · Verify tools, so you can prove a fix works before you ship it without scanning a long flat list."
        helpUseCases={[
          'After a fix PR: run Scheduled tests from Tests',
          'Before release: run the Security check from Scans',
        ]}
        helpHowToUse="Choose a tab, then open the check you need."
      >
        {isOperator ? (
          <Btn kind="open" to="/health" size="sm" variant="ghost">
            Open live health dashboard →
          </Btn>
        ) : null}
      </PageHeaderBar>

      <SegmentedControl
        value={current.id}
        onChange={setActiveGroup}
        options={tabOptions}
        ariaLabel="Verification sub-groups"
        size="sm"
      />

      <p className="text-xs text-fg-muted">{groupMeta.hint}</p>

      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {entries.map((entry) => (
          <li key={entry.id}>
            <Link
              to={entry.path}
              className="block rounded-lg border border-edge bg-surface-raised p-4 motion-safe:transition-opacity hover:border-brand/40 hover:bg-surface-overlay focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              <span className="text-sm font-semibold text-fg">{entry.label}</span>
              <span className="mt-1 block text-2xs leading-relaxed text-fg-muted">
                {entry.paletteDescription}
              </span>
            </Link>
          </li>
        ))}
      </ul>

      {current.id === 'health-tests' && isOperator ? (
        <Card className="p-4">
          <p className="text-xs text-fg-muted">
            Need LLM call rates, cron job status, and provider probes?{' '}
            <Link to="/health" className={LINK_ACCENT}>
              Open the Health dashboard →
            </Link>
          </p>
        </Card>
      ) : null}
    </div>
  )
}
