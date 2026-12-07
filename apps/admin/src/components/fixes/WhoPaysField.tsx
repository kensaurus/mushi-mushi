/**
 * FILE: apps/admin/src/components/fixes/WhoPaysField.tsx
 * PURPOSE: The "Who pays" field on every dialog that starts a fix (#1417).
 *          Draws useWhoPays; nothing when the fix does not run on Cursor.
 */

import { Link } from 'react-router-dom'
import { Btn, SelectField } from '../ui'
import type { WhoPays } from '../../lib/useWhoPays'

/** `count`: how many fixes this dialog starts (Retry 7). */
export function WhoPaysField({ who, count = 1 }: { who: WhoPays; count?: number }) {
  if (who.state === 'hidden') return null
  if (who.state === 'loading') {
    return <p className="mt-3 text-xs text-fg-muted" role="status" data-testid="who-pays-loading">Checking who pays…</p>
  }
  if (who.state === 'error') {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-2" role="alert" data-testid="who-pays-error">
        <p className="text-xs text-danger">{who.note}</p>
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={who.retry}>Try again</Btn>
      </div>
    )
  }
  // Only "Mushi picks", or nothing at all: a sentence says it, there is nothing to choose.
  const note = count > 1 && who.cursorKeyId
    ? `Only this account is billed, for all ${count}. If it runs out, the fixes it can't pay for stop and ask you.`
    : who.note
  const choice = who.options.length > 1 || (who.options.length === 1 && !who.ready) || who.cursorKeyId !== undefined
  return (
    <div className="mt-3 space-y-1" data-testid="who-pays-field">
      {choice ? (
        <SelectField label="Who pays" value={who.value} onChange={(e) => who.choose(e.currentTarget.value)} data-testid="who-pays">
          {who.value === '' ? <option value="" disabled>Choose an account</option> : null}
          {who.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </SelectField>
      ) : null}
      {note ? (
        <p className={`text-xs ${who.ready ? 'text-fg-muted' : 'text-danger'}`} role={who.ready ? undefined : 'alert'} data-testid="who-pays-note">
          {note}
          {who.noAccount ? (
            <>
              {' '}
              <Link to="/settings?tab=byok" className="underline">Open Settings, AI keys</Link>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  )
}
