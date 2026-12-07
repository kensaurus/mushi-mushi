/**
 * FILE: apps/admin/src/components/security/DriftMigration.tsx
 * PURPOSE: The "made outside your migrations" decision on the Security page.
 *
 * OVERVIEW:
 * - The object table (name, kind, table, Keep or Remove) is the first thing
 *   in the block, so a person can decide without reading the migration.
 * - The SQL sits in a closed "View SQL". The code block never exceeds 20
 *   lines; Copy writes the full migration.
 *
 * DEPENDENCIES: Details, Btn, driftTableRows, ADVICE_ONLY_SHORT.
 *
 * USAGE: SecurityPage finding row, for a drift draft and for any other
 * proposed migration that must not render a long code block.
 *
 * NOTES: Copy does not open the disclosure. A removal starts unticked;
 * the word in the last column follows the tick.
 */

import { useEffect, useState } from 'react'
import { Btn } from '../ui'
import { Details } from '../ui/Details'
import { ADVICE_ONLY_SHORT, driftTableRows } from '../../lib/securityCheckView'

/** Longest code block this page renders. The rest is only on the clipboard. */
const SQL_PREVIEW_LINES = 20

function sqlPreview(sql: string): { shown: string; extra: number } {
  const lines = sql.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  if (lines.length <= SQL_PREVIEW_LINES) return { shown: lines.join('\n'), extra: 0 }
  return { shown: lines.slice(0, SQL_PREVIEW_LINES).join('\n'), extra: lines.length - SQL_PREVIEW_LINES }
}

/** Collapsed migration text plus a Copy button for the full string. */
export function MigrationSql({ sql, summary, advice = false }: { sql: string; summary: string; advice?: boolean }) {
  const preview = sqlPreview(sql)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const id = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(id)
  }, [copied])
  return (
    <div className="mt-1 flex flex-wrap items-start gap-2">
      <Details
        testId="security-view-sql"
        className="min-w-0 flex-1"
        summary={(
          <>
            {summary}
            {advice && <span data-testid="security-advice-only">{ADVICE_ONLY_SHORT}</span>}
          </>
        )}
      >
        <pre className="overflow-x-auto rounded bg-surface-raised p-2 text-xs">{preview.shown}</pre>
        {preview.extra > 0 && (
          <p className="mt-1 text-xs text-fg-muted">
            Showing the first {SQL_PREVIEW_LINES} lines. Copy has the full migration, {preview.extra} more {preview.extra === 1 ? 'line' : 'lines'}.
          </p>
        )}
      </Details>
      <Btn
        type="button"
        size="sm"
        variant="ghost"
        data-testid="security-migration-copy"
        onClick={() => {
          const clip = navigator.clipboard
          if (!clip?.writeText) return
          void clip.writeText(sql).then(() => setCopied(true), () => {})
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Btn>
    </div>
  )
}

/** Name, kind, table, and Keep or Remove for each live object that is not in the repo. */
export function DriftObjectsTable({
  objects,
  saved = [],
  remove,
  busy = false,
  onToggle,
}: {
  objects: ReadonlyArray<{ target: string }>
  saved?: readonly string[]
  remove: ReadonlySet<string>
  busy?: boolean
  onToggle: (target: string, checked: boolean) => void
}) {
  const rows = driftTableRows(objects)
  return (
    <fieldset data-testid="security-drift-objects" className="mt-1 min-w-0">
      <legend className="sr-only">Tick the ones to remove</legend>
      <div className="overflow-x-auto">
        <table className="w-full table-fixed text-left text-xs">
          <thead>
            <tr className="text-fg-secondary">
              <th scope="col" className="w-2/5 py-1 pr-2 font-medium">Name</th>
              <th scope="col" className="w-1/5 py-1 pr-2 font-medium">Kind</th>
              <th scope="col" className="w-1/5 py-1 pr-2 font-medium">Table</th>
              <th scope="col" className="w-1/5 py-1 font-medium">Keep / Remove</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => {
              const removing = remove.has(o.target)
              return (
                <tr key={o.target} className="border-t border-edge align-top">
                  <td className="py-1 pr-2">
                    <label className="flex min-h-11 cursor-pointer items-center gap-2 sm:min-h-8">
                      <input
                        type="checkbox"
                        aria-label={`Remove ${o.target}`}
                        checked={removing}
                        disabled={busy}
                        onChange={(e) => onToggle(o.target, e.target.checked)}
                        data-testid="security-drift-remove"
                        className="h-3.5 w-3.5 shrink-0 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                      />
                      <span className="min-w-0 wrap-break-word" title={o.target}>{o.name}</span>
                      {saved.includes(o.target) && (
                        <span className="shrink-0 text-2xs text-fg-muted" data-testid="security-drift-saved-mark">saved to remove</span>
                      )}
                    </label>
                  </td>
                  <td className="py-1 pr-2 wrap-break-word">{o.kind}</td>
                  <td className="py-1 pr-2 wrap-break-word">{o.table ?? 'none'}</td>
                  <td className="py-1" data-testid="security-drift-choice">{removing ? 'Remove' : 'Keep'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </fieldset>
  )
}
