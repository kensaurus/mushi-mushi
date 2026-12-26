/**
 * FILE: apps/admin/src/components/research/ResearchSessionTable.tsx
 * PURPOSE: The earlier searches, newest first: what was asked, how much came back, when. A row opens its findings.
 */

import { useState } from 'react'
import { Btn, RelativeTime } from '../ui'
import { ListRow, ListRows } from '../ui/page-layout'
import { pluralizeWithCount, withoutAddresses } from '../../lib/format'
import type { SessionRow } from './types'

const SHOWN = 12

export function ResearchSessionTable({ sessions, onOpenSession, activeSessionId = null }: {
  sessions: readonly SessionRow[]
  onOpenSession: (id: string) => void
  activeSessionId?: string | null
}) {
  const [all, setAll] = useState(false)
  const rows = all ? sessions : sessions.slice(0, SHOWN)
  return (
    <>
      <ListRows aria-label="Earlier searches" data-testid="research-sessions">
        {rows.map((s) => {
          const query = withoutAddresses(s.query)
          const open = activeSessionId === s.id
          return (
            <ListRow
              key={s.id}
              data-testid="research-session"
              title={
                <button type="button" title={query} aria-current={open || undefined} onClick={() => onOpenSession(s.id)} className="max-w-full truncate text-left font-medium text-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">
                  {query}
                </button>
              }
              meta={
                <span className="flex flex-wrap justify-end gap-x-3 text-sm text-fg-secondary">
                  {open ? <span className="font-medium text-fg">Open above</span> : null}
                  {s.mode === 'scrape' ? <span>One page read</span> : null}
                  <span className="tabular-nums">{s.result_count > 0 ? pluralizeWithCount(s.result_count, 'finding') : 'Nothing found'}</span>
                  <RelativeTime value={s.created_at} />
                </span>
              }
            />
          )
        })}
      </ListRows>
      {sessions.length > SHOWN ? (
        <Btn kind="open" size="sm" variant="link" className="mt-2" onClick={() => setAll((v) => !v)}>
          {all ? `Show ${SHOWN}` : `Show all ${sessions.length}`}
        </Btn>
      ) : null}
    </>
  )
}
