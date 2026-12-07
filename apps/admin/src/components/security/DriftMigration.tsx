/**
 * FILE: apps/admin/src/components/security/DriftMigration.tsx
 * PURPOSE: The "made outside your migrations" decision on the Security page.
 *
 * OVERVIEW:
 * - The object table (name, kind, table, Keep or Remove) is the first thing
 *   in the block, so a person can decide without reading the migration.
 * - The SQL sits in a closed disclosure. Each page is at most 20 lines,
 *   and Previous / Next lines reach the rest. Copy writes the full text
 *   passed in. On the editable drift list that text is the original draft:
 *   the button says so, and a line says row choices apply through Fix it.
 *   A failed copy is said on the page; the pages stay readable.
 *
 * DEPENDENCIES: Details, Btn, driftTableRows, ADVICE_ONLY_SHORT.
 *
 * USAGE: SecurityPage. An open drift draft the person can decide uses
 * summary "View SQL" and originalDraft. A finding with no editable objects
 * uses the same pages under its own summary ("Proposed migration").
 *
 * NOTES: Copy does not open the disclosure. A removal starts unticked;
 * the word in the last column follows the tick. originalDraft does not
 * rewrite the SQL: Fix it is what applies the ticks.
 */

import { useEffect, useState } from 'react'
import { Btn } from '../ui'
import { Details } from '../ui/Details'
import { ADVICE_ONLY_SHORT, driftTableRows } from '../../lib/securityCheckView'

/** Longest code block on one page of View SQL. The next page has the following lines. */
const SQL_PAGE_LINES = 20

function migrationLines(sql: string): string[] {
  const lines = sql.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Collapsed migration text, paged, plus Copy for the full string. */
export function MigrationSql({
  sql,
  summary,
  advice = false,
  originalDraft = false,
  className = 'mt-1',
}: {
  sql: string
  summary: string
  advice?: boolean
  /** The button copies this string as stored. Row ticks are not applied to it. */
  originalDraft?: boolean
  className?: string
}) {
  const lines = migrationLines(sql)
  const pageCount = Math.max(1, Math.ceil(lines.length / SQL_PAGE_LINES))
  const [page, setPage] = useState(0)
  const [copyNote, setCopyNote] = useState<'copied' | 'failed' | null>(null)
  const safe = Math.min(page, pageCount - 1)
  const start = safe * SQL_PAGE_LINES
  const shown = lines.slice(start, start + SQL_PAGE_LINES).join('\n')
  useEffect(() => {
    if (copyNote !== 'copied') return
    const id = window.setTimeout(() => setCopyNote(null), 1500)
    return () => window.clearTimeout(id)
  }, [copyNote])
  const onCopy = () => {
    const write = navigator.clipboard?.writeText?.bind(navigator.clipboard)
    if (!write) {
      setCopyNote('failed')
      return
    }
    try {
      void Promise.resolve(write(sql)).then(
        () => setCopyNote('copied'),
        () => setCopyNote('failed'),
      )
    } catch {
      setCopyNote('failed')
    }
  }
  return (
    <div className={className}>
      <div className="flex flex-wrap items-start gap-2">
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
          <pre className="overflow-x-auto rounded bg-surface-raised p-2 text-xs">{shown}</pre>
          {pageCount > 1 && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              <Btn type="button" size="sm" variant="ghost" disabled={safe === 0} onClick={() => setPage(safe - 1)}>Previous lines</Btn>
              <span>Lines {start + 1}–{Math.min(start + SQL_PAGE_LINES, lines.length)} of {lines.length}</span>
              <Btn type="button" size="sm" variant="ghost" disabled={safe === pageCount - 1} onClick={() => setPage(safe + 1)}>Next lines</Btn>
            </div>
          )}
        </Details>
        <div className="flex flex-col gap-1">
          <Btn type="button" size="sm" variant="ghost" data-testid="security-migration-copy" onClick={onCopy}>
            {copyNote === 'copied' ? 'Copied' : originalDraft ? 'Copy original draft' : 'Copy'}
          </Btn>
          {copyNote === 'failed' && (
            <p className="text-xs text-danger" role="alert" data-testid="security-migration-copy-error">
              {summary === 'View SQL'
                ? 'Copy failed. Read the migration in View SQL.'
                : `Copy failed. Open ${summary} and read the migration there.`}
            </p>
          )}
        </div>
      </div>
      {originalDraft && (
        <p className="mt-1 text-xs text-fg-muted" data-testid="security-migration-original">
          Row choices apply through Fix it.
        </p>
      )}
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
