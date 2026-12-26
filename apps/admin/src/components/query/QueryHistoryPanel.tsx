import { Badge, Btn, RelativeTime } from '../ui'
import type { HistoryRow, TeamRow } from './types'

export type { HistoryRow, TeamRow }

/** One saved or recent query: its words run it again; Pin and Remove are always in view, on a phone too. */
export function HistoryItem({
  row,
  onRerun,
  onToggleSave,
  onDelete,
}: {
  row: HistoryRow
  /** Undefined for a viewer, who cannot ask: the words are then only read. */
  onRerun?: () => void
  onToggleSave: () => void
  onDelete: () => void
}) {
  const said = (
    <>
        <span className="flex min-w-0 items-center gap-1.5 text-sm text-fg">
          {row.mode === 'raw' && (
            <Badge tone="warn" className="shrink-0">SQL</Badge>
          )}
          <span className="line-clamp-2">{row.prompt}</span>
        </span>
        <span className="block text-xs text-fg-secondary tabular-nums">
          <RelativeTime value={row.created_at} />
          {row.error ? <span className="text-danger-foreground"> · failed</span> : ` · ${row.row_count} row${row.row_count === 1 ? '' : 's'}`}
        </span>
    </>
  )
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:bg-surface-overlay">
      {onRerun ? (
        <button type="button" onClick={onRerun} className="min-w-0 flex-1 basis-64 text-left" title={row.error ?? 'Run it again'}>{said}</button>
      ) : (
        <div className="min-w-0 flex-1 basis-64">{said}</div>
      )}
      <span className="flex shrink-0 items-center gap-2">
        <Btn kind="save" size="sm" variant="link" onClick={onToggleSave} aria-label={row.is_saved ? 'Unpin saved query' : 'Pin to Saved'}>
          {row.is_saved ? 'Unpin' : 'Pin'}
        </Btn>
        <Btn kind="destructive" size="sm" variant="invisible" onClick={onDelete} aria-label="Remove from history">
          Remove
        </Btn>
      </span>
    </li>
  )
}

// Teammate-saved query row. Shows the author's display name as the primary
// attribution chip — without that the Team tab would be indistinguishable
// from "Saved" except for "wait, why does it have a different prompt?".
export function TeamItem({ row, onRerun }: { row: TeamRow; onRerun?: () => void }) {
  const display = row.author_name ?? row.author_email ?? 'Teammate'
  const initial = (row.author_name ?? row.author_email ?? '?').charAt(0).toUpperCase()
  return (
    <li className="py-2 hover:bg-surface-overlay">
      {onRerun ? (
        <button type="button" onClick={onRerun} className="w-full text-left text-sm text-fg" title={`Run this query (saved by ${display})`}>
          <span className="line-clamp-2">{row.prompt}</span>
        </button>
      ) : (
        <p className="line-clamp-2 text-sm text-fg">{row.prompt}</p>
      )}
      <div className="flex items-center justify-between mt-1.5 text-xs gap-1">
        <span className="flex items-center gap-1 min-w-0">
          <span
            className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-brand/12 text-brand border border-brand/28 font-medium text-xs shrink-0"
            aria-hidden="true"
          >
            {initial}
          </span>
          <span className="text-fg-secondary truncate" title={row.author_email ?? undefined}>
            {display}
          </span>
        </span>
        <span className="text-fg-secondary shrink-0">
          <RelativeTime value={row.created_at} />
        </span>
      </div>
    </li>
  )
}
