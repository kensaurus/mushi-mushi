/**
 * FILE: apps/admin/src/components/reports/WaitingReports.tsx
 * PURPOSE: On Bugs: the person's own reports that wait on this phone to be sent (lib/waitingReports.ts),
 *          each with a way to remove it. One the server did not take says why and can be sent again.
 *          The sending itself is in OfflineBanner, which is on every page.
 */
import { useAuth } from '../../lib/auth'
import { askAgain } from '../../lib/connection'
import { removeWaiting, tryWaitingAgain, useWaitingReports } from '../../lib/waitingReports'
import { Btn } from '../ui'
import { agoWords } from './types'

export function WaitingReports() {
  const { user } = useAuth()
  const reports = useWaitingReports(user?.id ?? null)
  if (reports.length === 0) return null
  return (
    <section aria-labelledby="waiting-reports" className="flex flex-col gap-1 border-b border-edge pb-2" data-testid="mushi-waiting-reports">
      <h2 id="waiting-reports" className="text-sm font-semibold text-fg">Not sent yet</h2>
      <p className="text-xs text-fg-secondary">They go when this app is open and has a connection.</p>
      <ul className="divide-y divide-rule-subtle">
        {reports.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 py-2">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm text-fg">{r.body.title}</p>
                <p className="text-xs text-fg-secondary">
                  {r.appName}, {agoWords(new Date(r.at).toISOString())}
                </p>
              </div>
              <Btn kind="destructive" type="button" variant="ghost" size="sm" onClick={() => void removeWaiting(r)}>
                Remove<span className="sr-only"> {r.body.title}</span>
              </Btn>
            </div>
            {r.refused && (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-danger" role="alert">Not taken: {r.refused}</p>
                <Btn kind="bring" glyph="refresh" type="button" size="sm" variant="ghost" onClick={() => void tryWaitingAgain(r).then(askAgain)}>
                  Send again
                </Btn>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
