/**
 * FILE: apps/admin/src/components/code-health/HoleReportsDialog.tsx
 * PURPOSE: How many bug reports a day the dependency check may file (vuln-watch, ADR 0038). Zero keeps the
 *          list and files nothing.
 */

import { useState } from 'react'
import { apiErrorText } from '../../lib/apiErrorText'
import { apiFetchMutate } from '../../lib/supabase'
import { Modal } from '../Modal'
import { Btn, SelectField } from '../ui'

const CHOICES = [0, 3, 5, 10, 20, 50]

export function HoleReportsDialog({ projectId, limit, onSaved, onClose }: { projectId: string; limit: number; onSaved: () => void; onClose: () => void }) {
  const [next, setNext] = useState(limit)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/vulnerabilities/settings`, { method: 'PUT', body: JSON.stringify({ dailyLimit: next }) })
      if (res.ok) {
        onSaved()
        onClose()
      } else setError(apiErrorText(res.error, 'The limit was not saved. Try again in a moment.'))
    } catch {
      setError('The limit was not saved. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!busy}
      title="Reports a day"
      footer={
        <div className="flex justify-end gap-2">
          <Btn kind="quiet" variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</Btn>
          <Btn kind="save" variant="primary" size="sm" loading={busy} disabled={busy || next === limit} onClick={() => void save()} data-primary>Save</Btn>
        </div>
      }
    >
      <SelectField label="Bug reports the daily check may file" value={next} disabled={busy} onChange={(e) => setNext(Number(e.target.value))}>
        {[...new Set([...CHOICES, limit])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 0 ? 'None: list them only' : `At most ${n}`}</option>)}
      </SelectField>
      {error ? <p role="alert" className="mt-2 text-sm text-danger-foreground">{error}</p> : null}
    </Modal>
  )
}
