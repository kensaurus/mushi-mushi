/**
 * FILE: apps/admin/src/components/ui/Details.tsx
 * PURPOSE: The one disclosure for technical detail inside a row (2026-12-05):
 *          raw identifiers, commands, SQL, ids, hosts and long lists sit
 *          behind a summary that says what is behind it ("100 policies",
 *          "Command", "Machine details"), never in a status line. Closed by
 *          default (NN/g progressive disclosure). Page-level developer values
 *          use DeveloperDetails (components/settings/SettingsRow.tsx).
 *
 * The comprehension guard (lib/comprehension.ts) does not read the text of a
 * closed <details>, so ids here never count as "raw ids in a status".
 */

import type { ReactNode } from 'react'

export function Details({
  summary,
  children,
  defaultOpen = false,
  className = '',
  testId,
}: {
  /** What is behind it, in plain words: "Review 100 policies", "Command". */
  summary: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  className?: string
  testId?: string
}) {
  return (
    <details className={`text-sm ${className}`} open={defaultOpen || undefined} data-testid={testId}>
      <summary className="cursor-pointer text-fg-secondary hover:text-fg">{summary}</summary>
      <div className="mt-2">{children}</div>
    </details>
  )
}
