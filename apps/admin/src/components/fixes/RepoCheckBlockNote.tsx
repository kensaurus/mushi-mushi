/**
 * FILE: apps/admin/src/components/fixes/RepoCheckBlockNote.tsx
 * PURPOSE: One line per repo check that stops every fix (ADR 0131 N3/N4): the Fixes queue says the
 *          cause once, above the rows it stopped, instead of N separate "Fix failed" rows that each
 *          offer Try again. Same layout as the safety-stop andon (FixStopsAndon). Nothing when no
 *          row carries bug_state.repo_check.
 */

import { Btn } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import { consoleDate } from '../../lib/format'
import type { RepoCheckGroup } from '../../lib/repoCheckGroups'

export function RepoCheckBlockNote({ groups, bugPath, now }: { groups: readonly RepoCheckGroup[]; bugPath: (reportId: string) => string; now?: Date }) {
  if (groups.length === 0) return null
  return (
    <section aria-label="A check in your repo stops the fixes" className="layout-section" data-testid="repo-check-block">
      <h2 className="mb-1 flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
        <StatusWord state="needs_you" />
        A check in your repo stops the fixes
      </h2>
      <p className="mb-1 text-xs text-fg-secondary">
        Your repo&apos;s own git hook refused these fixes, and trying them again stops the same way until the check passes. Fix it in your repo first, then try them again.
      </p>
      <ul className="divide-y divide-rule-subtle text-xs">
        {groups.map((g) => (
          <li key={g.key} className="flex flex-wrap items-center gap-x-3 py-1" data-testid="repo-check-block-row">
            <span className="min-w-0 flex-1 font-medium text-fg">
              <code className="font-mono">{g.checks.join(', ')}</code>
            </span>
            <span className="tabular-nums text-fg-secondary">
              {g.stopped} {g.stopped === 1 ? 'fix' : 'fixes'} stopped
            </span>
            {/* The read covers 14 days, so the first refusal may be older than this date. */}
            {g.since ? <span className="text-fg-secondary">since {consoleDate(g.since, { now })} or earlier</span> : null}
            <Btn kind="open" size="sm" variant="ghost" to={bugPath(g.reportIds[0]!)} data-testid="repo-check-block-open">
              See the failing check
            </Btn>
          </li>
        ))}
      </ul>
    </section>
  )
}
